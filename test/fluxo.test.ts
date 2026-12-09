import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { criarRepo, g, escrever, IDENTIDADE } from './helpers/git.js';
import { ctxTeste, ExecutorMock, ProviderMock } from './helpers/mocks.js';
import { processarMensagem, executarTarefa, recuperarAoIniciar } from '../src/app/tarefas.js';
import { verificarTexto } from '../src/infra/git/commitPolicy.js';

const nao = async () => false;
const repoGo = () => criarRepo({ 'go.mod': 'module exemplo.com/api\n\ngo 1.23\n', 'main.go': 'package main\n\nfunc main() {}\n' });
const nova = (titulo: string, brief = titulo) => JSON.stringify({ tipo: 'nova_tarefa', titulo, brief, complexidade: 'baixa' });

describe('fluxo de tarefa (fase 1)', () => {
  it('critério de aceite: projeto Go, health check', async () => {
    const repo = repoGo();
    const exec = new ExecutorMock((e) => {
      escrever(e.worktreeDir, { 'health.go': 'package main\n\n// health\n' });
      return { mensagem_commit: 'feat(api): adiciona endpoint de health check', arquivos: ['health.go'] };
    });
    const ctx = ctxTeste({ provider: new ProviderMock([nova('Cria endpoint de health check')]), executor: exec });

    const r = await processarMensagem(ctx, 'cria um endpoint de health check', repo);
    if (r.tipo !== 'tarefa_criada') throw new Error(r.tipo);
    const t = r.tarefa;
    expect(t.branch_tarefa).toBe(`rt/${t.id}-cria-endpoint-de-health-check`);
    expect(t.branch_base).toBe('main');
    expect(t.brief).toContain('Stack detectada: go (Go)');
    expect(t.brief).toContain('go test ./...');
    expect(t.brief).toContain(`\`${t.branch_tarefa}\``);
    expect(fs.existsSync(path.join(t.worktree_dir!, 'go.mod'))).toBe(true);
    // O diretório do usuário continua na main, intocado.
    expect(g(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');

    const final = await executarTarefa(ctx, t.id, { confirmar: nao });
    expect(final.status).toBe('aguardando_merge');
    expect(exec.execucoes[0]!.prompt).toContain('go test ./...');
    const log = g(repo, 'log', '--format=%an|%ae|%cn|%ce|%s', `main..${t.branch_tarefa}`);
    expect(log).toBe(`${IDENTIDADE.nome}|${IDENTIDADE.email}|${IDENTIDADE.nome}|${IDENTIDADE.email}|feat(api): adiciona endpoint de health check`);
    expect(g(repo, 'rev-list', '--count', 'main')).toBe('1');
    expect(final.custo_estimado).toBeGreaterThan(0);
    expect(final.tokens_entrada).toBe(1000);
    expect(ctx.repos.uso.resumoPorDiaModelo().length).toBeGreaterThan(0);
  });

  it('duas tarefas paralelas geram rt/1 e rt/2 a partir da main, cada uma em seu worktree', async () => {
    const repo = repoGo();
    const ctx = ctxTeste({ provider: new ProviderMock([nova('Health check'), nova('Validação do banco')]) });
    const a = await processarMensagem(ctx, 'health', repo);
    const b = await processarMensagem(ctx, 'banco', repo);
    if (a.tipo !== 'tarefa_criada' || b.tipo !== 'tarefa_criada') throw new Error('esperava tarefas');
    expect(a.tarefa.branch_tarefa).toBe('rt/1-health-check');
    expect(b.tarefa.branch_tarefa).toBe('rt/2-validacao-do-banco');
    expect(a.tarefa.worktree_dir).not.toBe(b.tarefa.worktree_dir);
    const main = g(repo, 'rev-parse', 'main');
    expect(g(repo, 'rev-parse', 'rt/1-health-check')).toBe(main);
    expect(g(repo, 'rev-parse', 'rt/2-validacao-do-banco')).toBe(main);
    expect(g(repo, 'worktree', 'list').split('\n')).toHaveLength(3);
  });

  it('"continuar" entra na fila e é entregue ao mesmo agente, sem nova tarefa', async () => {
    const repo = repoGo();
    const exec = new ExecutorMock((e) => {
      escrever(e.worktreeDir, { [`f${Date.now()}.go`]: 'package main\n' });
      return {};
    });
    const ctx = ctxTeste({
      provider: new ProviderMock([nova('Health check'), '{"tipo":"continuar","taskId":1,"complemento":"Verificar também o banco"}']),
      executor: exec,
    });
    const a = await processarMensagem(ctx, 'health', repo);
    await executarTarefa(ctx, 1, { confirmar: nao });
    const c = await processarMensagem(ctx, 'na verdade, adiciona também verificação do banco', repo);
    expect(c.tipo).toBe('complemento');
    expect(ctx.repos.tarefas.listar()).toHaveLength(1);
    const t = await executarTarefa(ctx, 1, { confirmar: nao });
    expect(t.status).toBe('aguardando_merge');
    expect(exec.execucoes[1]!.prompt).toContain('Verificar também o banco');
    expect(exec.execucoes[1]!.sessao).toBe('sessao-1');
    expect(g(repo, 'rev-list', '--count', `main..${a.tipo === 'tarefa_criada' ? a.tarefa.branch_tarefa : ''}`)).toBe('2');
  });

  it('agente que pergunta deixa a tarefa pendente', async () => {
    const repo = criarRepo();
    const ctx = ctxTeste({
      provider: new ProviderMock([nova('Ajusta build')]),
      executor: new ExecutorMock(() => ({ concluida: false, pergunta: 'Qual comando de build?' })),
    });
    await processarMensagem(ctx, 'x', repo);
    const t = await executarTarefa(ctx, 1, { confirmar: nao });
    expect(t.status).toBe('pendente');
    expect(t.resultado).toContain('Qual comando de build?');
    expect(t.brief).toContain('nenhuma stack detectada');
  });

  it('testes falhando marcam a tarefa como falhou', async () => {
    const repo = repoGo();
    const ctx = ctxTeste({
      provider: new ProviderMock([nova('Quebra')]),
      executor: new ExecutorMock((e) => {
        escrever(e.worktreeDir, { 'x.go': 'package main\n' });
        return { testes: { executados: true, passaram: false, comando: 'go test ./...', saida_resumida: 'FAIL' } };
      }),
    });
    await processarMensagem(ctx, 'x', repo);
    expect((await executarTarefa(ctx, 1, { confirmar: nao })).status).toBe('falhou');
  });

  it('mensagem de commit com rastro é substituída por uma neutra', async () => {
    const repo = repoGo();
    const ctx = ctxTeste({
      provider: new ProviderMock([nova('Cria health check')]),
      executor: new ExecutorMock((e) => {
        escrever(e.worktreeDir, { 'h.go': 'package main\n' });
        return { mensagem_commit: 'feat: health\n\nCo-Authored-By: Claude <x@y>' };
      }),
    });
    await processarMensagem(ctx, 'x', repo);
    await executarTarefa(ctx, 1, { confirmar: nao });
    const msgs = g(repo, 'log', '--format=%B', 'main..rt/1-cria-health-check');
    expect(msgs.trim()).toBe('feat: health');
    expect(verificarTexto(msgs)).toEqual([]);
  });

  it('na inicialização: ativa sem sessão vira falhou; com sessão volta para a fila', async () => {
    const repo = repoGo();
    const ctx = ctxTeste({ provider: new ProviderMock([nova('Órfã'), nova('Retomável')]) });
    const a = await processarMensagem(ctx, 'x', repo);
    const b = await processarMensagem(ctx, 'y', repo);
    if (a.tipo !== 'tarefa_criada' || b.tipo !== 'tarefa_criada') throw new Error();
    ctx.repos.tarefas.mudarStatus(a.tarefa.id, 'ativa');
    ctx.repos.tarefas.mudarStatus(b.tarefa.id, 'ativa');
    ctx.repos.tarefas.atualizar(b.tarefa.id, { sessao_agente: 's-b' });
    expect(recuperarAoIniciar(ctx)).toEqual({ falhas: [a.tarefa.id], retomadas: [b.tarefa.id] });
    expect(ctx.repos.tarefas.obter(a.tarefa.id)!.status).toBe('falhou');
    expect(fs.existsSync(a.tarefa.worktree_dir!)).toBe(true);
    expect(ctx.repos.tarefas.obter(b.tarefa.id)).toMatchObject({ status: 'pendente', na_fila: 1 });
  });

  it('diretório fora de repositório git gera erro claro', async () => {
    const ctx = ctxTeste({ provider: new ProviderMock([nova('X')]) });
    const { tmpDir } = await import('./helpers/git.js');
    await expect(processarMensagem(ctx, 'x', tmpDir())).rejects.toThrow(/não é um repositório git/);
  });
});

describe('nomes de branch', () => {
  it('acrescenta sufixo se a branch já existir', async () => {
    const repo = repoGo();
    g(repo, 'branch', 'rt/1-health-check');
    const ctx = ctxTeste({ provider: new ProviderMock([nova('Health check')]) });
    const r = await processarMensagem(ctx, 'x', repo);
    if (r.tipo !== 'tarefa_criada') throw new Error();
    expect(r.tarefa.branch_tarefa).toBe('rt/1-health-check-2');
  });
});
