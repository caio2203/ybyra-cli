import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Procura um executável no PATH respeitando PATHEXT no Windows. */
export function encontrarExecutavel(nome: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (path.isAbsolute(nome)) return fs.existsSync(nome) ? nome : null;
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', ...(env['PATHEXT'] ?? '.CMD;.BAT').toLowerCase().split(';').filter((e) => e && e !== '.exe'), ''] : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, nome + e);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* segue */
      }
    }
  }
  return null;
}

export interface OpcoesProcesso {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  input?: string | undefined;
  signal?: AbortSignal | undefined;
  onLinha?: ((linha: string) => void) | undefined;
  timeoutMs?: number | undefined;
}

export interface SaidaProcesso {
  code: number | null;
  stdout: string;
  stderr: string;
  abortado: boolean;
}

/**
 * Executa um programa sem shell. Scripts .cmd/.bat do Windows passam pelo cmd.exe
 * (argumentos com aspas devem ir por arquivo ou stdin nesse caso).
 */
export function rodar(exe: string, args: string[], o: OpcoesProcesso = {}): Promise<SaidaProcesso> {
  let cmd = exe;
  let argv = args;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    cmd = process.env['ComSpec'] ?? 'cmd.exe';
    argv = ['/d', '/s', '/c', `"${[exe, ...args].map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(' ')}"`];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, {
      cwd: o.cwd,
      env: o.env ?? process.env,
      windowsHide: true,
      windowsVerbatimArguments: cmd !== exe,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let resto = '';
    let abortado = false;
    const matar = () => {
      abortado = true;
      child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
    };
    o.signal?.addEventListener('abort', matar, { once: true });
    const timer = o.timeoutMs ? setTimeout(matar, o.timeoutMs) : undefined;
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
      if (o.onLinha) {
        const partes = (resto + d).split(/\r?\n/);
        resto = partes.pop() ?? '';
        for (const l of partes) if (l) o.onLinha(l);
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      o.signal?.removeEventListener('abort', matar);
      if (resto && o.onLinha) o.onLinha(resto);
      resolve({ code, stdout, stderr, abortado });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(o.input ?? '');
  });
}
