import crypto from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { Contexto } from '../app/contexto.js';
import { Agendador } from '../app/agendador.js';
import { CentralConfirmacoes } from '../app/confirmacoes.js';
import { LogTarefas } from '../app/logTarefas.js';
import { processarMensagem, criarTarefa, recuperarAoIniciar, aplicarIntencao, type ResultadoMensagem } from '../app/tarefas.js';
import { IntencaoSchema } from '../domain/intencoes.js';
import { STATUS_ABERTOS, type Tarefa } from '../domain/tipos.js';
import { servirRpc, type Metodo, type ServidorRpc } from '../infra/rpc.js';
import { gravarEstado, apagarEstado, enderecoPreferido, VERSAO_PROTOCOLO, lerEstado, processoVivo } from './estado.js';
import type { MapaEventos } from '../app/eventos.js';
import {
  prepararIntegracao, executarIntegracao, aprovarIntegracao, descartarIntegracao, descartarTarefa, lerAnalise, descreverAnalise,
} from '../app/integracao/integrar.js';
import { mudarStatus } from '../app/tarefas.js';
import { operarMemoria } from '../app/memoria.js';
import { TIPOS_MEMORIA } from '../infra/db/repos.js';
import type { Integracao } from '../domain/tipos.js';

export interface Daemon {
  /** Espera as integrações em andamento (testes). */
  integracoesOciosas(): Promise<void>;
  ctx: Contexto;
  agendador: Agendador;
  confirmacoes: CentralConfirmacoes;
  logs: LogTarefas;
  servidor: ServidorRpc;
  parar(): Promise<void>;
}

const Id = z.coerce.number().int().positive();
const NovaTarefaParams = z.object({
  titulo: z.string().min(1).max(80),
  brief: z.string().min(1),
  complexidade: z.enum(['baixa', 'media', 'alta']).default('media'),
  cwd: z.string(),
  repo_dir: z.string().optional(),
  executor: z.string().optional(),
  pedido: z.string().optional(),
});

/** Eventos do barramento repassados aos assinantes (CLI `logs -f`, MCP). */
const EVENTOS: Array<keyof MapaEventos> = [
  'tarefa.criada', 'tarefa.status', 'agente.evento', 'confirmacao.pedida', 'confirmacao.respondida', 'integracao.status', 'integracao.evento',
];

