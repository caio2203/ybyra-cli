import { describe, expect, it } from 'vitest';
import { criarRepo, escrever } from './helpers/git.js';
import { ctxTeste, ExecutorMock, ProviderMock } from './helpers/mocks.js';
import { adiavel, ate, type Adiavel } from './helpers/adiavel.js';
import { Agendador } from '../src/app/agendador.js';
import { processarMensagem } from '../src/app/tarefas.js';
import type { Contexto } from '../src/app/contexto.js';

const nova = (t: string) => JSON.stringify({ tipo: 'nova_tarefa', titulo: t, brief: t, complexidade: 'baixa' });

/** Executor que bloqueia cada execução até o teste liberar, escrevendo um arquivo por etapa. */
function executorControlado() {
  const portas = new Map<number, Adiavel[]>();
  const rodando = new Set<number>();
  let etapas = 0;
  const exec = new ExecutorMock(async (e) => {
    rodando.add(e.taskId);
    const p = adiavel();
    portas.set(e.taskId, [...(portas.get(e.taskId) ?? []), p]);
    const abortou = new Promise<'abortou'>((r) => e.signal.addEventListener('abort', () => r('abortou'), { once: true }));
    const r = await Promise.race([p.promessa, abortou]);
    rodando.delete(e.taskId);
    if (r === 'abortou') return null;
    escrever(e.worktreeDir, { [`etapa-${++etapas}.txt`]: 'x' });
    return {};
  });
  const liberar = (id: number) => portas.get(id)?.at(-1)?.resolver();
  return { exec, rodando, liberar };
}

async function preparar(n: number, max = 2) {
  const repo = criarRepo();
  const ctl = executorControlado();
  const ctx = ctxTeste({
    provider: new ProviderMock(Array.from({ length: n }, (_, i) => nova(`Tarefa ${i + 1}`))),
    executor: ctl.exec,
    config: { execucao: { max_paralelo: max } },
  });
  const ag = new Agendador(ctx, async () => false);
  for (let i = 0; i < n; i++) {
    const r = await processarMensagem(ctx, `t${i}`, repo);
    if (r.tipo === 'tarefa_criada') ag.enfileirar(r.tarefa.id);
  }
  return { ctx, ag, ...ctl };
}

const status = (ctx: Contexto, id: number) => ctx.repos.tarefas.obter(id)!.status;

describe('agendador', () => {
  it('respeita o limite de concorrência; o excedente fica pendente na fila', async () => {
    const { ctx, ag, rodando, liberar } = await preparar(3, 2);
    await ate(() => rodando.size === 2);
    expect([...rodando].sort()).toEqual([1, 2]);
    expect(ctx.repos.tarefas.obter(3)).toMatchObject({ status: 'pendente', na_fila: 1 });
    liberar(1);
    await ate(() => rodando.has(3));
    expect(status(ctx, 1)).toBe('aguardando_merge');
    liberar(2);
    liberar(3);
    await ag.ocioso();
    expect([1, 2, 3].map((i) => status(ctx, i))).toEqual(['aguardando_merge', 'aguardando_merge', 'aguardando_merge']);
  });

  it('cancelar interrompe o agente em execução', async () => {
    const { ctx, ag, rodando } = await preparar(1);
    await ate(() => rodando.has(1));
    ag.cancelar(1);
    await ag.ocioso();
    expect(status(ctx, 1)).toBe('cancelada');
    expect(ctx.repos.tarefas.obter(1)!.na_fila).toBe(0);
  });

  it('complemento durante a execução é entregue na próxima etapa, na mesma sessão', async () => {
    const { ctx, ag, exec, rodando, liberar } = await preparar(1);
    await ate(() => rodando.has(1));
    ctx.repos.mensagens.adicionar(1, 'complemento', 'verificar também o banco', false);
    ag.enfileirar(1);
    liberar(1);
    await ate(() => exec.execucoes.length === 2);
    expect(exec.execucoes[1]!.prompt).toContain('verificar também o banco');
    expect(exec.execucoes[1]!.sessao).toBe('sessao-1');
    liberar(1);
    await ag.ocioso();
    expect(status(ctx, 1)).toBe('aguardando_merge');
  });

  it('desligar devolve as tarefas em execução para a fila', async () => {
    const { ctx, ag, rodando } = await preparar(2);
    await ate(() => rodando.size === 2);
    await ag.parar();
    for (const id of [1, 2]) expect(ctx.repos.tarefas.obter(id)).toMatchObject({ status: 'pendente', na_fila: 1 });
  });

  it('enfileirar tarefa pronta (aguardando_merge) a devolve para a fila', async () => {
    const { ctx, ag, exec, rodando, liberar } = await preparar(1);
    await ate(() => rodando.has(1));
    liberar(1);
    await ag.ocioso();
    ag.enfileirar(1);
    await ate(() => exec.execucoes.length === 2);
    liberar(1);
    await ag.ocioso();
    expect(status(ctx, 1)).toBe('aguardando_merge');
  });
});
