import { describe, expect, it } from 'vitest';
import { verificar, descreverVerificacao } from '../src/app/integracao/verificacao.js';
import type { StackDetectada } from '../src/app/stack.js';
import type { Shell } from '../src/infra/shell.js';

const stack = (preparar: string): StackDetectada => ({
  stacks: ['node'], linguagens: [], ignorar: [], permitidos: [], origem: 'deteccao',
  comandos: { preparar, build: 'b', test: 't', lint: '' },
});

/** Shell falso: registra os comandos; falha os listados em `falham`. */
function shell(falham: string[] = []) {
  const rodados: string[] = [];
  const s: Shell = {
    tipo: 'bash',
    executar: async (cmd) => {
      rodados.push(cmd);
      const erro = falham.includes(cmd);
      return { code: erro ? 1 : 0, stdout: '', stderr: erro ? `${cmd}: command not found` : '', abortado: false } as never;
    },
  };
  return { s, rodados };
}

describe('verificação', () => {
  it('prepara as dependências antes do build e dos testes', async () => {
    const { s, rodados } = shell();
    const v = await verificar('.', stack('npm ci'), s, { timeoutMs: 1000 });
    expect(v.ok).toBe(true);
    expect(rodados).toEqual(['npm ci', 'b', 't']);
  });

  it('se a preparação falha, para ali e o relatório mostra a saída', async () => {
    const { s, rodados } = shell(['npm ci']);
    const v = await verificar('.', stack('npm ci'), s, { timeoutMs: 1000 });
    expect(v.ok).toBe(false);
    expect(rodados).toEqual(['npm ci']);
    expect(descreverVerificacao(v)).toContain('npm ci: command not found');
  });
});
