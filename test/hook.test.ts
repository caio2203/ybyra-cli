import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hookPreTool } from '../src/cli/hook.js';
import { servir, enderecoIpc } from '../src/infra/ipc.js';
import { tmpDir } from './helpers/git.js';

const wt = path.join(tmpDir(), 'wt');
const ctx = JSON.stringify({ worktree: wt, stackDetectada: true, permitidos: [], shell: 'bash' });
const decisao = (s: string) => (JSON.parse(s) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision;
let fechar: (() => Promise<void>) | undefined;
afterEach(async () => fechar?.());

describe('hook PreToolUse', () => {
  it('permite leitura no worktree e nega fora', async () => {
    const env = { YBYRA_CTX: ctx };
    expect(decisao(await hookPreTool(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: path.join(wt, 'a') } }), env))).toBe('allow');
    expect(decisao(await hookPreTool(JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: '/etc/hosts' } }), env))).toBe('deny');
    expect(decisao(await hookPreTool(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' } }), env))).toBe('deny');
  });

  it('sem contexto ou com JSON inválido, nega', async () => {
    expect(decisao(await hookPreTool('{}', {}))).toBe('deny');
    expect(decisao(await hookPreTool('xx', { YBYRA_CTX: ctx }))).toBe('deny');
  });

  it.each([true, false])('comando perigoso pergunta via IPC (resposta %s)', async (resposta) => {
    const pedidos: unknown[] = [];
    const end = enderecoIpc(`ybyra-teste-${process.pid}-${String(resposta)}`, tmpDir());
    ({ fechar } = await servir(end, async (m) => {
      pedidos.push(m);
      return { permitir: resposta };
    }));
    const out = await hookPreTool(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }), { YBYRA_CTX: ctx, YBYRA_IPC: end });
    expect(decisao(out)).toBe(resposta ? 'allow' : 'deny');
    expect(pedidos[0]).toMatchObject({ tipo: 'confirmar', comando: 'rm -rf build' });
  });
});
