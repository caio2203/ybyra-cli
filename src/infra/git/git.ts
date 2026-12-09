import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { toLf } from '../platform/paths.js';

const pexec = promisify(execFile);

export class GitError extends Error {
  constructor(public readonly args: string[], public readonly stderr: string, public readonly code: number | null) {
    super(`git ${args.join(' ')} falhou (${code}): ${stderr.trim()}`);
  }
}

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * Executa git sem shell (sem injeção, mesmo comportamento no Linux e Windows).
 * Nunca altera user.name/user.email: autor e committer vêm da config do usuário.
 */
export async function git(cwd: string, args: string[], opts: { permitirFalha?: boolean; input?: string } = {}): Promise<GitResult> {
  try {
    const p = pexec('git', args, {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      windowsHide: true,
    });
    if (opts.input !== undefined) {
      p.child.stdin?.end(opts.input);
    }
    const { stdout, stderr } = await p;
    return { stdout: toLf(stdout), stderr: toLf(stderr), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; code?: number | string };
    const code = typeof err.code === 'number' ? err.code : null;
    if (code === null && err.code !== undefined) throw e; // ENOENT etc.
    const res = { stdout: toLf(err.stdout ?? ''), stderr: toLf(err.stderr ?? ''), code: code ?? 1 };
    if (opts.permitirFalha) return res;
    throw new GitError(args, res.stderr || res.stdout, code);
  }
}

export async function gitOut(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).stdout.trim();
}
