import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AppPaths } from '../infra/platform/paths.js';
import { ClienteRpc } from '../infra/rpc.js';
import { lerEstado, processoVivo, VERSAO_PROTOCOLO } from './estado.js';

export async function conectarDaemon(paths: AppPaths): Promise<ClienteRpc | null> {
  const e = lerEstado(paths);
  if (!e || !processoVivo(e.pid)) return null;
  try {
    const c = await ClienteRpc.conectar(e.endereco, e.token);
    const ping = await c.chamar<{ versao: number }>('ping');
    if (ping.versao !== VERSAO_PROTOCOLO) {
      c.fechar();
      throw new Error(`daemon com protocolo ${ping.versao}, cliente espera ${VERSAO_PROTOCOLO}: rode "ybyra daemon stop"`);
    }
    return c;
  } catch (err) {
    if ((err as Error).message.includes('protocolo')) throw err;
    return null;
  }
}

/** Linha de comando para reexecutar este binário (node + loader + entrada). */
export function argvProprio(...args: string[]): { exe: string; args: string[] } {
  const loader = process.execArgv.filter((a, i, arr) => a === '--import' || arr[i - 1] === '--import');
  return { exe: process.execPath, args: [...loader, process.argv[1] ?? '', ...args] };
}

/** Conecta no daemon, iniciando-o em segundo plano se necessário. */
export async function garantirDaemon(paths: AppPaths, timeoutMs = 15_000): Promise<ClienteRpc> {
  const ja = await conectarDaemon(paths);
  if (ja) return ja;
  fs.mkdirSync(paths.logs, { recursive: true });
  const saida = fs.openSync(path.join(paths.logs, 'daemon.out'), 'a');
  const { exe, args } = argvProprio('daemon');
  const filho = spawn(exe, args, { detached: true, stdio: ['ignore', saida, saida], windowsHide: true, env: process.env });
  filho.unref();
  fs.closeSync(saida);
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    await new Promise((r) => setTimeout(r, 150));
    const c = await conectarDaemon(paths);
    if (c) return c;
  }
  throw new Error(`O daemon não respondeu em ${timeoutMs / 1000}s; veja ${path.join(paths.logs, 'daemon.out')}`);
}
