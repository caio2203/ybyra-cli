import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';

/**
 * Lê um segredo da variável de ambiente ou de <config>/secrets.toml.
 * No Linux/macOS o arquivo precisa ter permissão 0600 (sem acesso de grupo/outros).
 */
export function lerSegredo(nome: string, dirConfig: string): string {
  const env = process.env[nome];
  if (env) return env;
  const arquivo = path.join(dirConfig, 'secrets.toml');
  if (fs.existsSync(arquivo)) {
    if (process.platform !== 'win32') {
      const modo = fs.statSync(arquivo).mode & 0o077;
      if (modo !== 0) throw new Error(`${arquivo} tem permissão aberta demais; rode: chmod 600 "${arquivo}"`);
    }
    const v = (parse(fs.readFileSync(arquivo, 'utf8')) as Record<string, unknown>)[nome];
    if (typeof v === 'string' && v) return v;
  }
  throw new Error(`Segredo ${nome} não encontrado (defina a variável de ambiente ou ${arquivo})`);
}
