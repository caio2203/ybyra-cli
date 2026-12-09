import { canonico } from '../platform/paths.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitOut } from './git.js';
import { exigirMensagemValida, exigirNomeRefValido } from './commitPolicy.js';

export async function raizRepo(dir: string): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--show-toplevel'], { permitirFalha: true });
  return r.code === 0 ? canonico(r.stdout.trim()) : null;
}

export async function branchAtual(repo: string): Promise<string> {
  const b = await gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (b === 'HEAD') throw new Error('HEAD destacado: faça checkout de uma branch antes de criar tarefas');
  return b;
}

export async function temCommits(repo: string): Promise<boolean> {
  return (await git(repo, ['rev-parse', '--verify', 'HEAD'], { permitirFalha: true })).code === 0;
}

export function slugify(texto: string, max = 40): string {
  const s = texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  // Corta no último hífen dentro do limite, para não partir palavras.
  const cortado = s.length <= max ? s : s.slice(0, s.lastIndexOf('-', max) > 0 ? s.lastIndexOf('-', max) : max).replace(/-+$/g, '');
  return cortado || 'tarefa';
}

const PALAVRAS_PROIBIDAS = new Set(['claude', 'anthropic', 'ai', 'co-authored', 'generated']);

export function nomeBranchTarefa(prefixo: string, id: number, titulo: string): string {
  const limpo = titulo.split(/\s+/).filter((p) => !PALAVRAS_PROIBIDAS.has(p.toLowerCase().replace(/[^a-z-]/g, ''))).join(' ');
  const nome = `${prefixo}/${id}-${slugify(limpo)}`;
  exigirNomeRefValido(nome);
  return nome;
}

/** Diretório curto e estável por repositório (evita MAX_PATH no Windows). */
export function dirWorktree(base: string, repo: string, id: number): string {
  const h = crypto.createHash('sha1').update(path.resolve(repo).toLowerCase()).digest('hex').slice(0, 8);
  return path.join(base, h, String(id));
}

export interface WorktreeCriado {
  branchBase: string;
  branchTarefa: string;
  worktreeDir: string;
  baseSha: string;
}

/** Cria a branch da tarefa a partir da branch atual, em worktree próprio. Não toca no diretório do usuário. */
export async function criarWorktreeTarefa(repo: string, branchTarefa: string, worktreeDir: string, branchBase?: string): Promise<WorktreeCriado> {
  if (!(await temCommits(repo))) throw new Error('O repositório não tem commits; crie um commit inicial antes');
  const base = branchBase ?? (await branchAtual(repo));
  const baseSha = await gitOut(repo, ['rev-parse', base]);
  fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
  await git(repo, ['worktree', 'add', '-b', branchTarefa, worktreeDir, baseSha]);
  return { branchBase: base, branchTarefa, worktreeDir, baseSha };
}

export async function removerWorktree(repo: string, worktreeDir: string, branch?: string): Promise<void> {
  await git(repo, ['worktree', 'remove', '--force', worktreeDir], { permitirFalha: true });
  await git(repo, ['worktree', 'prune'], { permitirFalha: true });
  if (branch) await git(repo, ['branch', '-D', branch], { permitirFalha: true });
}

export async function temAlteracoes(dir: string): Promise<boolean> {
  return (await gitOut(dir, ['status', '--porcelain'])).length > 0;
}

/** Commit de tudo que estiver pendente no worktree, com mensagem validada. Retorna o sha ou null. */
export async function commitTudo(dir: string, mensagem: string): Promise<string | null> {
  exigirMensagemValida(mensagem);
  if (!(await temAlteracoes(dir))) return null;
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-F', '-'], { input: mensagem.replace(/\r\n/g, '\n') });
  return gitOut(dir, ['rev-parse', 'HEAD']);
}

/** Mensagens de commits da branch que não estão na base. */
export async function mensagensDesde(dir: string, base: string, ref = 'HEAD'): Promise<Array<{ sha: string; msg: string }>> {
  const out = (await git(dir, ['log', '--format=%H%x00%B%x01', `${base}..${ref}`])).stdout;
  return out
    .split('\x01')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [sha, msg] = s.split('\x00');
      return { sha: sha!.trim(), msg: (msg ?? '').trim() };
    });
}

export async function arquivosAlterados(dir: string, base: string, ref = 'HEAD'): Promise<string[]> {
  const out = await gitOut(dir, ['diff', '--name-only', `${base}...${ref}`]);
  return out ? out.split('\n') : [];
}
