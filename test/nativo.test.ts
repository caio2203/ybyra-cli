import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { NativoExecutor } from '../src/adapters/executors/nativo.js';
import type { Shell } from '../src/infra/shell.js';
import type { ExecucaoAgente } from '../src/ports/executor.js';
import { tmpDir } from './helpers/git.js';

/** Servidor OpenAI-compatível falso que segue um roteiro de chamadas de ferramenta. */
function servidorFalso(roteiro: Array<{ nome: string; args: Record<string, unknown> }>) {
  const recebidos: Array<{ messages: Array<{ role: string; content: string | null }> }> = [];
  const srv = http.createServer((req, res) => {
    let corpo = '';
    req.on('data', (c: Buffer) => (corpo += c.toString()));
    req.on('end', () => {
      recebidos.push(JSON.parse(corpo));
      const passo = roteiro.shift();
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: passo ? [{ id: `c${recebidos.length}`, type: 'function', function: { name: passo.nome, arguments: JSON.stringify(passo.args) } }] : [] } }],
        usage: { prompt_tokens: 50, completion_tokens: 5 },
      }));
    });
  });
  return { srv, recebidos };
}

const { srv, recebidos } = servidorFalso([
  { nome: 'escrever_arquivo', args: { caminho: 'a.txt', conteudo: 'olá' } },
  { nome: 'ler_arquivo', args: { caminho: '../fora.txt' } },
  { nome: 'executar', args: { comando: 'rm -rf build' } },
  { nome: 'executar', args: { comando: 'echo oi' } },
  { nome: 'concluir', args: { concluida: true, resumo: 'pronto', mensagem_commit: 'feat: a' } },
]);
afterAll(() => srv.close());

describe('executor nativo (OpenAI-compatível)', () => {
  it('usa ferramentas próprias com a política aplicada', async () => {
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const porta = (srv.address() as AddressInfo).port;
    const comandos: string[] = [];
    const shell: Shell = { tipo: 'bash', executar: async (cmd) => (comandos.push(cmd), { code: 0, stdout: 'oi\n', stderr: '', abortado: false }) };
    const ex = new NativoExecutor({ base_url: `http://127.0.0.1:${porta}/v1`, modelo: 'local', api_key_env: '' }, shell);
    const wt = tmpDir();
    const confirmacoes: string[] = [];
    const r = await ex.executar({
      taskId: 1, brief: 'b', prompt: 'faça', modelo: 'claude-sonnet-5-5', worktreeDir: wt,
      stack: { stacks: ['go'], linguagens: ['Go'], comandos: { build: '', test: '', lint: '' }, ignorar: [], permitidos: [], origem: 'deteccao' },
      maxTurnos: 10, confirmar: async (p) => (confirmacoes.push(p.comando), false), onEvento: () => {}, signal: new AbortController().signal,
    } satisfies ExecucaoAgente);

    expect(r.resumo?.resumo).toBe('pronto');
    expect(fs.readFileSync(path.join(wt, 'a.txt'), 'utf8')).toBe('olá');
    expect(confirmacoes).toEqual(['rm -rf build']);
    expect(comandos).toEqual(['echo oi']);
    const tools = recebidos.flatMap((b) => b.messages.filter((m) => m.role === 'tool').map((m) => m.content));
    expect(tools.some((c) => c?.includes('fora do worktree'))).toBe(true);
    expect(r.usos[0]!.modelo).toBe('local');
    expect(r.usos).toHaveLength(5);
  });
});
