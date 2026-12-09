import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** Identidade só para os repositórios temporários dos testes (via env, sem tocar em config). */
export const IDENTIDADE = { nome: 'Dev Teste', email: 'dev@exemplo.test' };
for (const p of ['AUTHOR', 'COMMITTER']) {
  process.env[`GIT_${p}_NAME`] = IDENTIDADE.nome;
  process.env[`GIT_${p}_EMAIL`] = IDENTIDADE.email;
}
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

export function tmpDir(prefixo = 'ybyra-'): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefixo)));
}

export function g(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).replace(/\r\n/g, '\n').trim();
}

/** Cria repositório com commit inicial na branch main. */
export function criarRepo(arquivos: Record<string, string> = { 'README.md': '# teste\n' }): string {
  const dir = tmpDir('ybyra-repo-');
  g(dir, 'init', '-q', '-b', 'main');
  g(dir, 'config', 'core.autocrlf', 'false');
  escrever(dir, arquivos);
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'chore: commit inicial');
  return dir;
}

export function escrever(dir: string, arquivos: Record<string, string>): void {
  for (const [nome, conteudo] of Object.entries(arquivos)) {
    const p = path.join(dir, nome);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, conteudo);
  }
}
