import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { ConfigSchema, type Config } from './schema.js';
import type { AppPaths } from '../platform/paths.js';

/** Raiz do pacote (funciona a partir de src/ e de dist/). */
export function packageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(dir, 'package.json'))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('package.json do ybyra não encontrado');
    dir = up;
  }
  return dir;
}

export function defaultFile(name: string): string {
  return path.join(packageRoot(), 'config', 'defaults', name);
}

/** Lê config.toml do usuário (criando a partir do padrão se não existir). */
export function loadConfig(paths: AppPaths): Config {
  const file = path.join(paths.config, 'config.toml');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(paths.config, { recursive: true });
    fs.copyFileSync(defaultFile('config.toml'), file);
  }
  return parseConfig(fs.readFileSync(file, 'utf8'), file);
}

/** Liga/desliga notificações no config.toml do usuário, preservando comentários e o resto do arquivo. */
export function definirNotificacoes(paths: AppPaths, ativas: boolean): string {
  loadConfig(paths);
  const file = path.join(paths.config, 'config.toml');
  const texto = fs.readFileSync(file, 'utf8');
  const secao = /^\[notificacoes\][^\[]*/m;
  const novo = secao.test(texto)
    ? texto.replace(secao, (s) => (/^ativas\s*=/m.test(s) ? s.replace(/^ativas\s*=.*$/m, `ativas = ${ativas}`) : s.replace(/\n?$/, `\nativas = ${ativas}\n`)))
    : `${texto.replace(/\n*$/, '\n')}\n[notificacoes]\nativas = ${ativas}\n`;
  parseConfig(novo, file);
  fs.writeFileSync(file, novo);
  return file;
}

export function parseConfig(text: string, origem = 'config.toml'): Config {
  const raw = parse(text);
  const r = ConfigSchema.safeParse(raw);
  if (!r.success) {
    throw new Error(`Configuração inválida em ${origem}:\n${r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`);
  }
  return r.data;
}
