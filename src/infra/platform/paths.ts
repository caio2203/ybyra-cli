import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP = 'ybyra';

export interface AppPaths {
  data: string;
  config: string;
  state: string;
  logs: string;
  worktrees: string;
  db: string;
}

/** Diretórios por sistema: XDG no Linux/macOS, LOCALAPPDATA/APPDATA no Windows. */
export function appPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): AppPaths {
  const override = env['YBYRA_HOME'];
  if (override) {
    const base = path.resolve(override);
    return build(path.join(base, 'data'), path.join(base, 'config'), path.join(base, 'state'));
  }
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'] ?? path.join(home, 'AppData', 'Local');
    const roaming = env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming');
    const data = path.join(local, APP);
    return build(data, path.join(roaming, APP), data);
  }
  const data = env['XDG_DATA_HOME'] ?? path.join(home, '.local', 'share');
  const config = env['XDG_CONFIG_HOME'] ?? path.join(home, '.config');
  const state = env['XDG_STATE_HOME'] ?? path.join(home, '.local', 'state');
  return build(path.join(data, APP), path.join(config, APP), path.join(state, APP));
}

function build(data: string, config: string, state: string): AppPaths {
  return {
    data,
    config,
    state,
    logs: path.join(state, 'logs'),
    worktrees: path.join(data, 'wt'),
    db: path.join(data, 'ybyra.db'),
  };
}

/** Compara caminhos respeitando a insensibilidade a maiúsculas do Windows. */
/**
 * Caminho canônico: absoluto, sem links simbólicos e, no Windows, com nomes longos (RUNNER~1 → runneradmin)
 * e a caixa real do disco. Se o caminho não existe, só resolve.
 */
export function canonico(p: string): string {
  try {
    return fs.realpathSync.native(path.resolve(p));
  } catch {
    return path.resolve(p);
  }
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const na = canonico(a);
  const nb = canonico(b);
  return platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** true se `child` está dentro de `parent` (ou é ele). */
export function isInside(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  let p = path.resolve(parent);
  let c = path.resolve(child);
  if (platform === 'win32') {
    p = p.toLowerCase();
    c = c.toLowerCase();
  }
  const rel = path.relative(p, c);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export const toLf = (s: string): string => s.replace(/\r\n/g, '\n');
