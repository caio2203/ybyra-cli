import fs from 'node:fs';
import path from 'node:path';
import type { Contexto } from './contexto.js';
import type { Intencao } from '../domain/intencoes.js';
import type { Papel, StatusTarefa, Tarefa, Uso } from '../domain/tipos.js';
import type { Confirmador, EventoAgente, ResumoAgente } from '../ports/executor.js';
import { rotear, resumirAbertas } from './roteador.js';
import { detectarStack, descreverStack, type StackDetectada } from './stack.js';
import { montarBrief } from './brief.js';
import { custoDe } from './custo.js';
import { verificarTexto } from '../infra/git/commitPolicy.js';
import {
  raizRepo, nomeBranchTarefa, dirWorktree, criarWorktreeTarefa, commitTudo, mensagensDesde, slugify,
} from '../infra/git/repo.js';
import { git } from '../infra/git/git.js';
import { procurarDuplicata, type Duplicata } from './duplicatas.js';
import { recuperar, arquivosEmUso, secaoMemoriaBrief, lembrarTarefa } from './memoria.js';
import { samePath } from '../infra/platform/paths.js';

export type ResultadoMensagem =
  | { tipo: 'tarefa_criada'; tarefa: Tarefa }
  | { tipo: 'complemento'; tarefa: Tarefa }
  | { tipo: 'status'; tarefas: Tarefa[] }
  | { tipo: 'cancelada'; tarefa: Tarefa }
  | { tipo: 'integrar'; taskIds?: number[] | undefined; mensagem: string; integracaoId?: number | undefined }
  | { tipo: 'texto'; texto: string; pergunta: boolean; duplicataDe?: number };

export function registrarUso(ctx: Contexto, papel: Papel, u: Uso, taskId?: number, integracaoId?: number): number {
  const custo = custoDe(u, ctx.config.precos);
  ctx.repos.uso.registrar({ papel, modelo: u.modelo, tokensEntrada: u.tokensEntrada, tokensSaida: u.tokensSaida, custo, taskId, integracaoId });
  if (taskId) ctx.repos.tarefas.somarUso(taskId, u.tokensEntrada, u.tokensSaida, custo);
  ctx.bus.emitir('uso.registrado', { taskId, papel, uso: u, custo });
  return custo;
}

export function mudarStatus(ctx: Contexto, id: number, para: StatusTarefa, motivo?: string): Tarefa {
  const antes = ctx.repos.tarefas.obter(id);
  const t = ctx.repos.tarefas.mudarStatus(id, para);
  if (antes && antes.status !== para) {
    ctx.repos.mensagens.adicionar(id, 'evento', `status: ${antes.status} → ${para}${motivo ? ` (${motivo})` : ''}`);
    ctx.bus.emitir('tarefa.status', { taskId: id, de: antes.status, para, motivo });
    ctx.log.info({ taskId: id, de: antes.status, para }, 'status da tarefa');
  }
  return t;
}

/** Interpreta a mensagem e executa a ação correspondente (sem rodar o agente). */
export interface OpcoesMensagem {
  /** Cria tarefa nova mesmo que pareça duplicata de uma aberta. */
  forcarNova?: boolean | undefined;
}

export async function processarMensagem(ctx: Contexto, mensagem: string, cwd: string, o: OpcoesMensagem = {}): Promise<ResultadoMensagem> {
  const abertas = ctx.repos.tarefas.abertas();
  // Contexto do orquestrador: memória do repositório + o que cada tarefa aberta está alterando.
  const repo = await raizRepo(cwd).catch(() => null);
  const memoria = repo && ctx.config.memoria.ativa ? recuperar(ctx, repo, mensagem, ctx.config.memoria.itens_roteador) : [];
  const emUso = await arquivosEmUso(abertas);
  const intencao = await rotear(mensagem, resumirAbertas(abertas, emUso), {
    provider: ctx.provider(),
    modelo: ctx.config.roteador.modelo,
    onUso: (u) => registrarUso(ctx, 'roteador', u),
  }, memoria);
  ctx.log.info({ intencao: intencao.tipo }, 'mensagem roteada');
  if (intencao.tipo === 'nova_tarefa' && !o.forcarNova) {
    const dup = await duplicataNoRepo(ctx, intencao, mensagem, cwd, abertas);
    if (dup) {
      ctx.log.info({ taskId: dup.tarefa.id, similaridade: dup.similaridade }, 'possível duplicata');
      return {
        tipo: 'texto',
        pergunta: true,
        duplicataDe: dup.tarefa.id,
        texto:
          `Isso parece a tarefa #${dup.tarefa.id} "${dup.tarefa.titulo}" (${dup.tarefa.status}). ` +
          `Se for um complemento, diga algo como "na #${dup.tarefa.id}, ...". Se for outra coisa, peça de novo com --nova (ou /nova no modo interativo).`,
      };
    }
  }
  return aplicarIntencao(ctx, intencao, mensagem, cwd);
}

