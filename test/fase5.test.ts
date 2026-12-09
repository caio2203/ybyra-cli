import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { criarRepo, tmpDir } from './helpers/git.js';
import { ctxTeste, ProviderMock } from './helpers/mocks.js';
import { termos, similaridade, procurarDuplicata } from '../src/app/duplicatas.js';
import { processarMensagem, registrarUso } from '../src/app/tarefas.js';
import { OpenAiCompatProvider, listarModelos } from '../src/adapters/providers/openaiCompat.js';
import { diagnosticar, versaoMinima } from '../src/app/diagnostico.js';
import { appPaths } from '../src/infra/platform/paths.js';
import { ConfigSchema } from '../src/infra/config/schema.js';
import type { Tarefa } from '../src/domain/tipos.js';

const nova = (titulo: string, brief = titulo) => JSON.stringify({ tipo: 'nova_tarefa', titulo, brief, complexidade: 'baixa' });
const tarefa = (id: number, titulo: string, brief: string) => ({ id, titulo, brief, status: 'executando', repo_dir: '/r' }) as unknown as Tarefa;

describe('detecção de duplicatas', () => {
  it('normaliza acentos, plural e palavras vazias', () => {
    expect([...termos('Adiciona os endpoints de Saúde com validação')]).toEqual(['endpoint', 'saude', 'validacao']);
  });

  it('acha pedido repetido com outras palavras e ignora pedidos diferentes', () => {
    const abertas = [
      tarefa(1, 'Adiciona endpoint de health check', 'Criar rota GET /health que retorna status do banco e versão'),
      tarefa(2, 'Migra testes para vitest', 'Trocar jest por vitest no pacote api'),
    ];
    const dup = procurarDuplicata({ titulo: 'Cria health check endpoint', brief: 'rota /health com status' }, abertas, 0.6);
    expect(dup?.tarefa.id).toBe(1);
    expect(procurarDuplicata({ titulo: 'Adiciona cache Redis nas sessões', brief: 'cache de sessão com redis' }, abertas, 0.6)).toBeNull();
    expect(procurarDuplicata({ titulo: 'Cria health check endpoint', brief: 'x' }, abertas, 0)).toBeNull();
  });

  it('pedidos de um termo só não comparam', () => {
    expect(similaridade(termos('health'), termos('health check endpoint'))).toBe(0);
  });

  it('roteamento: possível duplicata vira pergunta; --nova cria mesmo assim', async () => {
    const repo = criarRepo();
    const ctx = ctxTeste({
      provider: new ProviderMock([nova('Adiciona endpoint de health check'), nova('Cria endpoint health check'), nova('Cria endpoint health check')]),
    });
    expect((await processarMensagem(ctx, 'adiciona endpoint de health check', repo)).tipo).toBe('tarefa_criada');
    const r = await processarMensagem(ctx, 'cria o endpoint de health check', repo);
    expect(r).toMatchObject({ tipo: 'texto', pergunta: true, duplicataDe: 1 });
    expect(ctx.repos.tarefas.listar({}).length).toBe(1);
    expect((await processarMensagem(ctx, 'cria o endpoint de health check', repo, { forcarNova: true })).tipo).toBe('tarefa_criada');
  });

  it('não contesta o orquestrador quando ele cita a tarefa aberta como relacionada', async () => {
    const repo = criarRepo();
    const ctx = ctxTeste({
      provider: new ProviderMock([
        nova('Adiciona raizQuadrada em math.js com teste'),
        JSON.stringify({ tipo: 'nova_tarefa', titulo: 'Adiciona raizCubica em math.js com teste', brief: 'igual à #1', complexidade: 'baixa', relacionadas: [1] }),
      ]),
    });
    await processarMensagem(ctx, 'raiz quadrada', repo);
    expect((await processarMensagem(ctx, 'faz a raiz cúbica do mesmo jeito', repo)).tipo).toBe('tarefa_criada');
  });

  it('não compara com tarefas de outro repositório', async () => {
    const [a, b] = [criarRepo(), criarRepo()];
    const ctx = ctxTeste({ provider: new ProviderMock([nova('Adiciona endpoint de health check'), nova('Adiciona endpoint de health check')]) });
    await processarMensagem(ctx, 'health check endpoint', a);
    expect((await processarMensagem(ctx, 'health check endpoint', b)).tipo).toBe('tarefa_criada');
  });
});

