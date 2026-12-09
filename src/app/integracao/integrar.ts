import path from 'node:path';
import fs from 'node:fs';
import type { Contexto } from '../contexto.js';
import type { Integracao, StatusIntegracao, Tarefa } from '../../domain/tipos.js';
import type { Confirmador, ResumoAgente } from '../../ports/executor.js';
import { mudarStatus, registrarUso } from '../tarefas.js';
import { detectarStack, type StackDetectada } from '../stack.js';
import { analisarConflitosLogicos, ordemIntegracao, type Achado } from './analise.js';
import { verificar, descreverVerificacao, type Etapa, type ResultadoVerificacao } from './verificacao.js';
import { prompt, renderizar } from '../../prompts/index.js';
import { git, gitOut } from '../../infra/git/git.js';
import { dirWorktree, raizRepo, removerWorktree, temAlteracoes, commitTudo } from '../../infra/git/repo.js';
import {
  simularMerges, baseAvancou, mergeNoWorktree, arquivosComMarcadores, concluirMerge, abortarMerge, avancarBase,
} from '../../infra/git/integracao.js';
import { exigirNomeRefValido, verificarTexto } from '../../infra/git/commitPolicy.js';
import { mensagemCommitSegura } from '../tarefas.js';
import { lembrarIntegracao, recuperar, secaoMemoriaBrief } from '../memoria.js';
import { objetivo } from '../roteador.js';
import { shellDoSistema, type Shell } from '../../infra/shell.js';

export interface AnaliseIntegracao {
  ordem: number[];
  simulacao: Array<{ taskId: number; branch: string; conflitos: string[] }>;
  achados: Achado[];
  baseAvancou: Array<{ taskId: number; commits: number }>;
}

export interface ConflitoRegistrado {
  taskId: number;
  branch: string;
  arquivos: string[];
  resolucao: string;
}

export interface AjusteRegistrado {
  sha: string;
  mensagem: string;
  resumo: string;
}

export interface OpcoesIntegracao {
  confirmar: Confirmador;
  /** Devolve a tarefa ao agente original com instruções (o daemon enfileira). */
  devolver: (taskId: number, instrucoes: string) => void;
  shell?: Shell | undefined;
  signal?: AbortSignal | undefined;
}

const PRONTAS: Tarefa['status'][] = ['aguardando_merge'];

function json<T>(s: string | null, padrao: T): T {
  return s ? (JSON.parse(s) as T) : padrao;
}

export function lerAnalise(i: Integracao): AnaliseIntegracao | null {
  return json<AnaliseIntegracao | null>(i.analise, null);
}

function mudarStatusIntegracao(ctx: Contexto, id: number, status: StatusIntegracao, extra: Partial<Integracao> = {}, motivo?: string): Integracao {
  const i = ctx.repos.integracoes.atualizar(id, { ...extra, status });
  ctx.bus.emitir('integracao.status', { integracaoId: id, status, motivo });
  ctx.log.info({ integracaoId: id, status }, 'status da integração');
  return i;
}

function etapa(ctx: Contexto, id: number, texto: string): void {
  ctx.bus.emitir('integracao.status', { integracaoId: id, status: 'em_andamento', etapa: texto });
}

/** Seleciona as tarefas prontas a integrar (todas do mesmo repositório e da mesma base). */
export async function selecionarTarefas(ctx: Contexto, o: { taskIds?: number[] | undefined; cwd?: string | undefined }): Promise<Tarefa[]> {
  let ts: Tarefa[];
  if (o.taskIds?.length) {
    ts = o.taskIds.map((id) => {
      const t = ctx.repos.tarefas.obter(id);
      if (!t) throw new Error(`Tarefa #${id} não existe`);
      if (!PRONTAS.includes(t.status)) throw new Error(`Tarefa #${id} não está pronta para integração (${t.status})`);
      return t;
    });
  } else {
    const repo = o.cwd ? await raizRepo(o.cwd) : null;
    ts = ctx.repos.tarefas.listar({ status: PRONTAS, ...(repo ? { repoDir: repo } : {}) });
  }
  if (!ts.length) throw new Error('Nenhuma tarefa pronta para integração (aguardando_merge).');
  const grupos = new Set(ts.map((t) => `${t.repo_dir}::${t.branch_base}`));
  if (grupos.size > 1) {
    throw new Error(`As tarefas prontas são de repositórios ou bases diferentes (${[...grupos].join(', ')}). Rode dentro do repositório ou informe os ids.`);
  }
  return ts;
}

