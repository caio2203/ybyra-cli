import { describe, expect, it } from 'vitest';
import { criarRepo, escrever } from './helpers/git.js';
import { ctxTeste, ExecutorMock, ProviderMock } from './helpers/mocks.js';
import { processarMensagem, executarTarefa } from '../src/app/tarefas.js';
import { recuperar, lembrar, operarMemoria } from '../src/app/memoria.js';
import { contextoSessao } from '../src/mcp/sessao.js';
import type { RegistroMemoria } from '../src/infra/db/repos.js';

const nova = (titulo: string, brief = titulo, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ tipo: 'nova_tarefa', titulo, brief, complexidade: 'baixa', ...extra });
const naoConfirma = async () => false;

describe('memória compartilhada entre agentes e orquestrador', () => {
  it('o que um agente aprende chega ao orquestrador e ao brief do próximo agente', async () => {
    const repo = criarRepo();
    const provider = new ProviderMock([
      nova('Adiciona endpoint de health check', 'Criar GET /health'),
      nova('Adiciona endpoint de métricas', 'Criar GET /metrics no mesmo servidor do health', { relacionadas: [1] }),
    ]);
    const exec = new ExecutorMock((e) => {
      if (e.taskId === 1) {
        escrever(e.worktreeDir, { 'api/health.go': 'package api\n' });
        return {
          resumo: 'Criado GET /health no servidor http em api/',
          arquivos: ['api/health.go'],
          decisoes: ['Handlers HTTP ficam em api/, um arquivo por endpoint'],
          aprendizados: ['Os testes rodam com go test ./... e precisam de CGO_ENABLED=0'],
        };
      }
      return {};
    });
    const ctx = ctxTeste({ provider, executor: exec });

    await processarMensagem(ctx, 'adiciona health check', repo);
    expect((await executarTarefa(ctx, 1, { confirmar: naoConfirma })).status).toBe('aguardando_merge');

    const mem = ctx.repos.memoria.listar({ repoDir: ctx.repos.tarefas.obter(1)!.repo_dir });
    expect(mem.map((m) => m.tipo)).toEqual(['tarefa', 'decisao', 'convencao']);
    expect(mem[0]).toMatchObject({ task_id: 1, conteudo: '#1 Adiciona endpoint de health check: Criado GET /health no servidor http em api/' });
    expect(JSON.parse(mem[0]!.arquivos)).toEqual(['api/health.go']);

    // Orquestrador: a 2ª mensagem chega ao roteador com a memória e os arquivos em uso pela #1.
    const t2 = await processarMensagem(ctx, 'agora um endpoint de métricas junto do health', repo, { forcarNova: true });
    expect(t2.tipo).toBe('tarefa_criada');
    const entrada = JSON.parse(provider.pedidos[1]!.mensagem) as {
      memoria_projeto: Array<{ tipo: string; texto: string; tarefa?: string }>;
      tarefas_abertas: Array<{ id: number; arquivos?: string[] }>;
    };
    expect(entrada.memoria_projeto.map((m) => m.tipo)).toContain('convencao');
    expect(entrada.memoria_projeto.find((m) => m.tipo === 'tarefa')).toMatchObject({ tarefa: '#1 pronta, ainda não integrada' });
    expect(entrada.tarefas_abertas.find((t) => t.id === 1)?.arquivos).toEqual(['api/health.go']);

    // Agente: o brief da #2 traz convenções, decisões, a tarefa relacionada e o que a #1 está alterando.
    const brief = ctx.repos.tarefas.obter(2)!.brief;
    expect(brief).toContain('## Memória do projeto');
    expect(brief).toContain('[convencao] Os testes rodam com go test ./... e precisam de CGO_ENABLED=0');
    expect(brief).toContain('[decisao] Handlers HTTP ficam em api/');
    expect(brief).toContain('## Tarefas em paralelo no mesmo repositório');
    expect(brief).toMatch(/#1 Adiciona endpoint de health check: api\/health\.go/);
    expect(brief).toContain('aprendizados');
  });

  it('recuperação: fixadas e convenções sempre, o resto por relevância; nada de outro repositório', async () => {
    const [a, b] = [criarRepo(), criarRepo()];
    const ctx = ctxTeste();
    const base = { task_id: null, integracao_id: null, arquivos: '[]', fixada: 0 };
    lembrar(ctx, { ...base, repo_dir: a, tipo: 'tarefa', conteudo: '#1 Cria cache Redis para sessões de usuário' });
    lembrar(ctx, { ...base, repo_dir: a, tipo: 'tarefa', conteudo: '#2 Migra pipeline de CI para GitHub Actions' });
    lembrar(ctx, { ...base, repo_dir: a, tipo: 'nota', conteudo: 'Nunca alterar o schema público v1 da API', fixada: 1 });
    lembrar(ctx, { ...base, repo_dir: b, tipo: 'tarefa', conteudo: '#9 Cache Redis do outro projeto' });
    const r = recuperar(ctx, a, 'invalidar o cache redis das sessões', 2);
    expect(r.map((x) => x.texto)).toEqual(['Nunca alterar o schema público v1 da API', '#1 Cria cache Redis para sessões de usuário']);
    expect(ctx.repos.memoria.listar({ repoDir: a }).find((m) => m.fixada)!.usos).toBe(1);
  });

  it('não grava duplicatas e respeita a configuração desligada', async () => {
    const repo = criarRepo();
    const ctx = ctxTeste();
    const m = { repo_dir: repo, tipo: 'convencao' as const, task_id: null, integracao_id: null, arquivos: '[]', fixada: 0 };
    expect(lembrar(ctx, { ...m, conteudo: 'Use pnpm, nunca npm' })).toBeTruthy();
    expect(lembrar(ctx, { ...m, conteudo: 'use   pnpm, nunca npm' })).toBeNull();
    // O mesmo fato chegando como outro tipo também é reconhecido.
    expect(lembrar(ctx, { ...m, tipo: 'aprendizado', conteudo: 'Use pnpm e nunca npm' })).toBeNull();
    expect(lembrar(ctx, { ...m, tipo: 'aprendizado', conteudo: 'Os testes de integração precisam do Postgres local' })).toBeTruthy();

    const off = ctxTeste({
      config: { memoria: { ativa: false } },
      provider: new ProviderMock([nova('Tarefa sem memória')]),
      executor: new ExecutorMock(() => ({ decisoes: ['x y z'], aprendizados: ['a b c'] })),
    });
    await processarMensagem(off, 'x', repo);
    await executarTarefa(off, 1, { confirmar: naoConfirma });
    expect(off.repos.memoria.listar()).toEqual([]);
  });

  it('operações manuais (CLI/MCP): adicionar, fixar, remover, isoladas por repositório', async () => {
    const [a, b] = [criarRepo(), criarRepo()];
    const ctx = ctxTeste();
    const m = (await operarMemoria(ctx, { acao: 'adicionar', cwd: a, texto: 'Erros da API seguem RFC 7807', tipo: 'convencao' })) as RegistroMemoria;
    await expect(operarMemoria(ctx, { acao: 'adicionar', cwd: a, texto: 'Erros da API seguem RFC 7807' , tipo: 'convencao' })).rejects.toThrow(/parecida/);
    expect(((await operarMemoria(ctx, { acao: 'fixar', cwd: a, id: m.id })) as RegistroMemoria).fixada).toBe(1);
    await expect(operarMemoria(ctx, { acao: 'remover', cwd: b, id: m.id })).rejects.toThrow(/não existe neste repositório/);
    expect(await operarMemoria(ctx, { acao: 'remover', cwd: a, id: m.id })).toBe(true);
    expect(await operarMemoria(ctx, { acao: 'listar', cwd: a })).toEqual([]);
  });

  it('a sessão do Claude Code começa conhecendo convenções e o que as últimas tarefas fizeram', async () => {
    const repo = criarRepo();
    const ctx = ctxTeste();
    await operarMemoria(ctx, { acao: 'adicionar', cwd: repo, texto: 'Commits pequenos e em português', tipo: 'convencao' });
    lembrar(ctx, { repo_dir: ctx.repos.memoria.listar()[0]!.repo_dir, tipo: 'tarefa', conteudo: '#4 Cria login com OAuth', task_id: null, integracao_id: null, arquivos: '[]', fixada: 0 });
    const texto = await contextoSessao(ctx, repo);
    expect(texto).toContain('Memória do projeto');
    expect(texto).toContain('[convencao] Commits pequenos e em português');
    expect(texto).toContain('[tarefa] #4 Cria login com OAuth');
  });
});