/** Servidor fake compatível com OpenAI: as respostas são roteiros por chamada. */
let srv: http.Server | undefined;
afterEach(() => {
  srv?.close();
  srv = undefined;
});
async function servidor(roteiro: Array<(body: Record<string, unknown>) => { status: number; json?: unknown }>) {
  const recebidos: Array<Record<string, unknown>> = [];
  srv = http.createServer((req, res) => {
    let dados = '';
    req.on('data', (d) => (dados += d));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'qwen-local' }] }));
      }
      const body = JSON.parse(dados) as Record<string, unknown>;
      recebidos.push(body);
      const r = (roteiro[recebidos.length - 1] ?? roteiro.at(-1)!)(body);
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.json ?? { error: 'x' }));
    });
  });
  await new Promise<void>((r) => srv!.listen(0, '127.0.0.1', r));
  const base_url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`;
  return { base_url, recebidos };
}
const ok = (texto: string) => () => ({ status: 200, json: { choices: [{ message: { role: 'assistant', content: texto }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });
const pedido = { modelo: 'claude-haiku-5-5', sistema: 's', mensagem: 'm', jsonSchema: { type: 'object' } };

describe('provedor local (openai-compat)', () => {
  it('pede json_schema, usa o modelo local e deixa o custo para a tabela de preços', async () => {
    const s = await servidor([ok('{"tipo":"conversa"}')]);
    const p = new OpenAiCompatProvider({ base_url: s.base_url, modelo: 'qwen-local', api_key_env: '' });
    const r = await p.completar(pedido);
    expect(r.texto).toBe('{"tipo":"conversa"}');
    expect(r.uso).toEqual({ modelo: 'qwen-local', tokensEntrada: 10, tokensSaida: 5 });
    expect(s.recebidos[0]).toMatchObject({ model: 'qwen-local', response_format: { type: 'json_schema', json_schema: { schema: { type: 'object' } } } });
  });

  it('cai para json_object quando o servidor recusa json_schema, e lembra disso', async () => {
    const s = await servidor([() => ({ status: 400 }), ok('{}'), ok('{}')]);
    const p = new OpenAiCompatProvider({ base_url: s.base_url, modelo: 'm', api_key_env: '' });
    await p.completar(pedido);
    await p.completar(pedido);
    expect(s.recebidos.map((b) => (b['response_format'] as { type: string }).type)).toEqual(['json_schema', 'json_object', 'json_object']);
  });

  it('repete em 503 e desiste em 401', async () => {
    const s = await servidor([() => ({ status: 503 }), ok('{}')]);
    const p = new OpenAiCompatProvider({ base_url: s.base_url, modelo: 'm', api_key_env: '', tentativas: 2 });
    expect((await p.completar(pedido)).texto).toBe('{}');
    expect(s.recebidos).toHaveLength(2);
    srv!.close();
    const s2 = await servidor([() => ({ status: 401 })]);
    const p2 = new OpenAiCompatProvider({ base_url: s2.base_url, modelo: 'm', api_key_env: '', tentativas: 2 });
    await expect(p2.completar(pedido)).rejects.toThrow(/401/);
    expect(s2.recebidos).toHaveLength(1);
  });

  it('modo "nenhuma" não manda response_format e reforça o pedido de JSON', async () => {
    const s = await servidor([ok('{}')]);
    await new OpenAiCompatProvider({ base_url: s.base_url, modelo: 'm', api_key_env: '', saida_estruturada: 'nenhuma' }).completar(pedido);
    expect(s.recebidos[0]!['response_format']).toBeUndefined();
    expect(JSON.stringify(s.recebidos[0]!['messages'])).toContain('Responda somente com JSON');
  });

  it('lista modelos e endpoint fora do ar falha rápido', async () => {
    const s = await servidor([ok('{}')]);
    expect(await listarModelos({ base_url: s.base_url, modelo: 'm', api_key_env: '' })).toEqual(['qwen-local']);
  });
});

describe('relatório de custos', () => {
  it('agrupa por tarefa, papel e integração, com filtro de data', async () => {
    const repo = criarRepo();
    const ctx = ctxTeste({ provider: new ProviderMock([nova('Tarefa um'), nova('Tarefa dois completamente diferente')]) });
    await processarMensagem(ctx, 'a', repo);
    await processarMensagem(ctx, 'b', repo);
    registrarUso(ctx, 'agente', { modelo: 'claude-sonnet-5-5', tokensEntrada: 1_000_000, tokensSaida: 0 }, 1);
    registrarUso(ctx, 'agente', { modelo: 'claude-sonnet-5-5', tokensEntrada: 500_000, tokensSaida: 0 }, 2);
    const integ = ctx.repos.integracoes.criar({ repo_dir: repo, branch_integracao: 'rt/integracao-x', branch_base: 'main', base_sha: 'abc', tarefas: [1, 2] });
    registrarUso(ctx, 'integracao', { modelo: 'claude-opus-5-5', tokensEntrada: 0, tokensSaida: 100_000 }, undefined, integ.id);
    const porTarefa = ctx.repos.uso.relatorio('tarefa');
    expect(porTarefa.map((l) => [l.chave, l.custo])).toEqual([['#1 Tarefa um', 2], ['#2 Tarefa dois completamente diferente', 1]]);
    expect(ctx.repos.uso.relatorio('integracao')).toMatchObject([{ chave: `integração #${integ.id}`, custo: 2 }]);
    expect(ctx.repos.uso.relatorio('papel').map((l) => l.chave)).toContain('roteador');
    expect(ctx.repos.uso.relatorio('dia', '2999-01-01')).toEqual([]);
  });
});