/** Fase 1: análise sem tocar em diretórios de trabalho + criação da branch e do worktree de integração. */
export async function prepararIntegracao(ctx: Contexto, o: { taskIds?: number[] | undefined; cwd?: string | undefined }): Promise<Integracao> {
  const tarefas = await selecionarTarefas(ctx, o);
  const repo = tarefas[0]!.repo_dir;
  const base = tarefas[0]!.branch_base!;
  const aberta = ctx.repos.integracoes.listar({ status: ['em_andamento', 'aguardando_aprovacao'], repoDir: repo })[0];
  if (aberta) throw new Error(`Já existe a integração #${aberta.id} (${aberta.status}) neste repositório: aprove ou descarte antes.`);

  const baseSha = await gitOut(repo, ['rev-parse', `refs/heads/${base}`]);
  const diffs = await Promise.all(
    tarefas.map(async (t) => ({ taskId: t.id, diff: (await git(repo, ['diff', '-U3', `${baseSha}...${t.branch_tarefa}`])).stdout })),
  );
  const achados = analisarConflitosLogicos(diffs);
  const ordem = ordemIntegracao(diffs, achados);
  const porId = new Map(tarefas.map((t) => [t.id, t]));
  const branches = ordem.map((id) => porId.get(id)!.branch_tarefa!);
  const sim = await simularMerges(repo, baseSha, branches);
  const analise: AnaliseIntegracao = {
    ordem,
    simulacao: sim.map((p, k) => ({ taskId: ordem[k]!, branch: p.branch, conflitos: p.conflitos })),
    achados,
    baseAvancou: await Promise.all(tarefas.map(async (t) => ({ taskId: t.id, commits: await baseAvancou(repo, base, t.branch_tarefa!) }))),
  };

  const agora = new Date();
  const carimbo = agora.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  let nome = `${ctx.config.git.prefixo_branch}/integracao-${carimbo}`;
  exigirNomeRefValido(nome);
  for (let n = 2; (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${nome}`], { permitirFalha: true })).code === 0; n++) {
    nome = `${ctx.config.git.prefixo_branch}/integracao-${carimbo}-${n}`;
  }

  const integ = ctx.repos.integracoes.criar({ repo_dir: repo, branch_integracao: nome, branch_base: base, base_sha: baseSha, tarefas: ordem });
  const wt = path.join(path.dirname(dirWorktree(ctx.paths.worktrees, repo, 0)), `int-${integ.id}`);
  let i: Integracao;
  try {
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    await git(repo, ['worktree', 'add', '-b', nome, wt, baseSha]);
    for (const t of tarefas) mudarStatus(ctx, t.id, 'em_integracao', `integração #${integ.id}`);
    i = ctx.repos.integracoes.atualizar(integ.id, { worktree_dir: wt, analise: JSON.stringify(analise) });
  } catch (e) {
    // Sem isto a integração ficaria em_andamento para sempre e bloquearia o repositório.
    for (const t of tarefas) if (ctx.repos.tarefas.obter(t.id)?.status === 'em_integracao') mudarStatus(ctx, t.id, 'aguardando_merge', 'preparação falhou');
    if (fs.existsSync(wt)) await removerWorktree(repo, wt, nome).catch(() => undefined);
    else await git(repo, ['branch', '-D', nome], { permitirFalha: true });
    mudarStatusIntegracao(ctx, integ.id, 'falhou', { resumo: `preparação falhou: ${(e as Error).message}` });
    throw e;
  }
  ctx.bus.emitir('integracao.status', { integracaoId: i.id, status: 'em_andamento', etapa: 'análise concluída' });
  return i;
}

function descreverTarefas(ctx: Contexto, ids: number[]): string {
  return ids
    .map((id) => {
      const t = ctx.repos.tarefas.obter(id)!;
      return `### Tarefa #${t.id}: ${t.titulo} (\`${t.branch_tarefa}\`)\n**Objetivo pedido:** ${objetivo(t.brief)}\n\n**O que o agente fez:**\n${t.resumo_agente ?? '(sem resumo)'}`;
    })
    .join('\n\n');
}

export function descreverAnalise(a: AnaliseIntegracao): string {
  const sim = a.simulacao.map((s) => `- #${s.taskId} ${s.branch}: ${s.conflitos.length ? `conflito textual em ${s.conflitos.join(', ')}` : 'merge limpo'}`);
  const ach = a.achados.map((x) => `- [${x.severidade}] ${x.tipo} (#${x.tarefas.join(', #')}): ${x.detalhe}`);
  const av = a.baseAvancou.filter((b) => b.commits > 0).map((b) => `- a base avançou ${b.commits} commit(s) desde a criação da tarefa #${b.taskId}`);
  return [`Ordem de merge: ${a.ordem.map((i) => `#${i}`).join(' → ')}`, ...sim, ...(ach.length ? ['Conflitos lógicos e avisos:', ...ach] : ['Nenhum conflito lógico detectado.']), ...av].join('\n');
}

/** Fase 2: merges, resolução, ajustes e verificação. Nunca altera a branch base. */
export async function executarIntegracao(ctx: Contexto, id: number, o: OpcoesIntegracao): Promise<Integracao> {
  let integ = ctx.repos.integracoes.obter(id)!;
  const dir = integ.worktree_dir!;
  const analise = lerAnalise(integ)!;
  const shell = o.shell ?? shellDoSistema();
  const stack = detectarStack(dir, ctx.detectores);
  const conflitos: ConflitoRegistrado[] = [];
  const ajustes: AjusteRegistrado[] = [];
  const merges: Array<{ taskId: number; sha: string }> = [];
  const timeoutMs = ctx.config.integracao.timeout_comando_s * 1000;
  let ultimoCriterios: ResumoAgente['criterios'];

  const salvar = () => ctx.repos.integracoes.atualizar(id, { conflitos: JSON.stringify(conflitos), ajustes: JSON.stringify(ajustes) });

  const agente = async (titulo: string, instrucoes: string): Promise<ResumoAgente | null> => {
    etapa(ctx, id, titulo);
    const texto = renderizar(prompt('integracao'), {
      id, etapa: titulo, branch: integ.branch_integracao, base: integ.branch_base,
      tarefas: descreverTarefas(ctx, analise.ordem), analise: descreverAnalise(analise), instrucoes,
      memoria: ctx.config.memoria.ativa ? secaoMemoriaBrief(recuperar(ctx, integ.repo_dir, analise.ordem.map((t) => ctx.repos.tarefas.obter(t)!.titulo).join(' '), ctx.config.memoria.itens_brief), []) : '',
      cmd_preparar: stack.comandos.preparar || '(não definido)', cmd_build: stack.comandos.build || '(não definido)', cmd_test: stack.comandos.test || '(não definido)', cmd_lint: stack.comandos.lint || '(não definido)',
    });
    const exec = ctx.executor(ctx.config.integracao.executor ?? ctx.config.executor.padrao);
    const r = await exec.executar({
      taskId: 0, chave: `integracao-${id}`, brief: texto, prompt: texto, modelo: ctx.config.integracao.modelo, worktreeDir: dir,
      stack, maxTurnos: ctx.config.executor.max_turnos, confirmar: o.confirmar,
      onEvento: (evento) => ctx.bus.emitir('integracao.evento', { integracaoId: id, evento }), signal: o.signal ?? new AbortController().signal,
    });
    for (const u of r.usos) registrarUso(ctx, 'integracao', u, undefined, id);
    if (!r.resumo) ctx.log.warn({ integracaoId: id, erro: r.erro }, 'agente de integração sem resumo');
    if (r.resumo?.aprendizados?.length && ctx.config.memoria.ativa) lembrarIntegracao(ctx, integ.repo_dir, id, r.resumo.aprendizados);
    return r.resumo;
  };

  /** Devolve tarefas ao agente original e encerra a integração como falha (a base não muda). */
  const devolverEFalhar = (devolver: Array<{ taskId: number; instrucoes: string }>, motivo: string): Integracao => {
    // Primeiro as tarefas saem de em_integracao; depois voltam ao agente original com as instruções.
    const i = falhar(motivo, devolver.map((d) => `#${d.taskId}`).join(', ') || null);
    for (const d of devolver) {
      if (!analise.ordem.includes(d.taskId)) continue;
      ctx.repos.mensagens.adicionar(d.taskId, 'evento', `devolvida pela integração #${id}`);
      o.devolver(d.taskId, `[Integração #${id}] ${d.instrucoes}`);
    }
    return i;
  };

  const falhar = (motivo: string, culpado: string | null, verificacao?: ResultadoVerificacao): Integracao => {
    for (const tid of analise.ordem) {
      const t = ctx.repos.tarefas.obter(tid)!;
      if (t.status === 'em_integracao') mudarStatus(ctx, tid, 'aguardando_merge', `integração #${id} falhou`);
    }
    salvar();
    const resumo = montarResumo(ctx, ctx.repos.integracoes.obter(id)!, analise, conflitos, ajustes, verificacao, motivo);
    const i = mudarStatusIntegracao(ctx, id, 'falhou', { culpado, resumo, ...(verificacao ? { resultado_testes: JSON.stringify(verificacao) } : {}) }, motivo);
    if (ctx.config.memoria.ativa) {
      lembrarIntegracao(ctx, integ.repo_dir, id, [
        `Integração #${id} de ${analise.ordem.map((t) => `#${t}`).join(', ')} falhou: ${motivo}${culpado ? ` (causa: ${culpado})` : ''}`,
      ]);
    }
    void ctx.notifier.notificar({ titulo: `ybyra: integração #${id} falhou`, corpo: motivo.slice(0, 200), urgente: true });
    return i;
  };

  try {
    // 1. Merges na ordem definida, resolvendo conflitos textuais.
    for (const tid of analise.ordem) {
      const t = ctx.repos.tarefas.obter(tid)!;
      etapa(ctx, id, `merge de ${t.branch_tarefa}`);
      const r = await mergeNoWorktree(dir, t.branch_tarefa!, `chore(integracao): integra ${t.branch_tarefa}`);
      if (!r.limpo) {
        const resumo = await agente(
          `resolver conflitos do merge de #${tid}`,
          `O merge de \`${t.branch_tarefa}\` (tarefa #${tid}) gerou conflitos textuais em:\n${r.conflitos.map((c) => `- ${c}`).join('\n')}\n\n` +
            'Resolva os conflitos editando esses arquivos (remova todos os marcadores <<<<<<< ======= >>>>>>>), preservando a intenção das tarefas envolvidas. ' +
            'Rode os testes do projeto se possível. Não faça commit: o sistema conclui o merge.',
        );
        if (resumo?.devolver?.length) {
          await abortarMerge(dir);
          return devolverEFalhar(resumo.devolver, `conflito no merge de #${tid} exige mudança grande: tarefa devolvida ao agente`);
        }
        const restantes = arquivosComMarcadores(dir, r.conflitos);
        if (!resumo?.concluida || restantes.length) {
          await abortarMerge(dir);
          return falhar(`conflitos do merge de #${tid} não resolvidos${restantes.length ? ` (${restantes.join(', ')})` : ''}`, `#${tid}`);
        }
        await concluirMerge(dir, `chore(integracao): integra ${t.branch_tarefa} resolvendo conflitos em ${r.conflitos.join(', ')}`.slice(0, 200));
        conflitos.push({ taskId: tid, branch: t.branch_tarefa!, arquivos: r.conflitos, resolucao: resumo.resumo });
      }
      merges.push({ taskId: tid, sha: await gitOut(dir, ['rev-parse', 'HEAD']) });
      salvar();
    }

    // 2. Conflitos lógicos: revisão e ajustes pela sessão de integração.
    const logicos = analise.achados.filter((a) => a.severidade === 'conflito');
    if (logicos.length) {
      const resumo = await agente(
        'revisar conflitos lógicos e ajustar',
        'Todas as branches já foram mescladas. A análise apontou conflitos lógicos que o Git não acusa:\n' +
          logicos.map((a) => `- ${a.tipo} (#${a.tarefas.join(', #')}): ${a.detalhe}`).join('\n') +
          '\n\nVerifique cada um no código mesclado e corrija o que for necessário (nomes duplicados, imports, ordem de migrations, ' +
          'rotas duplicadas, dependências, testes que precisam refletir as mudanças juntas). Depois rode build e testes e avalie o critério de cada tarefa.',
      );
      if (resumo?.devolver?.length) return devolverEFalhar(resumo.devolver, 'ajuste grande necessário: tarefa(s) devolvida(s) ao agente original');
      await registrarAjuste(resumo, 'fix(integracao): ajusta conflitos lógicos entre as tarefas');
    }

    // 3. Verificação pelo sistema.
    etapa(ctx, id, 'verificação: build, lint e testes');
    let v = await verificar(dir, stack, shell, { timeoutMs, signal: o.signal });
    if (!v.ok) {
      const culpado = await localizarCulpado(ctx, dir, integ, merges, stack, shell, timeoutMs, o.signal);
      if (culpado.base) {
        return falhar(`a verificação falha também na ${integ.branch_base} sem nenhuma tarefa: o problema é do ambiente ou da própria base, não das tarefas`, null, v);
      }
      if (culpado.taskId !== null && culpado.sozinha) {
        const falha = v.passos.find((p) => !p.ok)!;
        return devolverEFalhar(
          [{ taskId: culpado.taskId, instrucoes: `A verificação falha na própria branch da tarefa (\`${falha.comando}\`). Corrija e rode os testes novamente.\n\nSaída:\n${falha.saida.slice(-1500)}` }],
          `verificação falhou por causa da tarefa #${culpado.taskId} (falha também isolada)`,
        );
      }
      // Falha da combinação: uma tentativa de correção na integração.
      const falha = v.passos.find((p) => !p.ok)!;
      const resumo = await agente(
        'corrigir falha de verificação',
        `A verificação falhou após integrar ${culpado.taskId !== null ? `a tarefa #${culpado.taskId}` : 'os ajustes'} (cada branch passa sozinha). ` +
          `Etapa ${falha.etapa}: \`${falha.comando}\` (código ${falha.codigo}).\n\nSaída:\n${falha.saida.slice(-3000)}\n\n` +
          'Corrija a incompatibilidade entre as mudanças, se for pequena. Se exigir mudar a intenção de uma tarefa, devolva-a.',
      );
      if (resumo?.devolver?.length) return devolverEFalhar(resumo.devolver, 'falha de verificação exige mudança grande: tarefa(s) devolvida(s)');
      await registrarAjuste(resumo, 'fix(integracao): corrige incompatibilidade entre as tarefas');
      etapa(ctx, id, 'verificação após correção');
      v = await verificar(dir, stack, shell, { timeoutMs, signal: o.signal });
      if (!v.ok) {
        const alvo = culpado.taskId !== null ? `#${culpado.taskId}` : 'ajustes da integração';
        return falhar(`verificação falhou; causa provável: ${alvo}${culpado.taskId !== null ? ' combinada com as tarefas anteriores' : ''}`, alvo, v);
      }
    }

    // 4. Pronta para aprovação.
    const criterios = ultimoCriterios;
    integ = ctx.repos.integracoes.obter(id)!;
    salvar();
    const resumoFinal = montarResumo(ctx, integ, analise, conflitos, ajustes, v, undefined, criterios);
    mudarStatusIntegracao(ctx, id, 'aguardando_aprovacao', { resultado_testes: JSON.stringify(v), resumo: resumoFinal });
    if (ctx.config.memoria.ativa) {
      lembrarIntegracao(ctx, integ.repo_dir, id, [
        ...conflitos.map((c) => `Integração #${id}: #${c.taskId} conflitou em ${c.arquivos.join(', ')} com tarefas anteriores; resolução: ${c.resolucao}`),
        ...ajustes.map((x) => `Integração #${id} precisou de ajuste entre tarefas: ${x.mensagem.split('\n')[0]}${x.resumo ? ` — ${x.resumo}` : ''}`),
        ...analise.achados.filter((a) => a.severidade === 'conflito').map((a) => `Conflito lógico ${a.tipo} entre #${a.tarefas.join(' e #')}: ${a.detalhe}`),
      ]);
    }
    void ctx.notifier.notificar({ titulo: `ybyra: integração #${id} aguarda aprovação`, corpo: `${analise.ordem.length} tarefa(s) · testes ok — yy aprovar ${id}` });

    const semMudancasManuais = !conflitos.length && !ajustes.length && !analise.achados.some((a) => a.severidade === 'conflito');
    if (ctx.config.merge.auto && semMudancasManuais) return await aprovarIntegracao(ctx, id);
    return ctx.repos.integracoes.obter(id)!;
  } catch (e) {
    await abortarMerge(dir).catch(() => undefined);
    return falhar(`erro na integração: ${(e as Error).message}`, null);
  }

  // Funções auxiliares com acesso ao estado acima.
  async function registrarAjuste(resumo: ResumoAgente | null, padrao: string): Promise<void> {
    if (resumo?.criterios) ultimoCriterios = resumo.criterios;
    if (!(await temAlteracoes(dir))) return;
    const msg = resumo?.mensagem_commit && verificarTexto(resumo.mensagem_commit).length === 0 ? mensagemCommitSegura(resumo.mensagem_commit, padrao.replace(/^fix\(integracao\): /, '')) : padrao;
    const sha = await commitTudo(dir, msg);
    if (sha) ajustes.push({ sha, mensagem: msg, resumo: resumo?.resumo ?? '' });
    salvar();
  }
}
interface Culpado {
  taskId: number | null;
  /** A branch da tarefa falha também isoladamente. */
  sozinha: boolean;
  /** A base, sem nenhuma tarefa, já falha: ambiente ou base quebrados. */
  base?: boolean;
}

/** Reexecuta a verificação em cada commit de merge para achar a primeira tarefa que quebra. */
async function localizarCulpado(
  ctx: Contexto, dir: string, integ: Integracao, merges: Array<{ taskId: number; sha: string }>,
  stack: StackDetectada, shell: Shell, timeoutMs: number, signal?: AbortSignal,
): Promise<Culpado> {
  etapa(ctx, integ.id, 'localizando a tarefa que causou a falha');
  const etapas: Etapa[] = ['preparar', 'build', 'test'];
  try {
    await git(dir, ['checkout', '-q', '--detach', integ.base_sha!]);
    if (!(await verificar(dir, stack, shell, { etapas, timeoutMs, signal })).ok) return { taskId: null, sozinha: false, base: true };
    for (const m of merges) {
      await git(dir, ['checkout', '-q', '--detach', m.sha]);
      const v = await verificar(dir, stack, shell, { etapas, timeoutMs, signal });
      if (!v.ok) {
        const t = ctx.repos.tarefas.obter(m.taskId)!;
        await git(dir, ['checkout', '-q', '--detach', t.branch_tarefa!]);
        const sozinha = !(await verificar(dir, stack, shell, { etapas, timeoutMs, signal })).ok;
        return { taskId: m.taskId, sozinha };
      }
    }
    return { taskId: null, sozinha: false };
  } finally {
    await git(dir, ['checkout', '-q', integ.branch_integracao]);
  }
}

function montarResumo(
  ctx: Contexto, i: Integracao, a: AnaliseIntegracao, conflitos: ConflitoRegistrado[], ajustes: AjusteRegistrado[],
  v?: ResultadoVerificacao, falha?: string, criterios?: ResumoAgente['criterios'],
): string {
  const tarefas = a.ordem.map((id) => {
    const t = ctx.repos.tarefas.obter(id)!;
    const c = criterios?.find((x) => x.taskId === id);
    return `- #${id} ${t.titulo} (\`${t.branch_tarefa}\`)${c ? ` — critério: ${c.cumpre ? 'cumpre' : 'NÃO cumpre'}${c.observacao ? ` (${c.observacao})` : ''}` : ''}`;
  });
  return [
    `Integração #${i.id}: \`${i.branch_integracao}\` → \`${i.branch_base}\``,
    falha ? `\n**Falhou:** ${falha}. A branch ${i.branch_base} não foi alterada.` : '',
    '\nBranches integradas (ordem):', ...tarefas,
    '\nAnálise:', descreverAnalise(a),
    '\nConflitos encontrados e resolução:',
    ...(conflitos.length ? conflitos.map((c) => `- #${c.taskId} em ${c.arquivos.join(', ')}: ${c.resolucao.split('\n')[0]}`) : ['- nenhum conflito textual']),
    '\nCommits de ajuste:',
    ...(ajustes.length ? ajustes.map((x) => `- ${x.sha.slice(0, 8)} ${x.mensagem.split('\n')[0]}`) : ['- nenhum']),
    ...(v ? ['\nVerificação:', descreverVerificacao(v)] : []),
  ].filter((l) => l !== '').join('\n');
}

/** Aprovação: avança a base por fast-forward e limpa worktrees e branches (configurável). */
export async function aprovarIntegracao(ctx: Contexto, id: number): Promise<Integracao> {
  const i = ctx.repos.integracoes.obter(id);
  if (!i) throw new Error(`Integração #${id} não existe`);
  if (i.status !== 'aguardando_aprovacao') throw new Error(`Integração #${id} está ${i.status}`);
  const novo = await gitOut(i.repo_dir, ['rev-parse', `refs/heads/${i.branch_integracao}`]);
  await avancarBase(i.repo_dir, i.branch_base, novo, i.base_sha!);
  const ids = json<number[]>(i.tarefas_incluidas, []);
  for (const tid of ids) {
    const t = ctx.repos.tarefas.obter(tid);
    if (t?.status === 'em_integracao') mudarStatus(ctx, tid, 'concluida', `integrada em ${i.branch_base} (integração #${id})`);
  }
  const aprovada = mudarStatusIntegracao(ctx, id, 'aprovada', { commit_final: novo });
  void ctx.notifier.notificar({ titulo: `ybyra: integração #${id} aprovada`, corpo: `${i.branch_base} avançou para ${novo.slice(0, 8)}` });
  if (!ctx.config.git.manter_branches) await limpar(ctx, aprovada, ids);
  return aprovada;
}

/** Descarta a integração: as tarefas voltam a aguardar merge; a base não muda. */
export async function descartarIntegracao(ctx: Contexto, id: number): Promise<Integracao> {
  const i = ctx.repos.integracoes.obter(id);
  if (!i) throw new Error(`Integração #${id} não existe`);
  if (['aprovada', 'descartada'].includes(i.status)) throw new Error(`Integração #${id} já está ${i.status}`);
  if (i.status === 'em_andamento') throw new Error(`Integração #${id} ainda está em andamento`);
  for (const tid of json<number[]>(i.tarefas_incluidas, [])) {
    if (ctx.repos.tarefas.obter(tid)?.status === 'em_integracao') mudarStatus(ctx, tid, 'aguardando_merge', `integração #${id} descartada`);
  }
  if (i.worktree_dir) await removerWorktree(i.repo_dir, i.worktree_dir, i.branch_integracao);
  return mudarStatusIntegracao(ctx, id, 'descartada');
}

async function limpar(ctx: Contexto, i: Integracao, ids: number[]): Promise<void> {
  if (i.worktree_dir) await removerWorktree(i.repo_dir, i.worktree_dir, i.branch_integracao);
  for (const tid of ids) {
    const t = ctx.repos.tarefas.obter(tid);
    if (t?.worktree_dir) await removerWorktree(t.repo_dir, t.worktree_dir, t.branch_tarefa ?? undefined);
  }
}

/** Remove worktree e branch de uma tarefa encerrada (cancelada, falhou ou concluída). */
export async function descartarTarefa(ctx: Contexto, taskId: number): Promise<Tarefa> {
  const t = ctx.repos.tarefas.obter(taskId);
  if (!t) throw new Error(`Tarefa #${taskId} não existe`);
  if (!['cancelada', 'falhou', 'concluida'].includes(t.status)) throw new Error(`Tarefa #${taskId} está ${t.status}; cancele antes de descartar`);
  if (t.worktree_dir) await removerWorktree(t.repo_dir, t.worktree_dir, t.branch_tarefa ?? undefined);
  ctx.repos.mensagens.adicionar(taskId, 'evento', 'worktree e branch removidos');
  return t;
}