/** Procura duplicata só entre as tarefas abertas do mesmo repositório do pedido. */
async function duplicataNoRepo(ctx: Contexto, i: Extract<Intencao, { tipo: 'nova_tarefa' }>, mensagem: string, cwd: string, abertas: Tarefa[]): Promise<Duplicata | null> {
  const repo = await raizRepo(i.repo_dir ? path.resolve(cwd, i.repo_dir) : cwd).catch(() => null);
  // Tarefas que o orquestrador citou em "relacionadas" já foram consideradas e julgadas distintas.
  const citadas = new Set(i.relacionadas ?? []);
  const doRepo = (repo ? abertas.filter((t) => samePath(t.repo_dir, repo)) : abertas).filter((t) => !citadas.has(t.id));
  return procurarDuplicata({ titulo: i.titulo, brief: i.brief, mensagem }, doRepo, ctx.config.roteador.limiar_duplicata);
}

export async function aplicarIntencao(ctx: Contexto, i: Intencao, mensagem: string, cwd: string): Promise<ResultadoMensagem> {
  switch (i.tipo) {
    case 'nova_tarefa':
      return { tipo: 'tarefa_criada', tarefa: await criarTarefa(ctx, i, mensagem, cwd) };
    case 'continuar': {
      ctx.repos.mensagens.adicionar(i.taskId, 'complemento', i.complemento, false);
      return { tipo: 'complemento', tarefa: ctx.repos.tarefas.obter(i.taskId)! };
    }
    case 'status':
      return { tipo: 'status', tarefas: i.taskId ? [ctx.repos.tarefas.obter(i.taskId)].filter((t): t is Tarefa => !!t) : ctx.repos.tarefas.abertas() };
    case 'cancelar':
      return { tipo: 'cancelada', tarefa: cancelarTarefa(ctx, i.taskId) };
    case 'integrar':
      return { tipo: 'integrar', taskIds: i.taskIds, mensagem: 'Integração solicitada.' };
    case 'conversa':
      return { tipo: 'texto', texto: i.resposta, pergunta: false };
    case 'esclarecer':
      return { tipo: 'texto', texto: i.pergunta, pergunta: true };
  }
}

export async function criarTarefa(
  ctx: Contexto,
  i: Extract<Intencao, { tipo: 'nova_tarefa' }>,
  mensagem: string,
  cwd: string,
  opcoes: { executor?: string | undefined } = {},
): Promise<Tarefa> {
  const dirPedido = i.repo_dir ? path.resolve(cwd, i.repo_dir) : cwd;
  const repo = await raizRepo(dirPedido);
  if (!repo) throw new Error(`${dirPedido} não é um repositório git`);
  const stack = detectarStack(repo, ctx.detectores);
  const executor = opcoes.executor ?? ctx.config.executor.por_complexidade[i.complexidade] ?? ctx.config.executor.padrao;
  const modelo = ctx.config.modelos[i.complexidade] ?? ctx.config.modelos.media!;

  const t = ctx.repos.tarefas.criar({
    titulo: i.titulo, complexidade: i.complexidade, modelo, executor, repo_dir: repo,
    stack_detectada: JSON.stringify(stack), brief: i.brief,
  });
  ctx.repos.mensagens.adicionar(t.id, 'pedido', mensagem);
  try {
    const branch = await branchLivre(repo, nomeBranchTarefa(ctx.config.git.prefixo_branch, t.id, i.titulo));
    const wt = await criarWorktreeTarefa(repo, branch, dirWorktree(ctx.paths.worktrees, repo, t.id));
    const brief = montarBrief({
      id: t.id, titulo: i.titulo, objetivo: i.brief, complexidade: i.complexidade, repo,
      worktree: wt.worktreeDir, branch, branchBase: wt.branchBase, stack,
      memoria: await memoriaDoBrief(ctx, t.id, repo, `${i.titulo} ${i.brief}`, i.relacionadas ?? []),
    });
    const atual = ctx.repos.tarefas.atualizar(t.id, {
      brief, branch_base: wt.branchBase, branch_tarefa: branch, worktree_dir: wt.worktreeDir,
    });
    ctx.bus.emitir('tarefa.criada', { taskId: t.id, titulo: t.titulo, branch });
    ctx.log.info({ taskId: t.id, branch, stack: stack.stacks }, 'tarefa criada');
    return atual;
  } catch (e) {
    ctx.repos.tarefas.atualizar(t.id, { resultado: `falha ao preparar: ${(e as Error).message}` });
    mudarStatus(ctx, t.id, 'falhou', 'falha ao preparar worktree');
    throw e;
  }
}

