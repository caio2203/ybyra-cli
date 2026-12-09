import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { AppPaths } from '../infra/platform/paths.js';
import type { ClienteRpc } from '../infra/rpc.js';
import { garantirDaemon } from '../daemon/cliente.js';
import type { Integracao, Tarefa } from '../domain/tipos.js';
import type { ConfirmacaoPendente } from '../app/confirmacoes.js';
import type { LinhaLog } from '../app/logTarefas.js';
import { git } from '../infra/git/git.js';
import { raizRepo } from '../infra/git/repo.js';

const LIMITE_DIFF = 60_000;

type Texto = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };
const texto = (t: string, erro = false): Texto => ({ content: [{ type: 'text', text: t }], ...(erro ? { isError: true } : {}) });

export function resumoTarefa(t: Tarefa): string {
  const fila = t.status === 'pendente' && t.na_fila ? 'na fila' : t.status;
  return `#${t.id} [${fila}] ${t.titulo} — branch ${t.branch_tarefa ?? '-'}${t.resultado ? ` — ${t.resultado}` : ''}`;
}

export interface OpcoesMcp {
  paths: AppPaths;
  /** Diretório do projeto da sessão (CLAUDE_PROJECT_DIR ou cwd). */
  dirProjeto: string;
  /** Injeção para testes. */
  conectar?: () => Promise<ClienteRpc>;
}

