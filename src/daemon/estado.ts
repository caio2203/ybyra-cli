import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppPaths } from '../infra/platform/paths.js';
import type { EnderecoRpc } from '../infra/rpc.js';

/** daemon.json (permissão 600): como os clientes encontram e se autenticam no daemon. */
export interface EstadoDaemon {
  versao: number;
  pid: number;
  token: string;
  endereco: EnderecoRpc;
  iniciadoEm: string;
}

export const VERSAO_PROTOCOLO = 1;

export function arquivoEstado(paths: AppPaths): string {
  return path.join(paths.state, 'daemon.json');
}

export function enderecoPreferido(paths: AppPaths): string {
  if (process.platform === 'win32') {
    // Pipes são globais na máquina: o hash do diretório de estado separa usuários e instalações.
    const h = crypto.createHash('sha1').update(paths.state.toLowerCase()).digest('hex').slice(0, 10);
    return `\\\\.\\pipe\\ybyra-${h}`;
  }
  return path.join(paths.state, 'ybyra.sock');
}

export function lerEstado(paths: AppPaths): EstadoDaemon | null {
  try {
    return JSON.parse(fs.readFileSync(arquivoEstado(paths), 'utf8')) as EstadoDaemon;
  } catch {
    return null;
  }
}

export function gravarEstado(paths: AppPaths, e: EstadoDaemon): void {
  fs.mkdirSync(paths.state, { recursive: true });
  const f = arquivoEstado(paths);
  fs.writeFileSync(f, JSON.stringify(e, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') fs.chmodSync(f, 0o600);
}

export function apagarEstado(paths: AppPaths, pid: number): void {
  const e = lerEstado(paths);
  if (e?.pid === pid) fs.rmSync(arquivoEstado(paths), { force: true });
}

export function processoVivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
