import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encontrarExecutavel, rodar } from './processo.js';

/** YBYRA_SERVICO permite outra instância (outro YBYRA_HOME) com seu próprio início automático. */
export const nomeServico = (env: NodeJS.ProcessEnv = process.env) => env['YBYRA_SERVICO'] || 'ybyra';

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
  return path.join(base, 'systemd', 'user', `${nomeServico(env)}.service`);
}

/** Linha de comando para o Windows, com aspas onde precisa. */
export function comandoTarefaWindows(a: Alvo): string {
  const q = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  return [a.exe, ...a.args].map(q).join(' ');
}

/** Chave Run do usuário: inicia no login sem exigir administrador (schtasks /SC ONLOGON exige). */
export const CHAVE_RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

export interface ResultadoAutostart {
  mecanismo: 'systemd' | 'registro';
  detalhe: string;
}

/**
 * Instala e liga o início automático no login do usuário.
 * No Windows, `a` deve iniciar o daemon em segundo plano e sair (`daemon start`): a chave Run abre uma janela de console.
 */
export async function instalarAutostart(a: Alvo): Promise<ResultadoAutostart> {
  const nome = nomeServico();
  if (process.platform === 'win32') {
    const r = await rodar('reg', ['add', CHAVE_RUN, '/v', nome, '/t', 'REG_SZ', '/d', comandoTarefaWindows(a), '/f'], { timeoutMs: 20_000 });
    if (r.code !== 0) throw new Error(`reg add falhou: ${r.stderr || r.stdout}`);
    return { mecanismo: 'registro', detalhe: `${CHAVE_RUN}\\${nome}` };
  }
  const sc = encontrarExecutavel('systemctl');
  if (!sc) throw new Error('systemctl não encontrado: inicie com "yy daemon start" no login do seu shell.');
  const arq = arquivoUnidade();
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq, unidadeSystemd(a));
  for (const args of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', `${nome}.service`]]) {
    const r = await rodar(sc, args, { timeoutMs: 20_000 });
    if (r.code !== 0) throw new Error(`systemctl ${args.join(' ')} falhou: ${r.stderr.trim()} (no WSL, habilite systemd em /etc/wsl.conf)`);
  }
  return { mecanismo: 'systemd', detalhe: arq };
}

export async function removerAutostart(): Promise<ResultadoAutostart> {
  const nome = nomeServico();
  if (process.platform === 'win32') {
    await rodar('reg', ['delete', CHAVE_RUN, '/v', nome, '/f'], { timeoutMs: 20_000 });
    return { mecanismo: 'registro', detalhe: `${CHAVE_RUN}\\${nome} removido` };
  }
  const sc = encontrarExecutavel('systemctl');
  if (sc) await rodar(sc, ['--user', 'disable', '--now', `${nome}.service`], { timeoutMs: 20_000 });
  const arq = arquivoUnidade();
  fs.rmSync(arq, { force: true });
  if (sc) await rodar(sc, ['--user', 'daemon-reload'], { timeoutMs: 20_000 });
  return { mecanismo: 'systemd', detalhe: `${arq} removido` };
}

/** Comando registrado no Windows (null se não houver). */
export async function comandoRegistradoWindows(): Promise<string | null> {
  const r = await rodar('reg', ['query', CHAVE_RUN, '/v', nomeServico()], { timeoutMs: 20_000 });
  return r.code === 0 ? (/REG_SZ\s+(.+)$/m.exec(r.stdout)?.[1]?.trim() ?? null) : null;
}

export async function statusAutostart(): Promise<string> {
  if (process.platform === 'win32') {
    const cmd = await comandoRegistradoWindows();
    return cmd ? `ativo no login (${cmd})` : 'desligado';
  }
  if (!fs.existsSync(arquivoUnidade())) return 'desligado';
  const sc = encontrarExecutavel('systemctl');
  const r = sc ? await rodar(sc, ['--user', 'is-enabled', `${nomeServico()}.service`], { timeoutMs: 20_000 }) : null;
  return `unidade instalada (${r?.stdout.trim() || 'estado desconhecido'})`;
}