/** Servidor MCP: a sessão do Claude Code delega tarefas ao daemon do ybyra. */
export function criarServidorMcp(o: OpcoesMcp): McpServer {
  const server = new McpServer({ name: 'ybyra', version: '0.6.2' }, { capabilities: { tools: {} } });
  let cliente: ClienteRpc | undefined;
  const daemon = async (): Promise<ClienteRpc> => {
    if (!cliente) {
      cliente = await (o.conectar ?? (() => garantirDaemon(o.paths)))();
      cliente.aoFechar(() => (cliente = undefined));
    }
    return cliente;
  };
  const chamar = async <T,>(metodo: string, params: Record<string, unknown> = {}): Promise<T> => (await daemon()).chamar<T>(metodo, params);
  const seguro = <A,>(fn: (a: A) => Promise<Texto>) => async (a: A): Promise<Texto> => {
    try {
      return await fn(a);
    } catch (e) {
      return texto(`erro: ${(e as Error).message}`, true);
    }
  };
  const dir = (d?: string) => d ?? o.dirProjeto;

  server.registerTool(
    'criar_tarefa',
    {
      title: 'Criar tarefa no ybyra',
      description:
        'Cria UMA tarefa com um agente dedicado, em branch e git worktree próprios, rodando em segundo plano em paralelo às outras. ' +
        'Use para cada pedido de implementação distinto (feature, correção, refatoração, testes). ' +
        'Escreva o brief como instrução técnica completa: objetivo, contexto relevante, abordagem esperada, restrições e critério de conclusão.',
      inputSchema: {
        titulo: z.string().min(1).max(80).describe('Título curto no imperativo (vira o nome da branch)'),
        brief: z.string().min(1).describe('Instrução técnica completa para o agente'),
        complexidade: z.enum(['baixa', 'media', 'alta']).describe('Define o modelo do agente'),
        pedido_original: z.string().optional().describe('Texto original do desenvolvedor'),
        diretorio: z.string().optional().describe('Repositório alvo (padrão: diretório do projeto da sessão)'),
      },
    },
    seguro(async (a) => {
      const t = await chamar<Tarefa>('criar_tarefa', {
        titulo: a.titulo, brief: a.brief, complexidade: a.complexidade, cwd: dir(a.diretorio), pedido: a.pedido_original,
      });
      return texto(
        `Tarefa #${t.id} criada e ${t.status === 'ativa' ? 'em execução' : 'na fila'}.\n` +
          `Branch: ${t.branch_tarefa} (base ${t.branch_base}) · modelo ${t.modelo} · executor ${t.executor}\n` +
          `O agente roda em segundo plano. Use "status" para acompanhar; o desenvolvedor também pode usar "yy logs ${t.id} -f".`,
      );
    }),
  );

  server.registerTool(
    'complementar',
    {
      title: 'Complementar tarefa',
      description:
        'Envia complemento, correção ou mudança de rumo para uma tarefa existente (ex.: "na verdade, adiciona também..."). ' +
        'Não cria novo agente: o mesmo agente recebe na próxima etapa. Use em vez de criar_tarefa quando o pedido se refere a uma tarefa aberta.',
      inputSchema: {
        taskId: z.number().int().positive(),
        texto: z.string().min(1).describe('Complemento reescrito como instrução técnica'),
      },
    },
    seguro(async (a) => {
      const t = await chamar<Tarefa>('complementar', { taskId: a.taskId, texto: a.texto });
      return texto(`Complemento entregue à tarefa #${t.id} (${t.status === 'ativa' ? 'o agente recebe na próxima etapa' : 'tarefa voltou para a fila'}).`);
    }),
  );

  server.registerTool(
    'memoria',
    {
      title: 'Memória do projeto',
      description:
        'Memória persistente deste repositório, compartilhada entre os agentes do ybyra e o orquestrador: o que cada tarefa fez ' +
        '(e se já está na base), decisões, convenções e aprendizados de integração. Use "buscar" antes de delegar algo relacionado ' +
        'a trabalho anterior, e "adicionar" quando o desenvolvedor definir uma convenção ou decisão que deve valer para as próximas tarefas.',
      inputSchema: {
        acao: z.enum(['buscar', 'listar', 'adicionar']),
        texto: z.string().optional().describe('busca ou conteúdo a gravar'),
        tipo: z.enum(['decisao', 'convencao', 'nota']).optional(),
      },
    },
    seguro(async (a) => {
      if (a.acao === 'adicionar') {
        const m = await chamar<{ id: number; tipo: string }>('memoria', { acao: 'adicionar', cwd: o.dirProjeto, texto: a.texto, tipo: a.tipo ?? 'nota' });
        return texto(`Memória ${m.id} [${m.tipo}] gravada: entra no contexto do orquestrador e dos próximos agentes quando for relevante.`);
      }
      if (a.acao === 'buscar') {
        const itens = await chamar<Array<{ id: number; tipo: string; texto: string; tarefa?: string; arquivos?: string[] }>>('memoria', { acao: 'buscar', cwd: o.dirProjeto, texto: a.texto ?? '' });
        return texto(itens.length ? itens.map((i) => `- [${i.tipo}] ${i.texto}${i.tarefa ? ` (${i.tarefa})` : ''}${i.arquivos ? ` — ${i.arquivos.join(', ')}` : ''}`).join('\n') : 'Nada relevante na memória.');
      }
      const ms = await chamar<Array<{ id: number; tipo: string; conteudo: string; fixada: number }>>('memoria', { acao: 'listar', cwd: o.dirProjeto });
      return texto(ms.length ? ms.slice(-40).map((m) => `${m.id}. [${m.tipo}]${m.fixada ? ' (fixada)' : ''} ${m.conteudo}`).join('\n') : 'Memória vazia.');
    }),
  );

  server.registerTool(
    'status',
    {
      title: 'Status das tarefas',
      description: 'Lista as tarefas abertas do repositório (ou de todos, com todas_repos) ou detalha uma tarefa, com resumo do agente quando pronta.',
      inputSchema: {
        taskId: z.number().int().positive().optional(),
        todas_repos: z.boolean().optional(),
        incluir_encerradas: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    seguro(async (a) => {
      if (a.taskId) {
        const { tarefa: t, confirmacoes } = await chamar<{ tarefa: Tarefa; confirmacoes: ConfirmacaoPendente[] }>('obter', { taskId: a.taskId });
        return texto(
          [
            resumoTarefa(t),
            `repo: ${t.repo_dir} · worktree: ${t.worktree_dir}`,
            `custo: US$ ${t.custo_estimado.toFixed(4)} · tokens ${t.tokens_entrada}/${t.tokens_saida}`,
            t.resumo_agente ? `\nResumo do agente:\n${t.resumo_agente}` : '',
            confirmacoes.length ? `\nConfirmações pendentes: ${confirmacoes.map((c) => `[${c.id}] ${c.comando}`).join('; ')} (use "confirmar")` : '',
          ].filter(Boolean).join('\n'),
        );
      }
      const repo = a.todas_repos ? undefined : ((await raizRepo(o.dirProjeto)) ?? undefined);
      const ts = await chamar<Tarefa[]>('listar', { todas: !!a.incluir_encerradas, ...(repo ? { repoDir: repo } : {}) });
      const pend = await chamar<ConfirmacaoPendente[]>('confirmacoes');
      return texto(
        (ts.length ? ts.map(resumoTarefa).join('\n') : 'Nenhuma tarefa aberta.') +
          (pend.length ? `\n\n${pend.length} confirmação(ões) de comando pendente(s): use "confirmar".` : ''),
      );
    }),
  );

  server.registerTool(
    'cancelar',
    {
      title: 'Cancelar tarefa',
      description: 'Cancela uma tarefa e interrompe seu agente. O worktree é preservado para inspeção.',
      inputSchema: { taskId: z.number().int().positive() },
      annotations: { destructiveHint: true },
    },
    seguro(async (a) => texto(`Tarefa #${(await chamar<Tarefa>('cancelar', { taskId: a.taskId })).id} cancelada.`)),
  );

  server.registerTool(
    'diff',
    {
      title: 'Diff da tarefa',
      description: 'Mostra o diff da branch da tarefa contra a branch base, para revisão.',
      inputSchema: { taskId: z.number().int().positive() },
      annotations: { readOnlyHint: true },
    },
    seguro(async (a) => {
      const { tarefa: t } = await chamar<{ tarefa: Tarefa }>('obter', { taskId: a.taskId });
      const r = await git(t.repo_dir, ['diff', '--stat', '-p', `${t.branch_base}...${t.branch_tarefa}`]);
      const d = r.stdout || 'Sem diferenças.';
      return texto(d.length > LIMITE_DIFF ? `${d.slice(0, LIMITE_DIFF)}\n... (truncado; veja com: yy diff ${t.id})` : d);
    }),
  );

  server.registerTool(
    'logs',
    {
      title: 'Logs do agente',
      description: 'Últimos eventos do agente de uma tarefa (ferramentas usadas, mensagens, mudanças de status).',
      inputSchema: { taskId: z.number().int().positive(), ultimas: z.number().int().positive().max(500).optional() },
      annotations: { readOnlyHint: true },
    },
    seguro(async (a) => {
      const ls = await chamar<LinhaLog[]>('logs', { taskId: a.taskId, ultimas: a.ultimas ?? 40 });
      return texto(ls.map((l) => `${l.em.slice(11, 19)} ${l.tipo}: ${l.texto.split('\n')[0]}`).join('\n') || 'Sem eventos.');
    }),
  );

  server.registerTool(
    'confirmar',
    {
      title: 'Confirmações de comandos',
      description:
        'Apresenta ao DESENVOLVEDOR as confirmações pendentes de comandos perigosos pedidas pelos agentes. ' +
        'A decisão é sempre do desenvolvedor (pergunta direta via elicitação); você não decide por ele.',
      inputSchema: {},
    },
    seguro(async () => {
      const pend = await chamar<ConfirmacaoPendente[]>('confirmacoes');
      if (!pend.length) return texto('Nenhuma confirmação pendente.');
      if (!server.server.getClientCapabilities()?.elicitation) {
        return texto(
          `Há ${pend.length} confirmação(ões) pendente(s), mas este cliente não permite perguntar diretamente ao desenvolvedor.\n` +
            pend.map((c) => `[${c.id}] tarefa #${c.taskId}: ${c.comando} (${c.motivo})`).join('\n') +
            '\nPeça ao desenvolvedor para responder no terminal com: yy confirmar',
        );
      }
      const saida: string[] = [];
      for (const c of pend) {
        const r = await server.server.elicitInput({
          message: `Tarefa #${c.taskId} quer executar um comando que exige sua confirmação:\n\n${c.comando}\n\nMotivo: ${c.motivo}`,
          requestedSchema: { type: 'object', properties: { permitir: { type: 'boolean', title: 'Permitir este comando?' } }, required: ['permitir'] },
        });
        const permitir = r.action === 'accept' && r.content?.['permitir'] === true;
        await chamar('confirmar', { id: c.id, permitir, por: 'claude-code' }).catch(() => undefined);
        saida.push(`[${c.id}] ${c.comando}: ${permitir ? 'permitido' : 'negado'} pelo desenvolvedor`);
      }
      return texto(saida.join('\n'));
    }),
  );

  server.registerTool(
    'integrar',
    {
      title: 'Integrar tarefas prontas',
      description:
        'Integra tarefas prontas (aguardando_merge) numa branch de integração: simula os merges, detecta conflitos textuais e lógicos, ' +
        'mescla na ordem definida, resolve conflitos e faz ajustes, roda build/lint/testes. Não altera a branch base: isso só acontece com a aprovação do desenvolvedor.',
      inputSchema: { taskIds: z.array(z.number().int().positive()).optional().describe('Omitido: todas as prontas do repositório') },
    },
    seguro(async (a) => {
      const r = await chamar<{ integracao: Integracao; analise: string }>('integrar', { ...(a.taskIds?.length ? { taskIds: a.taskIds } : {}), cwd: o.dirProjeto });
      return texto(
        `Integração #${r.integracao.id} iniciada em ${r.integracao.branch_integracao} (roda em segundo plano).\n\n${r.analise}\n\n` +
          'Use "status_integracao" para acompanhar. Quando estiver aguardando aprovação, use "aprovar_integracao".',
      );
    }),
  );

  server.registerTool(
    'status_integracao',
    {
      title: 'Status da integração',
      description: 'Resumo da integração: branches integradas, conflitos e resolução, commits de ajuste, resultado dos testes e causa de falha.',
      inputSchema: { id: z.number().int().positive().optional() },
      annotations: { readOnlyHint: true },
    },
    seguro(async (a) => {
      const r = await chamar<{ integracao: Integracao; logs: LinhaLog[] }>('obter_integracao', a.id ? { id: a.id } : {});
      const i = r.integracao;
      const ultimos = r.logs.slice(-8).map((l) => `${l.em.slice(11, 19)} ${l.tipo}: ${l.texto.split('\n')[0]}`).join('\n');
      return texto(`Integração #${i.id} [${i.status}]${i.culpado ? ` — causa: ${i.culpado}` : ''}\n\n${i.resumo ?? '(em andamento)'}\n\nÚltimos eventos:\n${ultimos}`);
    }),
  );

  server.registerTool(
    'aprovar_integracao',
    {
      title: 'Aprovar integração',
      description: 'Pede ao DESENVOLVEDOR (via elicitação) a aprovação para integrar na branch base. Você não aprova por ele.',
      inputSchema: { id: z.number().int().positive().optional() },
    },
    seguro(async (a) => {
      const { integracao: i } = await chamar<{ integracao: Integracao }>('obter_integracao', a.id ? { id: a.id } : {});
      if (i.status !== 'aguardando_aprovacao') return texto(`Integração #${i.id} está ${i.status}.`, true);
      if (!server.server.getClientCapabilities()?.elicitation) {
        return texto(`Este cliente não permite pedir a aprovação diretamente. Peça ao desenvolvedor para rodar: yy aprovar ${i.id}`);
      }
      const r = await server.server.elicitInput({
        message: `${i.resumo ?? ''}\n\nIntegrar ${i.branch_integracao} em ${i.branch_base}?`,
        requestedSchema: { type: 'object', properties: { aprovar: { type: 'boolean', title: `Aprovar e avançar ${i.branch_base}?` } }, required: ['aprovar'] },
      });
      if (!(r.action === 'accept' && r.content?.['aprovar'] === true)) return texto(`Não aprovada pelo desenvolvedor; ${i.branch_base} não foi alterada.`);
      const ap = await chamar<Integracao>('aprovar', { id: i.id });
      return texto(`Aprovada pelo desenvolvedor: ${ap.branch_base} avançou para ${ap.commit_final?.slice(0, 8)}. Worktrees e branches das tarefas foram limpos.`);
    }),
  );

  server.registerTool(
    'descartar_integracao',
    {
      title: 'Descartar integração',
      description: 'Descarta uma integração aguardando aprovação ou que falhou; as tarefas voltam a aguardar merge e a base não muda.',
      inputSchema: { id: z.number().int().positive() },
      annotations: { destructiveHint: true },
    },
    seguro(async (a) => texto(`Integração #${(await chamar<Integracao>('descartar', { id: a.id })).id} descartada.`)),
  );

  return server;
}

export async function rodarServidorMcp(o: OpcoesMcp): Promise<void> {
  const server = criarServidorMcp(o);
  await server.connect(new StdioServerTransport());
}
