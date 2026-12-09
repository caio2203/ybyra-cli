import type { Contexto } from './contexto.js';
import type { ResumoAgente } from '../ports/executor.js';
import type { Tarefa } from '../domain/tipos.js';
import type { RegistroMemoria, TipoMemoria } from '../infra/db/repos.js';
import { termos, similaridade } from './duplicatas.js';
import { git } from '../infra/git/git.js';
import { raizRepo } from '../infra/git/repo.js';
import { TIPOS_MEMORIA } from '../infra/db/repos.js';

/**
 * Memória persistente por repositório, compartilhada entre agentes e lida pelo orquestrador.
 *
 * Alimentada automaticamente:
 *  - quando um agente conclui: o que a tarefa fez (resumo + arquivos), as decisões e as convenções que descobriu;
 *  - quando uma integração resolve conflitos, faz ajustes ou falha: o aprendizado.
 *
 * E manualmente (CLI, modo interativo, sessão do Claude Code): notas e convenções, que podem ser fixadas.
 *
 * Consumida por:
 *  - o roteador, para decidir entre complemento e tarefa nova, e escrever briefs que respeitem o que já foi decidido;
 *  - o brief de cada agente: convenções, decisões relevantes e o que as tarefas em andamento estão mexendo;
 *  - o contexto inicial da sessão do Claude Code.
 */

export const LIMITE_TEXTO = 400;

const curto = (s: string, n = LIMITE_TEXTO) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Grava evitando repetir o que já existe (mesmo tipo e texto quase igual no mesmo repositório). */
export function lembrar(ctx: Contexto, m: Omit<RegistroMemoria, 'id' | 'criado_em' | 'usos'>): RegistroMemoria | null {
  const conteudo = curto(m.conteudo);
  if (!conteudo) return null;
  const novos = termos(conteudo);
  // Fatos (decisão, convenção, aprendizado, nota) se comparam entre si: o mesmo fato chega por tipos diferentes.
  // shortcut: comparação por palavras não pega paráfrase (medido: 0.50 para paráfrase × 0.46 para fatos distintos); o prompt pede para não repetir.
  const tipos = m.tipo === 'tarefa' ? (['tarefa'] as const) : (['decisao', 'convencao', 'aprendizado', 'nota'] as const);
  const parecida = ctx.repos.memoria
    .listar({ repoDir: m.repo_dir, tipos })
    .find((x) => x.conteudo === conteudo || similaridade(novos, termos(x.conteudo)) >= 0.75);
  if (parecida) return null;
  return ctx.repos.memoria.adicionar({ ...m, conteudo });
}

/** Chamado quando um agente conclui uma tarefa. */
export function lembrarTarefa(ctx: Contexto, t: Tarefa, r: ResumoAgente): void {
  const base = { repo_dir: t.repo_dir, task_id: t.id, integracao_id: null, fixada: 0 };
  lembrar(ctx, { ...base, tipo: 'tarefa', conteudo: `#${t.id} ${t.titulo}: ${r.resumo}`, arquivos: JSON.stringify(r.arquivos.slice(0, 30)) });
  for (const d of r.decisoes.slice(0, 8)) lembrar(ctx, { ...base, tipo: 'decisao', conteudo: d, arquivos: '[]' });
  for (const c of (r.aprendizados ?? []).slice(0, 8)) lembrar(ctx, { ...base, tipo: 'convencao', conteudo: c, arquivos: '[]' });
}

/** Chamado ao fim de uma integração (sucesso ou falha). */
export function lembrarIntegracao(ctx: Contexto, repo: string, integracaoId: number, textos: string[]): void {
  for (const x of textos.slice(0, 10)) {
    lembrar(ctx, { repo_dir: repo, task_id: null, integracao_id: integracaoId, fixada: 0, tipo: 'aprendizado', conteudo: x, arquivos: '[]' });
  }
}

export interface ItemContexto {
  id: number;
  tipo: TipoMemoria;
  texto: string;
  /** Situação da tarefa de origem: ajuda a saber se aquilo já está na base. */
  tarefa?: string;
  arquivos?: string[];
}

/**
 * Seleciona o que vale a pena mostrar para um pedido: fixadas e convenções sempre;
 * o resto por relevância (termos em comum) com um pequeno bônus de recência.
 */
export function recuperar(ctx: Contexto, repo: string, consulta: string, limite = 12): ItemContexto[] {
  const todos = ctx.repos.memoria.listar({ repoDir: repo });
  if (!todos.length) return [];
  const q = termos(consulta);
  const recentes = new Map(todos.slice(-20).map((m, i, arr) => [m.id, (i + 1) / arr.length]));
  const pontuados = todos.map((m) => {
    const rel = q.size ? sobreposicao(q, termos(`${m.conteudo} ${(JSON.parse(m.arquivos) as string[]).join(' ')}`)) : 0;
    const fixo = m.fixada ? 10 : m.tipo === 'convencao' ? 2 : 0;
    return { m, nota: fixo + rel * 3 + (recentes.get(m.id) ?? 0) * 0.5 };
  });
  const escolhidos = pontuados
    .filter((p) => p.nota > 0.25)
    .sort((a, b) => b.nota - a.nota)
    .slice(0, limite)
    .map((p) => p.m);
  ctx.repos.memoria.marcarUso(escolhidos.map((m) => m.id));
  return escolhidos.map((m) => {
    const t = m.task_id ? ctx.repos.tarefas.obter(m.task_id) : undefined;
    const arquivos = JSON.parse(m.arquivos) as string[];
    return {
      id: m.id,
      tipo: m.tipo,
      texto: m.conteudo,
      ...(t ? { tarefa: `#${t.id} ${situacao(t)}` } : {}),
      ...(arquivos.length ? { arquivos: arquivos.slice(0, 10) } : {}),
    };
  });
}

