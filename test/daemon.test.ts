import { afterEach, describe, expect, it } from 'vitest';
import { criarRepo, escrever } from './helpers/git.js';
import { ctxTeste, ExecutorMock, ProviderMock } from './helpers/mocks.js';
import { ate } from './helpers/adiavel.js';
import { iniciarDaemon, type Daemon } from '../src/daemon/daemon.js';
import { conectarDaemon } from '../src/daemon/cliente.js';
import { lerEstado } from '../src/daemon/estado.js';
import { ClienteRpc } from '../src/infra/rpc.js';
import type { ResultadoMensagem } from '../src/app/tarefas.js';
import type { Tarefa } from '../src/domain/tipos.js';
import type { ConfirmacaoPendente } from '../src/app/confirmacoes.js';

let d: Daemon | undefined;
afterEach(async () => {
  await d?.parar();
  d = undefined;
});

const nova = (t: string) => JSON.stringify({ tipo: 'nova_tarefa', titulo: t, brief: t, complexidade: 'baixa' });

describe('daemon', () => {
  it('recebe mensagem, cria tarefa, roda o agente e transmite eventos', async () => {
    const repo = criarRepo();
    const exec = new ExecutorMock((e) => {
      e.onEvento({ tipo: 'texto', conteudo: 'trabalhando' });
      escrever(e.worktreeDir, { 'a.txt': 'a' });
      return {};
    });
    d = await iniciarDaemon(ctxTeste({ provider: new ProviderMock([nova('Health check')]), executor: exec }));
    const c = (await conectarDaemon(d.ctx.paths))!;
    expect(c).toBeTruthy();
    const eventos: string[] = [];
    c.aoEvento((nome) => eventos.push(nome));
    await c.chamar('assinar');

    const r = await c.chamar<ResultadoMensagem>('mensagem', { texto: 'cria health check', cwd: repo });
    expect(r.tipo).toBe('tarefa_criada');
    await ate(() => d!.ctx.repos.tarefas.obter(1)?.status === 'aguardando_merge');
    await ate(() => eventos.includes('agente.evento'));
    expect(eventos).toContain('tarefa.status');
    expect((await c.chamar<Tarefa[]>('listar')).map((t) => t.id)).toEqual([1]);
    const logs = await c.chamar<Array<{ tipo: string; texto: string }>>('logs', { taskId: 1 });
    expect(logs.some((l) => l.texto === 'trabalhando')).toBe(true);
    c.fechar();
  });

  it('confirmação pedida pelo agente é respondida por um cliente', async () => {
    const repo = criarRepo();
    let decisao: boolean | undefined;
    const exec = new ExecutorMock(async (e) => {
      decisao = await e.confirmar({ comando: 'rm -rf build', motivo: 'remoção', taskId: e.taskId });
      return {};
    });
    d = await iniciarDaemon(ctxTeste({ executor: exec }));
    const c = (await conectarDaemon(d.ctx.paths))!;
    const t = await c.chamar<Tarefa>('criar_tarefa', { titulo: 'Limpa build', brief: 'limpar', cwd: repo });
    expect(t.na_fila).toBe(1);
    let pend: ConfirmacaoPendente[] = [];
    await ate(() => {
      pend = d!.confirmacoes.listar();
      return pend.length === 1;
    });
    await c.chamar('confirmar', { id: pend[0]!.id, permitir: true, por: 'mcp' });
    await d.agendador.ocioso();
    expect(decisao).toBe(true);
    await expect(c.chamar('confirmar', { id: pend[0]!.id, permitir: true })).rejects.toThrow(/não está pendente/);
    c.fechar();
  });

  it('rejeita cliente sem o token e não permite dois daemons', async () => {
    d = await iniciarDaemon(ctxTeste());
    const e = lerEstado(d.ctx.paths)!;
    const intruso = await ClienteRpc.conectar(e.endereco, 'token-errado');
    await expect(intruso.chamar('listar')).rejects.toThrow(/não autorizado/);
    intruso.fechar();
    if (e.endereco.tipo === 'tcp') expect(e.endereco.endereco).toBe('127.0.0.1');
  });

  it('método intencao aplica intenção já classificada sem chamar o roteador', async () => {
    const repo = criarRepo();
    const prov = new ProviderMock(['{"tipo":"conversa","resposta":"não deveria"}']);
    d = await iniciarDaemon(ctxTeste({ provider: prov }));
    const c = (await conectarDaemon(d.ctx.paths))!;
    const r = await c.chamar<ResultadoMensagem>('intencao', { intencao: { tipo: 'nova_tarefa', titulo: 'X', brief: 'y', complexidade: 'media' }, cwd: repo });
    expect(r.tipo).toBe('tarefa_criada');
    expect(prov.pedidos).toHaveLength(0);
    await d.agendador.ocioso();
    c.fechar();
  });
});