/** Memória relevante, tarefas relacionadas e arquivos em uso pelas tarefas paralelas do mesmo repositório. */
async function memoriaDoBrief(ctx: Contexto, id: number, repo: string, consulta: string, relacionadas: number[]): Promise<string> {
  if (!ctx.config.memoria.ativa) return '';
  const itens = recuperar(ctx, repo, consulta, ctx.config.memoria.itens_brief);
  for (const rid of relacionadas) {
    const r = ctx.repos.tarefas.obter(rid);
    if (!r || r.id === id || itens.some((x) => x.tarefa?.startsWith(`#${rid} `) && x.tipo === 'tarefa')) continue;
    const texto = (r.resumo_agente ?? r.titulo).split('\n')[0]!;
    itens.push({ id: 0, tipo: 'tarefa', texto: `#${r.id} ${r.titulo}: ${texto}`.slice(0, 400), tarefa: `#${r.id} ${r.status}` });
  }
  const paralelas = ctx.repos.tarefas.abertas().filter((t) => t.id !== id && samePath(t.repo_dir, repo));
  const emUso = await arquivosEmUso(paralelas);
  const outras = paralelas.flatMap((t) => (emUso.get(t.id) ? [{ id: t.id, titulo: t.titulo, arquivos: emUso.get(t.id)! }] : []));
  return secaoMemoriaBrief(itens, outras);
}

/** Evita colidir com branch existente (ex.: banco recriado e ids reiniciados). */
async function branchLivre(repo: string, nome: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidato = n === 1 ? nome : `${nome}-${n}`;
    const r = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidato}`], { permitirFalha: true });
    if (r.code !== 0) return candidato;
  }
}

export function cancelarTarefa(ctx: Contexto, id: number): Tarefa {
  const t = ctx.repos.tarefas.obter(id);
  if (!t) throw new Error(`Tarefa #${id} não existe`);
  return mudarStatus(ctx, id, 'cancelada', 'pedido do desenvolvedor');
}

export function stackDaTarefa(t: Tarefa): StackDetectada {
  return JSON.parse(t.stack_detectada ?? 'null') as StackDetectada;
}