/** Fração dos termos da consulta que aparecem no item (consultas curtas também pontuam). */
function sobreposicao(q: Set<string>, item: Set<string>): number {
  let comum = 0;
  for (const t of q) if (item.has(t)) comum++;
  return comum / q.size;
}

function situacao(t: Tarefa): string {
  switch (t.status) {
    case 'concluida':
      return 'já integrada na base';
    case 'aguardando_merge':
    case 'em_integracao':
      return 'pronta, ainda não integrada';
    case 'cancelada':
      return 'cancelada';
    case 'falhou':
      return 'falhou';
    default:
      return 'em andamento';
  }
}

/** Arquivos que cada tarefa aberta está alterando (commits da branch + mudanças ainda não commitadas). */
export async function arquivosEmUso(abertas: Tarefa[]): Promise<Map<number, string[]>> {
  const r = new Map<number, string[]>();
  await Promise.all(
    abertas.map(async (t) => {
      if (!t.worktree_dir || !t.branch_base) return;
      const [commits, locais] = await Promise.all([
        git(t.worktree_dir, ['diff', '--name-only', `${t.branch_base}...HEAD`], { permitirFalha: true }),
        git(t.worktree_dir, ['status', '--porcelain', '--untracked-files=all'], { permitirFalha: true }),
      ]);
      const nomes = new Set([
        ...commits.stdout.split('\n'),
        ...locais.stdout.split('\n').map((l) => l.slice(3).replace(/^.* -> /, '')),
      ].map((s) => s.trim()).filter(Boolean));
      if (nomes.size) r.set(t.id, [...nomes].slice(0, 30));
    }),
  );
  return r;
}

/** Texto para o brief do agente: memória relevante + o que as outras tarefas abertas estão mexendo. */
export function secaoMemoriaBrief(itens: ItemContexto[], outras: Array<{ id: number; titulo: string; arquivos: string[] }>): string {
  const partes: string[] = [];
  if (itens.length) {
    partes.push('## Memória do projeto', 'O que já se sabe deste repositório (de tarefas e integrações anteriores). Respeite convenções e decisões; se precisar contrariar uma, justifique no resumo.');
    for (const i of itens) partes.push(`- [${i.tipo}] ${i.texto}${i.tarefa ? ` (${i.tarefa})` : ''}`);
  }
  if (outras.length) {
    partes.push('', '## Tarefas em paralelo no mesmo repositório', 'Outros agentes estão alterando estes arquivos em outras branches. Evite mudanças desnecessárias neles para não gerar conflito; se precisar mexer, mantenha a mudança mínima e cite no resumo.');
    for (const o of outras) partes.push(`- #${o.id} ${o.titulo}: ${o.arquivos.slice(0, 12).join(', ')}${o.arquivos.length > 12 ? ', …' : ''}`);
  }
  return partes.join('\n');
}

export interface PedidoMemoria {
  acao: 'listar' | 'buscar' | 'adicionar' | 'remover' | 'fixar' | 'desafixar';
  cwd: string;
  texto?: string | undefined;
  tipo?: TipoMemoria | undefined;
  id?: number | undefined;
  fixar?: boolean | undefined;
}

/** Operações de memória usadas pelo daemon (CLI, modo interativo e MCP passam por aqui). */
export async function operarMemoria(ctx: Contexto, p: PedidoMemoria): Promise<RegistroMemoria[] | ItemContexto[] | RegistroMemoria | boolean> {
  const repo = await raizRepo(p.cwd);
  if (!repo) throw new Error(`${p.cwd} não é um repositório git`);
  const doRepo = (id: number) => {
    const m = ctx.repos.memoria.obter(id);
    if (!m || m.repo_dir !== repo) throw new Error(`Memória ${id} não existe neste repositório`);
    return m;
  };
  switch (p.acao) {
    case 'listar':
      return ctx.repos.memoria.listar({ repoDir: repo, ...(p.tipo ? { tipos: [p.tipo] } : {}) });
    case 'buscar':
      return recuperar(ctx, repo, p.texto ?? '', 20);
    case 'adicionar': {
      if (!p.texto?.trim()) throw new Error('informe o texto');
      const tipo = p.tipo ?? 'nota';
      if (!TIPOS_MEMORIA.includes(tipo)) throw new Error(`tipo inválido: ${tipo}`);
      const m = lembrar(ctx, { repo_dir: repo, tipo, conteudo: p.texto, arquivos: '[]', task_id: null, integracao_id: null, fixada: p.fixar ? 1 : 0 });
      if (!m) throw new Error('já existe uma memória igual ou muito parecida');
      return m;
    }
    case 'remover':
      doRepo(p.id!);
      return ctx.repos.memoria.remover(p.id!);
    case 'fixar':
    case 'desafixar':
      doRepo(p.id!);
      return ctx.repos.memoria.fixar(p.id!, p.acao === 'fixar')!;
  }
}
