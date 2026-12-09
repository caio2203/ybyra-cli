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

export interface Daemon {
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
const EVENTOS: Array<keyof MapaEventos> = ['tarefa.criada', 'tarefa.status', 'agente.evento', 'confirmacao.pedida', 'confirmacao.respondida'];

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

  const aposMensagem = (r: ResultadoMensagem): ResultadoMensagem => {
    if (r.tipo === 'tarefa_criada') return { ...r, tarefa: agendador.enfileirar(r.tarefa.id) };
    if (r.tipo === 'complemento') return { ...r, tarefa: agendador.enfileirar(r.tarefa.id) };
    return r;
  };

  let parar: () => Promise<void> = async () => {};
  const metodos: Record<string, Metodo> = {
    ping: () => ({ pid: process.pid, versao: VERSAO_PROTOCOLO, emExecucao: agendador.emExecucao }),

    /** Mensagem em linguagem natural: passa pelo roteador. */
    mensagem: async (p) => {
      const { texto, cwd, executor } = z.object({ texto: z.string().min(1), cwd: z.string(), executor: z.string().optional() }).parse(p);
      const r = await processarMensagem(ctx, texto, cwd);
      if (r.tipo === 'tarefa_criada' && executor) ctx.repos.tarefas.atualizar(r.tarefa.id, { executor });
      return aposMensagem(r);
    },

    /** Intenção já classificada (ex.: pela sessão do Claude Code via MCP): sem roteador. */
    intencao: async (p) => {
      const { intencao, cwd, pedido } = z.object({ intencao: IntencaoSchema, cwd: z.string(), pedido: z.string().default('') }).parse(p);
      return aposMensagem(await aplicarIntencao(ctx, intencao, pedido, cwd));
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

    /** Mantém a conexão aberta recebendo eventos (opcionalmente de uma tarefa). */
    assinar: (p, conexao) => {
      const taskId = p['taskId'] === undefined ? undefined : Id.parse(p['taskId']);
      const offs = EVENTOS.map((nome) =>
        ctx.bus.on(nome, (dados) => {
          if (taskId === undefined || (dados as { taskId?: number }).taskId === taskId) conexao.enviarEvento(nome, dados);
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
      await agendador.parar();
      await servidor.fechar();
      apagarEstado(ctx.paths, process.pid);
      ctx.log.info('daemon parado');
      o.aoParar?.();
    })());

  agendador.tick();
  return { ctx, agendador, confirmacoes, logs, servidor, parar };
}

export type { Tarefa };