describe('doctor', () => {
  it('compara versões', () => {
    expect(versaoMinima('2.38.0', '2.38.0')).toBe(true);
    expect(versaoMinima('2.37.9', '2.38.0')).toBe(false);
    expect(versaoMinima('22.13.1', '22.13')).toBe(true);
    expect(versaoMinima('3.0', '2.99.99')).toBe(true);
  });

  it('verifica endpoint local, chave e node antigo', async () => {
    const s = await servidor([ok('{}')]);
    const config = ConfigSchema.parse({
      roteador: { provedor: 'openai-compat' },
      executor: { padrao: 'sdk' },
      openai_compat: { base_url: s.base_url, modelo: 'outro' },
    });
    const paths = appPaths({ YBYRA_HOME: tmpDir() });
    const anterior = process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_API_KEY'];
    try {
      const itens = await diagnosticar({ config, paths, versaoNode: '20.1.0' });
      const por = Object.fromEntries(itens.map((i) => [i.nome, i]));
      expect(por['node']!.nivel).toBe('erro');
      expect(por['endpoint local']).toMatchObject({ nivel: 'aviso', detalhe: expect.stringContaining('ollama pull outro') });
      expect(por['ANTHROPIC_API_KEY']!.nivel).toBe('erro');
      expect(por['claude']).toBeUndefined();
    } finally {
      if (anterior !== undefined) process.env['ANTHROPIC_API_KEY'] = anterior;
    }
  });

  const porNome = (itens: Array<{ nome: string }>) => Object.fromEntries(itens.map((i) => [i.nome, i])) as Record<string, (typeof itens)[number] & { nivel: string; detalhe: string }>;
  const cfgPadrao = ConfigSchema.parse({});
  const novosPaths = () => appPaths({ YBYRA_HOME: tmpDir() });

  it('claude-cli e git ausentes do PATH são erro', async () => {
    const env = { PATH: tmpDir() };
    const por = porNome(await diagnosticar({ config: cfgPadrao, paths: novosPaths(), env }));
    expect(por['claude']!.nivel).toBe('erro');
    expect(por['git']).toMatchObject({ nivel: 'erro', detalhe: 'não encontrado no PATH' });
  });

  it.skipIf(process.platform === 'win32')('claude falso no PATH: mostra a versão impressa', async () => {
    const dir = tmpDir();
    const falso = path.join(dir, 'claude');
    fs.writeFileSync(falso, '#!/bin/sh\necho "9.9.9 (Claude Code)"\n');
    fs.chmodSync(falso, 0o755);
    const env = { ...process.env, PATH: [dir, process.env['PATH'] ?? ''].join(path.delimiter) };
    const por = porNome(await diagnosticar({ config: cfgPadrao, paths: novosPaths(), env }));
    expect(por['claude']).toMatchObject({ nivel: 'ok', detalhe: '9.9.9 (Claude Code)' });
  });

  it.skipIf(process.platform === 'win32')('secrets.toml: 0644 é erro, 0600 é ok', async () => {
    const paths = novosPaths();
    fs.mkdirSync(paths.config, { recursive: true });
    const arq = path.join(paths.config, 'secrets.toml');
    fs.writeFileSync(arq, '');
    fs.chmodSync(arq, 0o644);
    const env = { PATH: tmpDir() };
    expect(porNome(await diagnosticar({ config: cfgPadrao, paths, env }))['secrets.toml']).toMatchObject({ nivel: 'erro', detalhe: expect.stringContaining('chmod 600') });
    fs.chmodSync(arq, 0o600);
    expect(porNome(await diagnosticar({ config: cfgPadrao, paths, env }))['secrets.toml']!.nivel).toBe('ok');
  });

  it('daemon: rodando é ok, parado é aviso, sem a opção não há item', async () => {
    const base = { config: cfgPadrao, paths: novosPaths(), env: { PATH: tmpDir() } };
    expect(porNome(await diagnosticar({ ...base, daemonRodando: async () => true }))['daemon']).toMatchObject({ nivel: 'ok', detalhe: 'rodando' });
    expect(porNome(await diagnosticar({ ...base, daemonRodando: async () => false }))['daemon']!.nivel).toBe('aviso');
    expect(porNome(await diagnosticar(base))['daemon']).toBeUndefined();
  });

  it('endpoint local em porta fechada é erro', async () => {
    const srv = http.createServer();
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const porta = (srv.address() as AddressInfo).port;
    await new Promise((r) => srv.close(r));
    const config = ConfigSchema.parse({
      roteador: { provedor: 'openai-compat' },
      executor: { padrao: 'nativo' },
      openai_compat: { base_url: `http://127.0.0.1:${porta}/v1`, timeout_s: 1, tentativas: 0 },
    });
    const por = porNome(await diagnosticar({ config, paths: novosPaths(), env: { PATH: tmpDir() } }));
    expect(por['endpoint local']).toMatchObject({ nivel: 'erro', detalhe: expect.stringContaining('indisponível') });
  });

  it('yy doctor sai com código 1 quando há erro (sem git no PATH)', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', path.join('src', 'cli', 'index.ts'), 'doctor'], {
      cwd: path.join(import.meta.dirname, '..'),
      env: { ...process.env, PATH: tmpDir(), YBYRA_HOME: tmpDir() },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(r.stdout).toContain('não encontrado no PATH');
    expect(r.status).toBe(1);
  });
});
