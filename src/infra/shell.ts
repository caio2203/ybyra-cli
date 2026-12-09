import { encontrarExecutavel, rodar, type SaidaProcesso } from './platform/processo.js';
import type { TipoShell } from '../app/politica.js';

/** Camada de shell: bash/sh no Linux, PowerShell no Windows. */
export interface Shell {
  tipo: TipoShell;
  executar(comando: string, o: { cwd: string; signal?: AbortSignal; timeoutMs?: number }): Promise<SaidaProcesso>;
}

export function shellDoSistema(): Shell {
  if (process.platform === 'win32') {
    const exe = encontrarExecutavel('pwsh') ?? encontrarExecutavel('powershell') ?? 'powershell.exe';
    return {
      tipo: 'powershell',
      executar: (cmd, o) =>
        rodar(exe, ['-NoProfile', '-NonInteractive', '-Command', '-'], { cwd: o.cwd, input: cmd, signal: o.signal, timeoutMs: o.timeoutMs }),
    };
  }
  const exe = encontrarExecutavel('bash') ?? '/bin/sh';
  return {
    tipo: 'bash',
    executar: (cmd, o) => rodar(exe, ['-c', cmd], { cwd: o.cwd, signal: o.signal, timeoutMs: o.timeoutMs }),
  };
}