export interface OpcoesExecucao {
  confirmar: Confirmador;
  onEvento?: ((e: EventoAgente) => void) | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * Roda (ou retoma) o agente da tarefa até concluir, pedir esclarecimento ou falhar.
 * Complementos que chegarem durante a execução são entregues na etapa seguinte, na mesma sessão.
 */
export async function executarTarefa(ctx: Contexto, id: number, o: OpcoesExecucao): Promise<Tarefa> {
  for (;;) {
    const t = await executarEtapa(ctx, id, o);
    const pendentes = ctx.repos.mensagens.listar(id).some((m) => m.tipo === 'complemento' && !m.entregue);
    const podeSeguir = ['aguardando_merge', 'pendente', 'falhou'].includes(t.status) && !o.signal?.aborted;
    if (!pendentes || !podeSeguir) return t;
    ctx.log.info({ taskId: id }, 'entregando complementos na próxima etapa');
  }
}

async function executarEtapa(ctx: Contexto, id: number, o: OpcoesExecucao): Promise<Tarefa> {
  let t = ctx.repos.tarefas.obter(id);
  if (!t) throw new Error(`Tarefa #${id} não existe`);
  if (!t.worktree_dir || !t.branch_base) throw new Error(`Tarefa #${id} não tem worktree`);
  const worktreeDir = t.worktree_dir;
  if (!fs.existsSync(worktreeDir)) throw new Error(`Worktree da tarefa #${id} não existe mais: ${worktreeDir}`);

  const complementos = ctx.repos.mensagens.consumirComplementos(id);
  const primeira = !t.sessao_agente;
  const prompt = primeira
    ? [t.brief, ...complementos.map((c) => `\n## Complemento\n${c.conteudo}`)].join('\n')
    : `Complementos do desenvolvedor para a tarefa #${id}:\n${complementos.map((c) => `- ${c.conteudo}`).join('\n') || '- continue a tarefa'}\n\nAo terminar, responda novamente com o JSON de resumo.`;

  ctx.repos.tarefas.atualizar(id, { na_fila: 0 });
  t = mudarStatus(ctx, id, 'ativa', primeira ? 'agente iniciado' : 'agente retomado');
  const controle = new AbortController();
  if (o.signal?.aborted) controle.abort();
  o.signal?.addEventListener('abort', () => controle.abort(), { once: true });

  try {
    const exec = ctx.executor(t.executor);
    const r = await exec.executar({
      taskId: id, brief: t.brief, prompt, modelo: t.modelo, worktreeDir,
      stack: stackDaTarefa(t), maxTurnos: ctx.config.executor.max_turnos, sessao: t.sessao_agente ?? undefined,
      confirmar: async (p) => {
        ctx.bus.emitir('agente.confirmacao', { taskId: id, comando: p.comando, motivo: p.motivo });
        const ok = await o.confirmar(p);
        ctx.repos.mensagens.adicionar(id, 'confirmacao', `${ok ? 'permitido' : 'negado'}: ${p.comando} (${p.motivo})`);
        return ok;
      },
      onEvento: (e) => {
        ctx.bus.emitir('agente.evento', { taskId: id, evento: e });
        o.onEvento?.(e);
      },
      signal: controle.signal,
    });
    for (const u of r.usos) registrarUso(ctx, 'agente', u, id);
    if (r.sessao) ctx.repos.tarefas.atualizar(id, { sessao_agente: r.sessao });

    // Cancelada pelo desenvolvedor, ou interrompida (desligamento do daemon): quem interrompeu decide o status.
    if (ctx.repos.tarefas.obter(id)!.status === 'cancelada' || r.erro === 'cancelada' || controle.signal.aborted) {
      return ctx.repos.tarefas.obter(id)!;
    }
    if (!r.resumo) {
      ctx.repos.mensagens.adicionar(id, 'erro', r.erro ?? 'sem resumo');
      ctx.repos.tarefas.atualizar(id, { resultado: r.erro ?? 'sem resumo' });
      return mudarStatus(ctx, id, 'falhou', r.erro);
    }
    return await finalizar(ctx, ctx.repos.tarefas.obter(id)!, r.resumo);
  } catch (e) {
    const msg = (e as Error).message;
    ctx.repos.mensagens.adicionar(id, 'erro', msg);
    ctx.repos.tarefas.atualizar(id, { resultado: msg });
    if (ctx.repos.tarefas.obter(id)!.status === 'ativa') mudarStatus(ctx, id, 'falhou', 'erro no executor');
    throw e;
  }
}

function formatarResumo(r: ResumoAgente): string {
  const lista = (titulo: string, xs: string[]) => (xs.length ? `\n${titulo}:\n${xs.map((x) => `- ${x}`).join('\n')}` : '');
  return [
    r.resumo,
    lista('Arquivos', r.arquivos),
    lista('Decisões', r.decisoes),
    lista('Riscos', r.riscos),
    `\nTestes: ${r.testes.executados ? (r.testes.passaram ? 'passaram' : 'FALHARAM') : 'não executados'}${r.testes.comando ? ` (${r.testes.comando})` : ''}`,
  ].join('');
}

/** Commit pelo sistema (mensagem validada) e transição para aguardando_merge. */
async function finalizar(ctx: Contexto, t: Tarefa, r: ResumoAgente): Promise<Tarefa> {
  const id = t.id;
  const texto = formatarResumo(r);
  ctx.repos.tarefas.atualizar(id, { resumo_agente: texto });
  ctx.repos.mensagens.adicionar(id, 'resumo', texto);

  if (!r.concluida) {
    const pergunta = r.pergunta ?? 'O agente não concluiu e não informou o motivo.';
    ctx.repos.mensagens.adicionar(id, 'evento', `pergunta do agente: ${pergunta}`);
    ctx.repos.tarefas.atualizar(id, { resultado: `aguardando resposta: ${pergunta}` });
    await ctx.notifier.notificar({ titulo: `ybyra #${id} precisa de você`, corpo: pergunta.slice(0, 200), urgente: true });
    ctx.repos.tarefas.atualizar(id, { na_fila: 0 });
    return mudarStatus(ctx, id, 'pendente', 'agente pediu esclarecimento');
  }

  const msgCommit = mensagemCommitSegura(r.mensagem_commit, t.titulo);
  await commitTudo(t.worktree_dir!, msgCommit);

  // Defesa em profundidade: nenhum commit da branch pode violar a política.
  const ruins = (await mensagensDesde(t.worktree_dir!, t.branch_base!)).filter((c) => verificarTexto(c.msg).length);
  if (ruins.length) {
    const motivo = `commits violam a política: ${ruins.map((c) => c.sha.slice(0, 8)).join(', ')}`;
    ctx.repos.tarefas.atualizar(id, { resultado: motivo });
    return mudarStatus(ctx, id, 'falhou', motivo);
  }
  const semMudancas = (await git(t.worktree_dir!, ['rev-list', '--count', `${t.branch_base}..HEAD`])).stdout.trim() === '0';

  if (r.testes.executados && !r.testes.passaram) {
    ctx.repos.tarefas.atualizar(id, { resultado: 'testes falharam na branch da tarefa' });
    await ctx.notifier.notificar({ titulo: `ybyra #${id} falhou`, corpo: 'Os testes da tarefa falharam.', urgente: true });
    return mudarStatus(ctx, id, 'falhou', 'testes falharam');
  }
  ctx.repos.tarefas.atualizar(id, { resultado: semMudancas ? 'concluída sem alterações no código' : 'pronta para integração' });
  if (ctx.config.memoria.ativa) lembrarTarefa(ctx, t, r);
  await ctx.notifier.notificar({ titulo: `ybyra #${id} pronta`, corpo: `${t.titulo} — aguardando merge (${t.branch_tarefa})` });
  return mudarStatus(ctx, id, 'aguardando_merge', 'agente concluiu');
}

/** Usa a mensagem do agente se passar na política; senão gera uma neutra. */
export function mensagemCommitSegura(proposta: string, titulo: string): string {
  const limpa = proposta
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !/^[\w-]+-by:/i.test(l.trim()))
    .join('\n')
    .trim();
  if (limpa && /^\w+(\([\w./-]+\))?!?: .+/.test(limpa) && verificarTexto(limpa).length === 0) return limpa;
  const alt = `feat: ${titulo.charAt(0).toLowerCase()}${titulo.slice(1)}`.replace(/\s+/g, ' ').trim();
  return verificarTexto(alt).length === 0 ? alt : `feat: ${slugify(titulo).replace(/-/g, ' ')}`;
}

