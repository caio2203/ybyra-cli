import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encontrarExecutavel, rodar } from './processo.js';

export const NOME_SERVICO = 'ybyra';

export interface Alvo {
  /** Executável (node) e argumentos que iniciam o daemon em primeiro plano. */
  exe: string;
  args: string[];
  /** Variáveis repassadas ao serviço (ex.: YBYRA_HOME). */
  env?: Record<string, string>;
}

/** Aspas para systemd: o valor fica entre aspas duplas, escapando \ e ". */
const qSystemd = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function unidadeSystemd(a: Alvo): string {
  const env = Object.entries(a.env ?? {}).map(([k, v]) => `Environment=${qSystemd(`${k}=${v}`)}`);
  return [
    '[Unit]',
    'Description=ybyra: roteador local de tarefas (daemon)',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${[a.exe, ...a.args].map(qSystemd).join(' ')}`,
    ...env,
    'Restart=on-failure',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

export function arquivoUnidade(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const base = env['XDG_CONFIG_HOME'] || path.join(home, '.config');
  return path.join(base, 'systemd', 'user', `${NOME_SERVICO}.service`);
}

/** Linha de comando de uma tarefa agendada do Windows (cmd.exe /c não é necessário: chama o node direto). */
export function comandoTarefaWindows(a: Alvo): string {
  const q = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  return [a.exe, ...a.args].map(q).join(' ');
}

export interface ResultadoAutostart {
  mecanismo: 'systemd' | 'schtasks';
  detalhe: string;
}

/** Instala e liga o início automático no login do usuário. */
export async function instalarAutostart(a: Alvo): Promise<ResultadoAutostart> {
  if (process.platform === 'win32') {
    const r = await rodar('schtasks', ['/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', NOME_SERVICO, '/TR', comandoTarefaWindows(a)], { timeoutMs: 20_000 });
    if (r.code !== 0) throw new Error(`schtasks falhou: ${r.stderr || r.stdout}`);
    return { mecanismo: 'schtasks', detalhe: `tarefa agendada "${NOME_SERVICO}" (no logon)` };
  }
  const sc = encontrarExecutavel('systemctl');
  if (!sc) throw new Error('systemctl não encontrado: inicie com "yy daemon start" no login do seu shell.');
  const arq = arquivoUnidade();
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq, unidadeSystemd(a));
  for (const args of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', `${NOME_SERVICO}.service`]]) {
    const r = await rodar(sc, args, { timeoutMs: 20_000 });
    if (r.code !== 0) throw new Error(`systemctl ${args.join(' ')} falhou: ${r.stderr.trim()} (no WSL, habilite systemd em /etc/wsl.conf)`);
  }
  return { mecanismo: 'systemd', detalhe: arq };
}

export async function removerAutostart(): Promise<ResultadoAutostart> {
  if (process.platform === 'win32') {
    await rodar('schtasks', ['/Delete', '/F', '/TN', NOME_SERVICO], { timeoutMs: 20_000 });
    return { mecanismo: 'schtasks', detalhe: 'tarefa agendada removida' };
  }
  const sc = encontrarExecutavel('systemctl');
  if (sc) await rodar(sc, ['--user', 'disable', '--now', `${NOME_SERVICO}.service`], { timeoutMs: 20_000 });
  const arq = arquivoUnidade();
  fs.rmSync(arq, { force: true });
  if (sc) await rodar(sc, ['--user', 'daemon-reload'], { timeoutMs: 20_000 });
  return { mecanismo: 'systemd', detalhe: `${arq} removido` };
}

export async function statusAutostart(): Promise<string> {
  if (process.platform === 'win32') {
    const r = await rodar('schtasks', ['/Query', '/TN', NOME_SERVICO], { timeoutMs: 20_000 });
    return r.code === 0 ? 'ativo (tarefa agendada no logon)' : 'desligado';
  }
  if (!fs.existsSync(arquivoUnidade())) return 'desligado';
  const sc = encontrarExecutavel('systemctl');
  const r = sc ? await rodar(sc, ['--user', 'is-enabled', `${NOME_SERVICO}.service`], { timeoutMs: 20_000 }) : null;
  return `unidade instalada (${r?.stdout.trim() || 'estado desconhecido'})`;
}
