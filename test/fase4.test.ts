import { PassThrough } from 'node:stream';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { criarRepo, escrever } from './helpers/git.js';
import { ctxTeste, ExecutorMock, ProviderMock } from './helpers/mocks.js';
import { ate } from './helpers/adiavel.js';
import { iniciarDaemon, type Daemon } from '../src/daemon/daemon.js';
import { conectarDaemon } from '../src/daemon/cliente.js';
import { modoInterativo } from '../src/cli/interativo.js';
import { unidadeSystemd, comandoTarefaWindows, arquivoUnidade } from '../src/infra/platform/autostart.js';
import { emWsl, scriptToast } from '../src/adapters/notifiers/sistema.js';
import fs from 'node:fs';
import { appPaths } from '../src/infra/platform/paths.js';
import { definirNotificacoes, loadConfig } from '../src/infra/config/load.js';
import { tmpDir } from './helpers/git.js';
import type { Notificacao } from '../src/ports/notifier.js';

let d: Daemon | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await d?.parar();
  d = undefined;
});

const nova = (t: string) => JSON.stringify({ tipo: 'nova_tarefa', titulo: t, brief: t, complexidade: 'baixa' });

describe('modo interativo', () => {
  it('cria tarefa por linguagem natural, mostra eventos e responde confirmações no prompt', async () => {
    const repo = criarRepo();
    let decisao: boolean | undefined;
    const exec = new ExecutorMock(async (e) => {
      decisao = await e.confirmar({ comando: 'rm -rf build', motivo: 'remoção', taskId: e.taskId });
      escrever(e.worktreeDir, { 'a.txt': 'a' });
      return {};
    });
    d = await iniciarDaemon(ctxTeste({ provider: new ProviderMock([nova('Health check')]), executor: exec }));
    const c = (await conectarDaemon(d.ctx.paths))!;
    const saidas: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void saidas.push(a.join(' ')));
    const entrada = new PassThrough();
    const fim = modoInterativo({ cliente: c, cwd: repo, entrada, saida: new PassThrough() });
    const linha = async (s: string) => {
      entrada.write(`${s}\n`);
      await new Promise((r) => setTimeout(r, 50));
    };

    await linha('/ajuda');
    expect(saidas.join('\n')).toContain('/integrar');
    await linha('cria um health check');
    await ate(() => saidas.some((s) => s.includes('Tarefa #1 criada')));
    await ate(() => d!.confirmacoes.listar().length === 1);
    await new Promise((r) => setTimeout(r, 50));
    await linha('s');
    await ate(() => decisao !== undefined);
    expect(decisao).toBe(true);
    await ate(() => d!.ctx.repos.tarefas.obter(1)?.status === 'aguardando_merge');
    await ate(() => saidas.some((s) => s.includes('aguardando_merge')));
    await linha('/ls');
    expect(saidas.join('\n')).toContain('Health check');
    await linha('/xyz');
    expect(saidas.join('\n')).toContain('comando desconhecido');
    await linha('/show abc');
    expect(saidas.join('\n')).toContain('erro: informe o id');
    await linha('/sair');
    await fim;
    c.fechar();
  });
});

describe('autostart', () => {
  it('gera unidade systemd com aspas e ambiente', () => {
    const u = unidadeSystemd({ exe: '/usr/bin/node', args: ['/opt/meu app/cli.js', 'daemon'], env: { YBYRA_HOME: '/x/"y"' } });
    expect(u).toContain('ExecStart="/usr/bin/node" "/opt/meu app/cli.js" "daemon"');
    expect(u).toContain('Environment="YBYRA_HOME=/x/\\"y\\""');
    expect(u).toContain('WantedBy=default.target');
  });

  it('caminho da unidade respeita XDG_CONFIG_HOME', () => {
    expect(arquivoUnidade('/home/u', { XDG_CONFIG_HOME: '/cfg' })).toBe(path.join('/cfg', 'systemd', 'user', 'ybyra.service'));
    expect(arquivoUnidade('/home/u', {})).toBe(path.join('/home/u', '.config', 'systemd', 'user', 'ybyra.service'));
  });

  it('comando da tarefa agendada do Windows', () => {
    expect(comandoTarefaWindows({ exe: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\ybyra\\cli.js', 'daemon'] }))
      .toBe('"C:\\Program Files\\nodejs\\node.exe" C:\\ybyra\\cli.js daemon');
  });
});

describe('notificações', () => {
  it('detecta WSL', () => {
    if (process.platform !== 'linux') return;
    expect(emWsl({ WSL_DISTRO_NAME: 'Ubuntu' })).toBe(true);
    expect(emWsl({}, 'Linux version 6.8.0-generic')).toBe(false);
    expect(emWsl({}, 'Linux version 6.18.58.1-microsoft-standard-WSL2')).toBe(true);
  });

  it('toast escapa aspas e remove marcação', () => {
    const s = scriptToast({ titulo: "tarefa d'água", corpo: '<b>pronto</b> & ok\nlinha' });
    expect(s).toContain("'tarefa d''água'");
    expect(s).toContain("' b pronto /b    ok linha'");
  });

  it('yy notificacoes off: grava no config preservando comentários e silencia o daemon em execução', async () => {
    const paths = appPaths({ YBYRA_HOME: tmpDir() });
    const arquivo = definirNotificacoes(paths, false);
    expect(loadConfig(paths).notificacoes.ativas).toBe(false);
    expect(fs.readFileSync(arquivo, 'utf8')).toContain('# Notificações do sistema');
    definirNotificacoes(paths, true);
    expect(loadConfig(paths).notificacoes.ativas).toBe(true);
    // config antigo, sem a seção
    fs.writeFileSync(arquivo, '[git]\nprefixo_branch = "rt"\n');
    definirNotificacoes(paths, false);
    expect(loadConfig(paths)).toMatchObject({ notificacoes: { ativas: false }, git: { prefixo_branch: 'rt' } });

    const enviadas: Notificacao[] = [];
    d = await iniciarDaemon(ctxTeste({ notifier: { nome: 'x', notificar: async (n: Notificacao) => void enviadas.push(n) } }));
    const c = (await conectarDaemon(d.ctx.paths))!;
    await c.chamar('notificacoes', { ativas: false });
    await d.ctx.notifier.notificar({ titulo: 'a', corpo: 'b' });
    await c.chamar('notificacoes', { ativas: true });
    await d.ctx.notifier.notificar({ titulo: 'c', corpo: 'd' });
    expect(enviadas.map((n) => n.titulo)).toEqual(['c']);
    c.fechar();
  });
});