export async function iniciarDaemon(ctx: Contexto, o: { aoParar?: () => void } = {}): Promise<Daemon> {
  const existente = lerEstado(ctx.paths);
  if (existente && existente.pid !== process.pid && processoVivo(existente.pid)) {
    throw new Error(`Já existe um daemon rodando (pid ${existente.pid})`);
  }

  const confirmacoes = new CentralConfirmacoes(ctx.bus, ctx.notifier);
  const logs = new LogTarefas(path.join(ctx.paths.state, 'tarefas'));
  logs.assinar(ctx.bus);
  const agendador = new Agendador(ctx, confirmacoes.pedir);

  const rec = recuperarAoIniciar(ctx);
  ctx.log.info(rec, 'daemon iniciado: recuperação');
  // Integrações interrompidas: falham sem tocar na base; as tarefas voltam a aguardar merge.
  for (const i of ctx.repos.integracoes.listar({ status: ['em_andamento'] })) {
    for (const tid of JSON.parse(i.tarefas_incluidas) as number[]) {
      if (ctx.repos.tarefas.obter(tid)?.status === 'em_integracao') mudarStatus(ctx, tid, 'aguardando_merge', `integração #${i.id} interrompida`);
    }
    ctx.repos.integracoes.atualizar(i.id, { status: 'falhou', resumo: 'interrompida (daemon reiniciado); a base não foi alterada' });
  }

  const logsIntegracao = new LogTarefas(path.join(ctx.paths.state, 'integracoes'));
  ctx.bus.on('integracao.status', (d) => logsIntegracao.escrever(d.integracaoId, 'status', `${d.status}${d.etapa ? `: ${d.etapa}` : ''}${d.motivo ? ` (${d.motivo})` : ''}`));
  ctx.bus.on('integracao.evento', (d) => logsIntegracao.escrever(d.integracaoId, d.evento.tipo, d.evento.conteudo));
  let preparando = false;
  const integracoesAtivas = new Map<number, { controle: AbortController; promessa: Promise<unknown> }>();
  const devolver = (taskId: number, texto: string) => {
    ctx.repos.mensagens.adicionar(taskId, 'complemento', texto, false);
    agendador.enfileirar(taskId);
  };
  const escolherIntegracao = (id: unknown, repoDir?: string): Integracao => {
    if (id !== undefined && id !== null) {
      const i = ctx.repos.integracoes.obter(Id.parse(id));
      if (!i) throw new Error(`Integração #${String(id)} não existe`);
      return i;
    }
    const cands = ctx.repos.integracoes.listar({ status: ['aguardando_aprovacao'], ...(repoDir ? { repoDir } : {}) });
    if (cands.length !== 1) throw new Error(cands.length ? `Há ${cands.length} integrações aguardando aprovação: informe o id` : 'Nenhuma integração aguardando aprovação');
    return cands[0]!;
  };

  const aposMensagem = async (r: ResultadoMensagem, cwd: string): Promise<ResultadoMensagem> => {
    if (r.tipo === 'tarefa_criada') return { ...r, tarefa: agendador.enfileirar(r.tarefa.id) };
    if (r.tipo === 'complemento') return { ...r, tarefa: agendador.enfileirar(r.tarefa.id) };
    if (r.tipo === 'integrar') {
      try {
        const x = (await metodos['integrar']!({ taskIds: r.taskIds, cwd }, { enviarEvento: () => {}, aoFechar: () => {} })) as { integracao: Integracao; analise: string };
        return { ...r, integracaoId: x.integracao.id, mensagem: `Integração #${x.integracao.id} iniciada em ${x.integracao.branch_integracao}.\n${x.analise}` };
      } catch (e) {
        return { ...r, mensagem: (e as Error).message };
      }
    }
    return r;
  };

  let parar: () => Promise<void> = async () => {};
  const metodos: Record<string, Metodo> = {
    ping: () => ({ pid: process.pid, versao: VERSAO_PROTOCOLO, emExecucao: agendador.emExecucao }),

    /** Mensagem em linguagem natural: passa pelo roteador. */
    mensagem: async (p) => {
      const { texto, cwd, executor, nova } = z
        .object({ texto: z.string().min(1), cwd: z.string(), executor: z.string().optional(), nova: z.boolean().optional() })
        .parse(p);
      const r = await processarMensagem(ctx, texto, cwd, { forcarNova: nova });
      if (r.tipo === 'tarefa_criada' && executor) ctx.repos.tarefas.atualizar(r.tarefa.id, { executor });
      return aposMensagem(r, cwd);
    },

    /** Intenção já classificada (ex.: pela sessão do Claude Code via MCP): sem roteador. */
    intencao: async (p) => {
      const { intencao, cwd, pedido } = z.object({ intencao: IntencaoSchema, cwd: z.string(), pedido: z.string().default('') }).parse(p);
      return aposMensagem(await aplicarIntencao(ctx, intencao, pedido, cwd), cwd);
    },

    criar_tarefa: async (p) => {
      const d = NovaTarefaParams.parse(p);
      const t = await criarTarefa(ctx, { tipo: 'nova_tarefa', titulo: d.titulo, brief: d.brief, complexidade: d.complexidade, ...(d.repo_dir ? { repo_dir: d.repo_dir } : {}) }, d.pedido ?? d.brief, d.cwd, { executor: d.executor });
      return agendador.enfileirar(t.id);
    },

    complementar: (p) => {
      const { taskId, texto } = z.object({ taskId: Id, texto: z.string().min(1) }).parse(p);
      if (!ctx.repos.tarefas.obter(taskId)) throw new Error(`Tarefa #${taskId} não existe`);
      ctx.repos.mensagens.adicionar(taskId, 'complemento', texto, false);
      return agendador.enfileirar(taskId);
    },

    retomar: (p) => agendador.enfileirar(Id.parse(p['taskId'])),

    listar: (p) => {
      const { todas, repoDir } = z.object({ todas: z.boolean().default(false), repoDir: z.string().optional() }).parse(p);
      return ctx.repos.tarefas.listar({ ...(todas ? {} : { status: STATUS_ABERTOS }), ...(repoDir ? { repoDir } : {}) });
    },

    obter: (p) => {
      const id = Id.parse(p['taskId']);
      const tarefa = ctx.repos.tarefas.obter(id);
      if (!tarefa) throw new Error(`Tarefa #${id} não existe`);
      return { tarefa, mensagens: ctx.repos.mensagens.listar(id), confirmacoes: confirmacoes.listar(id) };
    },

    cancelar: (p) => {
      const id = Id.parse(p['taskId']);
      confirmacoes.negarDaTarefa(id);
      return agendador.cancelar(id);
    },

    confirmacoes: () => confirmacoes.listar(),

    confirmar: (p) => {
      const { id, permitir, por } = z.object({ id: z.string(), permitir: z.boolean(), por: z.string().default('cli') }).parse(p);
      if (!confirmacoes.responder(id, permitir, por)) throw new Error(`Confirmação ${id} não está pendente`);
      return { ok: true };
    },

    logs: (p) => {
      const { taskId, ultimas } = z.object({ taskId: Id, ultimas: z.number().int().positive().optional() }).parse(p);
      return logs.ler(taskId, ultimas);
    },

    custos: () => ctx.repos.uso.resumoPorDiaModelo(),

    notificacoes: (p) => {
      ctx.config.notificacoes.ativas = z.boolean().parse(p['ativas']);
      return { ativas: ctx.config.notificacoes.ativas };
    },

    memoria: (p) =>
      operarMemoria(
        ctx,
        z.object({
          acao: z.enum(['listar', 'buscar', 'adicionar', 'remover', 'fixar', 'desafixar']),
          cwd: z.string(),
          texto: z.string().optional(),
          tipo: z.enum(TIPOS_MEMORIA).optional(),
          id: Id.optional(),
          fixar: z.boolean().optional(),
        }).parse(p),
      ),

    /** Cria a integração (análise + branch + worktree) e a executa em segundo plano. */
    integrar: async (p) => {
      const { taskIds, cwd } = z.object({ taskIds: z.array(Id).optional(), cwd: z.string().optional() }).parse(p);
      // A checagem "já existe integração aberta" e a gravação têm segundos de análise no meio: um pedido por vez.
      if (preparando) throw new Error('Outra integração está sendo preparada; tente de novo em alguns segundos.');
      preparando = true;
      let i: Integracao;
      try {
        i = await prepararIntegracao(ctx, { taskIds, cwd });
      } finally {
        preparando = false;
      }
      const controle = new AbortController();
      const promessa = executarIntegracao(ctx, i.id, { confirmar: confirmacoes.pedir, devolver, signal: controle.signal })
        .catch((e: Error) => ctx.log.error({ integracaoId: i.id, erro: e.message }, 'falha na integração'))
        .finally(() => integracoesAtivas.delete(i.id));
      integracoesAtivas.set(i.id, { controle, promessa });
      return { integracao: i, analise: descreverAnalise(lerAnalise(i)!) };
    },

    aprovar: async (p) => {
      const repoDir = typeof p['repoDir'] === 'string' ? p['repoDir'] : undefined;
      return aprovarIntegracao(ctx, escolherIntegracao(p['id'], repoDir).id);
    },

    descartar: async (p) => descartarIntegracao(ctx, escolherIntegracao(p['id']).id),

    descartar_tarefa: async (p) => descartarTarefa(ctx, Id.parse(p['taskId'])),

    integracoes: (p) => {
      const todas = p['todas'] === true;
      return ctx.repos.integracoes.listar(todas ? {} : { status: ['em_andamento', 'aguardando_aprovacao', 'falhou'] });
    },

    obter_integracao: (p) => {
      const i = escolherIntegracao(p['id'] ?? undefined);
      return { integracao: i, logs: logsIntegracao.ler(i.id, 200) };
    },

    /** Mantém a conexão aberta recebendo eventos (opcionalmente de uma tarefa). */
    assinar: (p, conexao) => {
      const taskId = p['taskId'] === undefined ? undefined : Id.parse(p['taskId']);
      const integracaoId = p['integracaoId'] === undefined ? undefined : Id.parse(p['integracaoId']);
      const offs = EVENTOS.map((nome) =>
        ctx.bus.on(nome, (dados) => {
          const d = dados as { taskId?: number; integracaoId?: number };
          if (taskId !== undefined && d.taskId !== taskId) return;
          if (integracaoId !== undefined && d.integracaoId !== integracaoId) return;
          conexao.enviarEvento(nome, dados);
        }),
      );
      conexao.aoFechar(() => offs.forEach((f) => f()));
      return { assinando: taskId ?? 'todas' };
    },

    parar: () => {
      setImmediate(() => void parar());
      return { parando: true };
    },
  };

  const token = crypto.randomBytes(24).toString('hex');
  const servidor = await servirRpc(enderecoPreferido(ctx.paths), token, metodos);
  gravarEstado(ctx.paths, { versao: VERSAO_PROTOCOLO, pid: process.pid, token, endereco: servidor.endereco, iniciadoEm: new Date().toISOString() });
  ctx.log.info({ endereco: servidor.endereco }, 'daemon escutando');

  let parando: Promise<void> | undefined;
  parar = () =>
    (parando ??= (async () => {
      for (const x of integracoesAtivas.values()) x.controle.abort();
      await Promise.all([...integracoesAtivas.values()].map((x) => x.promessa));
      await agendador.parar();
      await servidor.fechar();
      apagarEstado(ctx.paths, process.pid);
      ctx.log.info('daemon parado');
      o.aoParar?.();
    })());

  agendador.tick();
  const integracoesOciosas = async () => {
    while (integracoesAtivas.size) await Promise.all([...integracoesAtivas.values()].map((x) => x.promessa));
  };
  return { ctx, agendador, confirmacoes, logs, servidor, parar, integracoesOciosas };
}

export type { Tarefa };
