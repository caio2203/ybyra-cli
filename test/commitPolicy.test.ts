import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { verificarTexto, exigirMensagemValida } from '../src/infra/git/commitPolicy.js';
import { mensagemCommitSegura } from '../src/app/tarefas.js';
import { encontrarExecutavel } from '../src/infra/platform/processo.js';
import { tmpDir } from './helpers/git.js';

const proibidas = [
  'feat: x\n\nCo-Authored-By: Alguém <a@b.c>',
  'feat: x\n\nGenerated with ferramenta',
  'feat: integra Claude',
  'fix: ajuste anthropic',
  'feat: usa AI para classificar',
  'docs: ver https://claude.ai/x',
  'feat: robô \u{1F916}',
  'feat: x\n\nAssisted-by: bot',
];
const permitidas = ['feat(api): adiciona endpoint de health check', 'fix: corrige main e saiu do loop', 'chore: atualiza aiohttp', 'feat: tratamento de email'];

describe('política de commits', () => {
  it.each(proibidas)('rejeita %j', (m) => {
    expect(verificarTexto(m).length).toBeGreaterThan(0);
    expect(() => exigirMensagemValida(m)).toThrow();
  });
  it.each(permitidas)('aceita %j', (m) => expect(verificarTexto(m)).toEqual([]));

  it('mensagemCommitSegura remove trailers e cai para mensagem neutra', () => {
    expect(mensagemCommitSegura('feat: a\n\nCo-Authored-By: x', 'Algo')).toBe('feat: a');
    expect(mensagemCommitSegura('feat: integra claude', 'Cria health check')).toBe('feat: cria health check');
    expect(mensagemCommitSegura('sem padrão', 'Valida banco')).toBe('feat: valida banco');
  });

  const sh = encontrarExecutavel('sh') ?? encontrarExecutavel('bash');
  it.skipIf(!sh)('hook .githooks/commit-msg concorda com a política', () => {
    const hook = path.join(import.meta.dirname, '..', '.githooks', 'commit-msg');
    const dir = tmpDir();
    for (const [msg, esperado] of [...proibidas.map((m) => [m, false] as const), ...permitidas.map((m) => [m, true] as const)]) {
      const f = path.join(dir, 'msg');
      fs.writeFileSync(f, msg + '\n');
      let ok = true;
      try {
        execFileSync(sh!, [hook, f], { stdio: 'pipe' });
      } catch {
        ok = false;
      }
      expect(ok, msg).toBe(esperado);
    }
  });
});

describe('slug de branch', async () => {
  const { slugify, nomeBranchTarefa } = await import('../src/infra/git/repo.js');
  it('normaliza acentos e não parte palavras', () => {
    expect(slugify('Validação do Banco')).toBe('validacao-do-banco');
    expect(slugify('Adicionar função triplo em math.js com teste')).toBe('adicionar-funcao-triplo-em-math-js-com');
    expect(slugify('!!!')).toBe('tarefa');
    expect(nomeBranchTarefa('rt', 7, 'Health check')).toBe('rt/7-health-check');
  });
  it('remove termos proibidos do nome da branch', () => {
    expect(nomeBranchTarefa('rt', 1, 'Integra Claude no AI router')).toBe('rt/1-integra-no-router');
  });
});
