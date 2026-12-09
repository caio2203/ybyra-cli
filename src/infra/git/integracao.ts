import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut } from './git.js';
import { exigirMensagemValida } from './commitPolicy.js';
import { samePath } from '../platform/paths.js';

export interface PassoSimulacao {
  branch: string;
  /** Arquivos com conflito textual ao aplicar esta branch sobre as anteriores. */
  conflitos: string[];
  /** Commit sintético (sem ref) com o resultado acumulado. */
  commitSimulado: string;
}

/**
 * Simula a integração acumulada das branches sobre `baseSha` com `git merge-tree --write-tree`,
 * sem tocar em nenhum diretório de trabalho. Cria apenas objetos soltos (commits sem ref).
 */
export async function simularMerges(repo: string, baseSha: string, branches: string[]): Promise<PassoSimulacao[]> {
  const passos: PassoSimulacao[] = [];
  let atual = baseSha;
  for (const b of branches) {
    const r = await git(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', atual, b], { permitirFalha: true });
    if (r.code !== 0 && r.code !== 1) throw new Error(`merge-tree falhou para ${b}: ${r.stderr.trim()}`);
    const [arvore, ...resto] = r.stdout.trim().split('\n');
    const conflitos = r.code === 1 ? [...new Set(resto.map((l) => l.trim()).filter(Boolean))] : [];
    const sha = await gitOut(repo, ['rev-parse', b]);
    const commit = await gitOut(repo, ['commit-tree', arvore!, '-p', atual, '-p', sha, '-m', `simulacao ${b}`]);
    passos.push({ branch: b, conflitos, commitSimulado: commit });
    atual = commit;
  }
  return passos;
}

/** A base avançou desde que a branch foi criada? (commits na base que a branch não tem) */
export async function baseAvancou(repo: string, base: string, branch: string): Promise<number> {
  return Number(await gitOut(repo, ['rev-list', '--count', `${branch}..${base}`]));
}

export interface ResultadoMerge {
  limpo: boolean;
  conflitos: string[];
}

/** Merge --no-ff no worktree de integração. Em conflito, deixa os marcadores para resolução. */
export async function mergeNoWorktree(dir: string, branch: string, mensagem: string): Promise<ResultadoMerge> {
  exigirMensagemValida(mensagem);
  const r = await git(dir, ['merge', '--no-ff', '--no-edit', '-m', mensagem, branch], { permitirFalha: true });
  if (r.code === 0) return { limpo: true, conflitos: [] };
  const conflitos = (await gitOut(dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
  if (!conflitos.length) throw new Error(`git merge ${branch} falhou: ${(r.stderr || r.stdout).trim()}`);
  return { limpo: false, conflitos };
}

const MARCADOR = /^(<{7}|={7}|>{7})( |$)/m;

/** Arquivos que ainda contêm marcadores de conflito. */
export function arquivosComMarcadores(dir: string, arquivos: string[]): string[] {
  return arquivos.filter((a) => {
    const p = path.join(dir, a);
    return fs.existsSync(p) && MARCADOR.test(fs.readFileSync(p, 'utf8'));
  });
}

/** Conclui um merge com conflitos já resolvidos no worktree. */
export async function concluirMerge(dir: string, mensagem: string): Promise<string> {
  exigirMensagemValida(mensagem);
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-F', '-'], { input: mensagem });
  return gitOut(dir, ['rev-parse', 'HEAD']);
}

export async function abortarMerge(dir: string): Promise<void> {
  await git(dir, ['merge', '--abort'], { permitirFalha: true });
}

/** Worktree (se houver) em que a branch está em checkout. */
export async function worktreeDaBranch(repo: string, branch: string): Promise<string | null> {
  const out = await gitOut(repo, ['worktree', 'list', '--porcelain']);
  let atual: string | null = null;
  for (const l of out.split('\n')) {
    if (l.startsWith('worktree ')) atual = l.slice(9);
    else if (l === `branch refs/heads/${branch}` && atual) return path.resolve(atual);
  }
  return null;
}

export class BaseAlteradaError extends Error {}

/**
 * Avança a branch base até `novo`, só por fast-forward e só se ela ainda estiver em `esperado`.
 * Se a base estiver em checkout num worktree (ex.: o diretório do desenvolvedor), atualiza os
 * arquivos com `merge --ff-only`, recusando se houver alterações locais nos arquivos rastreados.
 */
export async function avancarBase(repo: string, base: string, novo: string, esperado: string): Promise<void> {
  const atual = await gitOut(repo, ['rev-parse', `refs/heads/${base}`]);
  if (atual !== esperado) throw new BaseAlteradaError(`a branch ${base} avançou desde o início da integração (${esperado.slice(0, 8)} → ${atual.slice(0, 8)})`);
  const ancestral = await git(repo, ['merge-base', '--is-ancestor', esperado, novo], { permitirFalha: true });
  if (ancestral.code !== 0) throw new Error(`${novo.slice(0, 8)} não descende de ${base}; fast-forward impossível`);
  const wt = await worktreeDaBranch(repo, base);
  if (wt) {
    const sujo = (await gitOut(wt, ['status', '--porcelain', '--untracked-files=no'])).trim();
    if (sujo) throw new Error(`há alterações não commitadas em ${wt} (branch ${base}); faça commit ou stash antes de aprovar`);
    await git(wt, ['merge', '--ff-only', '-q', novo]);
  } else {
    await git(repo, ['update-ref', `refs/heads/${base}`, novo, esperado]);
  }
}

export { samePath };
