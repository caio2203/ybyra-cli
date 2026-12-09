import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { criarRepo, escrever, tmpDir, g } from './helpers/git.js';
import { ctxTeste, ExecutorMock } from './helpers/mocks.js';
import { ate } from './helpers/adiavel.js';
import { iniciarDaemon, type Daemon } from '../src/daemon/daemon.js';
import { conectarDaemon } from '../src/daemon/cliente.js';
import { criarServidorMcp } from '../src/mcp/servidor.js';
import { contextoSessao } from '../src/mcp/sessao.js';

let d: Daemon | undefined;
afterEach(async () => {
  await d?.parar();
  d = undefined;
});

async function preparar(exec: ExecutorMock, comElicitacao: boolean, resposta = true) {
  const repo = criarRepo();
  d = await iniciarDaemon(ctxTeste({ executor: exec }));
  const paths = d.ctx.paths;
  const server = criarServidorMcp({ paths, dirProjeto: repo, conectar: async () => (await conectarDaemon(paths))! });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'teste', version: '1' }, { capabilities: comElicitacao ? { elicitation: { form: {} } } : {} });
  const perguntas: string[] = [];
  if (comElicitacao) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      perguntas.push(req.params.message);
      const campo = Object.keys((req.params as { requestedSchema: { properties: Record<string, unknown> } }).requestedSchema.properties)[0]!;
      return { action: 'accept', content: { [campo]: resposta } };
    });
  }
  await Promise.all([server.connect(st), client.connect(ct)]);
  const chamar = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { texto: (r.content as Array<{ text: string }>).map((c) => c.text).join('\n'), erro: !!r.isError };
  };
  return { repo, client, chamar, perguntas };
}