/* ---- recuperação na inicialização do daemon ---- */

/**
 * Tarefas `ativa` encontradas na inicialização foram interrompidas (o daemon é o único executor).
 * Com sessão do agente: voltam para a fila e são retomadas. Sem sessão: `falhou`. Worktrees são preservados.
 */
export function recuperarAoIniciar(ctx: Contexto): { retomadas: number[]; falhas: number[] } {
  const retomadas: number[] = [];
  const falhas: number[] = [];
  for (const t of ctx.repos.tarefas.listar({ status: ['ativa'] })) {
    if (t.sessao_agente) {
      ctx.repos.mensagens.adicionar(t.id, 'complemento', 'A execução anterior foi interrompida. Verifique o estado do worktree (git status/diff) e continue de onde parou.', false);
      mudarStatus(ctx, t.id, 'pendente', 'retomada após interrupção');
      ctx.repos.tarefas.atualizar(t.id, { na_fila: 1 });
      retomadas.push(t.id);
    } else {
      ctx.repos.tarefas.atualizar(t.id, { resultado: `interrompida; worktree preservado em ${t.worktree_dir ?? '?'}` });
      mudarStatus(ctx, t.id, 'falhou', 'processo interrompido');
      falhas.push(t.id);
    }
  }
  return { retomadas, falhas };
}

export { descreverStack };