describe('servidor MCP', () => {
  it('expõe as ferramentas do ybyra', async () => {
    const { client } = await preparar(new ExecutorMock(() => ({})), false);
    const nomes = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(nomes).toEqual([
      'aprovar_integracao', 'cancelar', 'complementar', 'confirmar', 'criar_tarefa', 'descartar_integracao', 'diff', 'integrar', 'logs', 'memoria', 'status', 'status_integracao',
    ]);
  });

  it('cria tarefa sem roteador, acompanha status, complementa e mostra diff', async () => {
    const exec = new ExecutorMock((e) => {
      escrever(e.worktreeDir, { [`f${exec.execucoes.length}.txt`]: 'x\n' });
      return {};
    });
    const { chamar } = await preparar(exec, false);
    const r = await chamar('criar_tarefa', { titulo: 'Cria health check', brief: 'GET /health retorna 200', complexidade: 'baixa', pedido_original: 'cria health' });
    expect(r.texto).toMatch(/Tarefa #1 criada/);
    expect(r.texto).toContain('rt/1-cria-health-check');
    await ate(() => d!.ctx.repos.tarefas.obter(1)?.status === 'aguardando_merge');
    expect((await chamar('status')).texto).toContain('#1 [aguardando_merge] Cria health check');
    expect((await chamar('status', { taskId: 1 })).texto).toContain('Resumo do agente');

    expect((await chamar('complementar', { taskId: 1, texto: 'verificar o banco também' })).texto).toContain('#1');
    await ate(() => exec.execucoes.length === 2);
    await d!.agendador.ocioso();
    expect(exec.execucoes[1]!.prompt).toContain('verificar o banco também');
    expect(d!.ctx.repos.tarefas.listar()).toHaveLength(1);

    const diff = (await chamar('diff', { taskId: 1 })).texto;
    expect(diff).toContain('f1.txt');
    expect(diff).toContain('f2.txt');
    expect((await chamar('logs', { taskId: 1 })).texto).toContain('status');
  });

  it('confirmar pergunta ao desenvolvedor via elicitação', async () => {
    let decisao: boolean | undefined;
    const exec = new ExecutorMock(async (e) => {
      decisao = await e.confirmar({ comando: 'rm -rf dist', motivo: 'remoção recursiva', taskId: e.taskId });
      return {};
    });
    const { chamar, perguntas } = await preparar(exec, true, true);
    await chamar('criar_tarefa', { titulo: 'Limpa', brief: 'limpar dist', complexidade: 'baixa' });
    await ate(() => d!.confirmacoes.listar().length === 1);
    expect((await chamar('status')).texto).toContain('confirmação');
    const r = await chamar('confirmar');
    expect(r.texto).toContain('permitido pelo desenvolvedor');
    expect(perguntas[0]).toContain('rm -rf dist');
    await d!.agendador.ocioso();
    expect(decisao).toBe(true);
  });

  it('sem elicitação, confirmar não decide e orienta usar o terminal', async () => {
    const exec = new ExecutorMock(async (e) => {
      await e.confirmar({ comando: 'sudo x', motivo: 'elevação', taskId: e.taskId });
      return {};
    });
    const { chamar } = await preparar(exec, false);
    await chamar('criar_tarefa', { titulo: 'Eleva', brief: 'x', complexidade: 'baixa' });
    await ate(() => d!.confirmacoes.listar().length === 1);
    const r = await chamar('confirmar');
    expect(r.texto).toContain('yy confirmar');
    expect(d!.confirmacoes.listar()).toHaveLength(1);
    d!.ctx.repos.tarefas.obter(1);
    await chamar('cancelar', { taskId: 1 });
    await d!.agendador.ocioso();
  });

  it.each([true, false])('integra pela sessão e só avança a main se o desenvolvedor aprovar (%s)', async (aprova) => {
    const exec = new ExecutorMock((e) => {
      if (!e.chave?.startsWith('integracao-')) escrever(e.worktreeDir, { 'novo.txt': 'novo\n' });
      return {};
    });
    const { chamar, perguntas, repo } = await preparar(exec, true, aprova);
    await chamar('criar_tarefa', { titulo: 'Novo arquivo', brief: 'criar novo.txt', complexidade: 'baixa' });
    await ate(() => d!.ctx.repos.tarefas.obter(1)?.status === 'aguardando_merge');
    const antes = g(repo, 'rev-parse', 'main');
    expect((await chamar('integrar')).texto).toMatch(/Integração #1 iniciada/);
    await d!.integracoesOciosas();
    expect((await chamar('status_integracao')).texto).toContain('aguardando_aprovacao');
    const r = await chamar('aprovar_integracao');
    expect(perguntas.at(-1)).toContain('Integrar rt/integracao-');
    if (aprova) {
      expect(r.texto).toContain('Aprovada pelo desenvolvedor');
      expect(g(repo, 'rev-parse', 'main')).not.toBe(antes);
      expect(d!.ctx.repos.tarefas.obter(1)!.status).toBe('concluida');
    } else {
      expect(r.texto).toContain('Não aprovada');
      expect(g(repo, 'rev-parse', 'main')).toBe(antes);
    }
  });

  it('erros viram resposta de erro da ferramenta', async () => {
    const { chamar } = await preparar(new ExecutorMock(() => ({})), false);
    const r = await chamar('complementar', { taskId: 99, texto: 'x' });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain('não existe');
  });
});

describe('contexto de sessão (SessionStart)', () => {
  it('instrui a delegar e lista as tarefas abertas do repositório', async () => {
    const repo = criarRepo();
    const ctx = ctxTeste();
    const t = ctx.repos.tarefas.criar({ titulo: 'Health', complexidade: 'baixa', modelo: 'm', executor: 'mock', repo_dir: repo });
    ctx.repos.tarefas.criar({ titulo: 'Outro repo', complexidade: 'baixa', modelo: 'm', executor: 'mock', repo_dir: '/outro' });
    const texto = await contextoSessao(ctx, repo);
    expect(texto).toContain('ybyra está ativo');
    expect(texto).toContain(`#${t.id}`);
    expect(texto).not.toContain('Outro repo');
    expect(await contextoSessao(ctx, tmpDir())).toBe('');
    const desligado = ctxTeste({ config: { claude_code: { delegar_por_padrao: false } } });
    expect(await contextoSessao(desligado, repo)).toBe('');
  });
});

describe('lançador do plugin', () => {
  const lancador = path.join(import.meta.dirname, '..', 'plugin', 'ybyra.mjs');
  const pluginVazio = () => tmpDir('ybyra-plugin-');
  const env = (extra: Record<string, string>) => ({ ...process.env, PATH: path.dirname(process.execPath), CLAUDE_PLUGIN_ROOT: pluginVazio(), YBYRA_BIN: '', ...extra });

  it('repassa argumentos para a instalação encontrada', () => {
    const falso = path.join(tmpDir(), 'falso.mjs');
    fs.writeFileSync(falso, 'console.log("args:" + process.argv.slice(2).join(","))');
    const out = execFileSync(process.execPath, [lancador, 'hook', 'session-start'], { env: env({ YBYRA_BIN: falso }), encoding: 'utf8', input: '{}' });
    expect(out.trim()).toBe('args:hook,session-start');
  });

  it('sem instalação, SessionStart avisa como instalar', () => {
    const out = execFileSync(process.execPath, [lancador, 'hook', 'session-start'], { env: env({}), encoding: 'utf8', input: '{}' });
    const j = JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } };
    expect(j.hookSpecificOutput.additionalContext).toContain('git clone https://github.com/caio2203/ybyra-cli');
  });
});
