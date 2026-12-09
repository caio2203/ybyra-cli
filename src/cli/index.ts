#!/usr/bin/env node
import path from 'node:path';
import { z } from 'zod';
import { Command } from 'commander';
import * as p from '@clack/prompts';
import { criarContexto, type Contexto } from '../app/contexto.js';
import { stackDaTarefa, type ResultadoMensagem } from '../app/tarefas.js';
import { descreverStack } from '../app/stack.js';
import { LogTarefas, type LinhaLog } from '../app/logTarefas.js';
import type { ConfirmacaoPendente } from '../app/confirmacoes.js';
import type { MapaEventos } from '../app/eventos.js';
import { hookPreTool } from './hook.js';
import { modoInterativo } from './interativo.js';
import { diagnosticar } from '../app/diagnostico.js';
import type { ItemContexto } from '../app/memoria.js';
import type { RegistroMemoria } from '../infra/db/repos.js';
import { loadConfig, definirNotificacoes } from '../infra/config/load.js';
import { instalarAutostart, removerAutostart, statusAutostart } from '../infra/platform/autostart.js';
import { rodarServidorMcp } from '../mcp/servidor.js';
import { contextoSessao } from '../mcp/sessao.js';
import { git } from '../infra/git/git.js';
import { appPaths } from '../infra/platform/paths.js';
import { argvProprio, garantirDaemon, conectarDaemon } from '../daemon/cliente.js';
import { iniciarDaemon } from '../daemon/daemon.js';
import { lerEstado } from '../daemon/estado.js';
import type { ClienteRpc } from '../infra/rpc.js';
import type { Integracao, Tarefa } from '../domain/tipos.js';
import { lerStdin, fmtCusto, tabela, cor } from './saida.js';
import {
  mostrarResultado, perguntarConfirmacao, mostrarLinha, corStatus, mostrarIntegracao, corStatusIntegracao, acompanhar, acompanharIntegracao,
} from './apresentacao.js';

const programa = new Command();
programa
  .name('ybyra')
  .enablePositionalOptions()
  .description('Roteador local de tarefas: um agente dedicado por tarefa, cada um em sua branch e worktree.')
  .version('0.6.0')
  .argument('[pedido...]', 'pedido em linguagem natural')
  .option('-e, --executor <nome>', 'força o executor desta tarefa (claude-cli | sdk | nativo)')
  .option('-C, --dir <dir>', 'diretório do repositório (padrão: diretório atual)')
  .option('-w, --esperar', 'acompanha a tarefa até terminar, respondendo confirmações aqui')
  .option('-n, --nova', 'cria tarefa nova mesmo que pareça repetir uma aberta')
  .action(async (partes: string[], opts: { executor?: string; dir?: string; esperar?: boolean; nova?: boolean }) => {
    const pedido = partes.join(' ').trim();
    if (!pedido) {
      await comDaemon((c) => modoInterativo({ cliente: c, cwd: path.resolve(opts.dir ?? process.cwd()) }));
      return;
    }
    await comDaemon(async (c) => {
      const s = process.stdout.isTTY ? p.spinner() : { start: (m: string) => console.log(cor.fraco(m)), stop: (m: string) => console.log(cor.fraco(m)) };
      s.start('Interpretando o pedido');
      let r: ResultadoMensagem;
      try {
        r = await c.chamar<ResultadoMensagem>('mensagem', { texto: pedido, cwd: path.resolve(opts.dir ?? process.cwd()), ...(opts.executor ? { executor: opts.executor } : {}), ...(opts.nova ? { nova: true } : {}) });
      } finally {
        s.stop('Pedido interpretado');
      }
      const id = mostrarResultado(r);
      if (id && opts.esperar) await acompanhar(c, id);
    });
  });

programa
  .command('ls')
  .description('lista as tarefas')
  .option('-a, --todas', 'inclui concluídas, canceladas e com falha')
  .action((o: { todas?: boolean }) =>
    comContexto(async (ctx) => {
      const ts = o.todas ? ctx.repos.tarefas.listar() : ctx.repos.tarefas.abertas();
      if (!ts.length) return console.log('Nenhuma tarefa.');
      console.log(tabela(['#', 'status', 'título', 'branch', 'custo'], ts.map((t) => [
        String(t.id), corStatus(t), t.titulo.slice(0, 50), t.branch_tarefa ?? '-', fmtCusto(t.custo_estimado),
      ])));
    }),
  );

programa
  .command('show <id>')
  .description('detalhes de uma tarefa')
  .action((id: string) =>
    comContexto(async (ctx) => {
      const t = obter(ctx, id);
      console.log(`${cor.negrito(`#${t.id} ${t.titulo}`)}  [${corStatus(t)}]`);
      console.log(`repo: ${t.repo_dir}\nbranch: ${t.branch_tarefa} (base ${t.branch_base})\nworktree: ${t.worktree_dir}`);
      console.log(`stack: ${descreverStack(stackDaTarefa(t))}\nexecutor: ${t.executor} · modelo: ${t.modelo}`);
      console.log(`tokens: ${t.tokens_entrada} entrada / ${t.tokens_saida} saída · custo: ${fmtCusto(t.custo_estimado)}`);
      if (t.resultado) console.log(`resultado: ${t.resultado}`);
      if (t.resumo_agente) console.log(`\n${cor.negrito('Resumo do agente')}\n${t.resumo_agente}`);
      console.log(`\n${cor.negrito('Histórico')}`);
      for (const m of ctx.repos.mensagens.listar(t.id)) {
        if (m.tipo === 'resumo') continue;
        console.log(`${cor.fraco(m.criado_em.slice(0, 19))} ${m.tipo}${m.tipo === 'complemento' && !m.entregue ? ' (na fila)' : ''}: ${m.conteudo.split('\n')[0]}`);
      }
    }),
  );

programa
  .command('brief <id>')
  .description('mostra o brief técnico da tarefa')
  .action((id: string) => comContexto(async (ctx) => console.log(obter(ctx, id).brief)));

programa
  .command('diff <id>')
  .description('diff da branch da tarefa contra a branch base')
  .action((id: string) =>
    comContexto(async (ctx) => {
      const t = obter(ctx, id);
      const r = await git(t.repo_dir, ['diff', '--stat', '-p', `${t.branch_base}...${t.branch_tarefa}`]);
      process.stdout.write(r.stdout || 'Sem diferenças.\n');
    }),
  );

programa
  .command('logs <id>')
  .description('eventos do agente de uma tarefa')
  .option('-f, --seguir', 'continua mostrando novos eventos até a tarefa parar')
  .option('-n, --ultimas <n>', 'mostra só as últimas N linhas', (v) => Number(v))
  .action(async (id: string, o: { seguir?: boolean; ultimas?: number }) => {
    const paths = appPaths();
    const n = Number(id.replace(/^#/, ''));
    for (const l of new LogTarefas(path.join(paths.state, 'tarefas')).ler(n, o.ultimas)) mostrarLinha(l);
    if (o.seguir) await comDaemon((c) => acompanhar(c, n));
  });

programa
  .command('cancel <id>')
  .alias('cancelar')
  .description('cancela uma tarefa (interrompe o agente; o worktree é preservado)')
  .action((id: string) =>
    comDaemon(async (c) => {
      const t = await c.chamar<Tarefa>('cancelar', { taskId: num(id) });
      console.log(`Tarefa #${t.id} cancelada. Worktree preservado em ${t.worktree_dir}.`);
    }),
  );

programa
  .command('continuar <id> [texto...]')
  .description('retoma o agente de uma tarefa, opcionalmente com um complemento')
  .option('-w, --esperar', 'acompanha até terminar')
  .action((id: string, texto: string[], o: { esperar?: boolean }) =>
    comDaemon(async (c) => {
      const t = texto.length
        ? await c.chamar<Tarefa>('complementar', { taskId: num(id), texto: texto.join(' ') })
        : await c.chamar<Tarefa>('retomar', { taskId: num(id) });
      console.log(`Tarefa #${t.id} na fila (${t.status}).`);
      if (o.esperar) await acompanhar(c, t.id);
    }),
  );

programa
  .command('confirmar [id]')
  .description('responde confirmações de comandos pedidas pelos agentes')
  .option('-n, --negar', 'nega em vez de permitir (com id)')
  .action((id: string | undefined, o: { negar?: boolean }) =>
    comDaemon(async (c) => {
      if (id) {
        await c.chamar('confirmar', { id, permitir: !o.negar });
        return console.log(`Confirmação ${id}: ${o.negar ? 'negada' : 'permitida'}.`);
      }
      const pend = await c.chamar<ConfirmacaoPendente[]>('confirmacoes');
      if (!pend.length) return console.log('Nenhuma confirmação pendente.');
      for (const x of pend) await perguntarConfirmacao(c, x);
    }),
  );

programa
  .command('integrar [ids...]')
  .description('integra tarefas prontas numa branch de integração (análise, merges, ajustes e testes)')
  .option('-p, --prontas', 'todas as tarefas prontas do repositório atual (padrão sem ids)')
  .option('-w, --esperar', 'acompanha até terminar e mostra o resumo')
  .action((ids: string[], o: { prontas?: boolean; esperar?: boolean }) =>
    comDaemon(async (c) => {
      const r = await c.chamar<{ integracao: Integracao; analise: string }>('integrar', {
        ...(ids.length && !o.prontas ? { taskIds: ids.map(num) } : {}),
        cwd: process.cwd(),
      });
      console.log(`${cor.verde('✓')} Integração #${r.integracao.id} iniciada em ${cor.negrito(r.integracao.branch_integracao)}\n`);
      console.log(r.analise);
      if (o.esperar) await acompanharIntegracao(c, r.integracao.id);
      else console.log(cor.fraco(`\nacompanhe: yy integracao ${r.integracao.id} -f · aprove: yy aprovar ${r.integracao.id}`));
    }),
  );

programa
  .command('integracao [id]')
  .description('mostra o resumo e os eventos de uma integração')
  .option('-f, --seguir', 'acompanha até terminar')
  .action((id: string | undefined, o: { seguir?: boolean }) =>
    comDaemon(async (c) => {
      const r = await c.chamar<{ integracao: Integracao; logs: LinhaLog[] }>('obter_integracao', id ? { id: num(id) } : {});
      for (const l of r.logs) mostrarLinha(l);
      if (o.seguir && r.integracao.status === 'em_andamento') await acompanharIntegracao(c, r.integracao.id);
      else mostrarIntegracao(r.integracao);
    }),
  );

programa
  .command('integracoes')
  .description('lista as integrações')
  .option('-a, --todas', 'inclui aprovadas e descartadas')
  .action((o: { todas?: boolean }) =>
    comContexto(async (ctx) => {
      const is = ctx.repos.integracoes.listar(o.todas ? {} : { status: ['em_andamento', 'aguardando_aprovacao', 'falhou'] });
      if (!is.length) return console.log('Nenhuma integração.');
      console.log(tabela(['#', 'status', 'branch', 'tarefas', 'culpado'], is.map((i) => [
        String(i.id), corStatusIntegracao(i.status), i.branch_integracao, (JSON.parse(i.tarefas_incluidas) as number[]).map((t) => `#${t}`).join(' '), i.culpado ?? '',
      ])));
    }),
  );

programa
  .command('aprovar [id]')
  .description('aprova a integração: avança a branch base por fast-forward e limpa as branches')
  .option('-s, --sim', 'não pede confirmação')
  .action((id: string | undefined, o: { sim?: boolean }) =>
    comDaemon(async (c) => {
      const { integracao: i } = await c.chamar<{ integracao: Integracao }>('obter_integracao', id ? { id: num(id) } : {});
      if (i.status !== 'aguardando_aprovacao') throw new Error(`Integração #${i.id} está ${i.status}`);
      if (i.resumo) console.log(i.resumo + '\n');
      if (!o.sim) {
        if (!process.stdin.isTTY) throw new Error('confirme com --sim fora de um terminal interativo');
        const ok = await p.confirm({ message: `Integrar ${i.branch_integracao} em ${i.branch_base}?`, initialValue: false });
        if (ok !== true) return console.log('Nada foi alterado.');
      }
      const ap = await c.chamar<Integracao>('aprovar', { id: i.id });
      console.log(`${cor.verde('✓')} ${ap.branch_base} avançou para ${ap.commit_final?.slice(0, 8)} (integração #${ap.id}).`);
    }),
  );

programa
  .command('descartar <id>')
  .description('descarta uma integração (as tarefas voltam a aguardar merge) ou, com --tarefa, remove worktree e branch de uma tarefa encerrada')
  .option('-t, --tarefa', 'o id é de uma tarefa')
  .action((id: string, o: { tarefa?: boolean }) =>
    comDaemon(async (c) => {
      if (o.tarefa) {
        const t = await c.chamar<Tarefa>('descartar_tarefa', { taskId: num(id) });
        return console.log(`Worktree e branch da tarefa #${t.id} removidos.`);
      }
      const i = await c.chamar<Integracao>('descartar', { id: num(id) });
      console.log(`Integração #${i.id} descartada; ${i.branch_base} não foi alterada.`);
    }),
  );

programa
  .command('custos')
  .description('custos estimados de uso dos modelos')
  .option('-p, --por <agrupamento>', 'dia | modelo | tarefa | integracao | papel (padrão: dia e modelo)')
  .option('-d, --desde <data>', 'a partir de AAAA-MM-DD (ou "7d", "30d")')
  .action((o: { por?: string; desde?: string }) =>
    comContexto(async (ctx) => {
      const desde = dataDesde(o.desde);
      if (!o.por) {
        const linhas = ctx.repos.uso.resumoPorDiaModelo().filter((l) => !desde || l.dia >= desde);
        if (!linhas.length) return console.log('Sem uso registrado.');
        console.log(tabela(['dia', 'modelo', 'entrada', 'saída', 'custo'], linhas.map((l) => [
          l.dia, l.modelo, String(l.entrada), String(l.saida), fmtCusto(l.custo),
        ])));
        return console.log(`total: ${fmtCusto(linhas.reduce((s, l) => s + l.custo, 0))}`);
      }
      const por = z.enum(['dia', 'modelo', 'tarefa', 'integracao', 'papel']).parse(o.por);
      const linhas = ctx.repos.uso.relatorio(por, desde);
      if (!linhas.length) return console.log('Sem uso registrado.');
      console.log(tabela([por, 'chamadas', 'entrada', 'saída', 'custo'], linhas.map((l) => [
        l.chave.slice(0, 60), String(l.chamadas), String(l.entrada), String(l.saida), fmtCusto(l.custo),
      ])));
      console.log(`total: ${fmtCusto(linhas.reduce((s, l) => s + l.custo, 0))}`);
    }),
  );

/** "7d" → data de 7 dias atrás; AAAA-MM-DD passa direto. */
function dataDesde(v?: string): string | undefined {
  if (!v) return undefined;
  const m = /^(\d+)d$/.exec(v);
  if (m) return new Date(Date.now() - Number(m[1]) * 86_400_000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('use AAAA-MM-DD ou Nd (ex.: 7d)');
  return v;
}

programa
  .command('memoria [busca...]')
  .description('memória do repositório compartilhada entre agentes e orquestrador (sem argumentos: lista)')
  .option('-a, --adicionar <texto>', 'adiciona uma nota ou convenção')
  .option('-t, --tipo <tipo>', 'tarefa | decisao | convencao | aprendizado | nota')
  .option('-f, --fixar <id>', 'fixa: entra sempre no contexto do orquestrador e dos agentes')
  .option('--desafixar <id>', 'desfaz o --fixar')
  .option('-r, --remover <id>', 'esquece um item')
  .action((busca: string[], o: { adicionar?: string; tipo?: string; fixar?: string; desafixar?: string; remover?: string }) =>
    comDaemon(async (c) => {
      const cwd = process.cwd();
      if (o.adicionar) {
        const m = await c.chamar<RegistroMemoria>('memoria', { acao: 'adicionar', cwd, texto: o.adicionar, ...(o.tipo ? { tipo: o.tipo } : {}) });
        return console.log(`${cor.verde('✓')} memória ${m.id} [${m.tipo}] gravada.`);
      }
      if (o.remover) return console.log((await c.chamar<boolean>('memoria', { acao: 'remover', cwd, id: num(o.remover) })) ? 'Esquecida.' : 'Nada removido.');
      if (o.fixar || o.desafixar) {
        const m = await c.chamar<RegistroMemoria>('memoria', { acao: o.fixar ? 'fixar' : 'desafixar', cwd, id: num((o.fixar ?? o.desafixar)!) });
        return console.log(`memória ${m.id} ${m.fixada ? 'fixada' : 'desafixada'}.`);
      }
      if (busca.length) {
        const itens = await c.chamar<ItemContexto[]>('memoria', { acao: 'buscar', cwd, texto: busca.join(' ') });
        if (!itens.length) return console.log('Nada relevante na memória.');
        return console.log(itens.map((i) => `${String(i.id).padStart(4)} [${i.tipo}] ${i.texto}${i.tarefa ? cor.fraco(` (${i.tarefa})`) : ''}`).join('\n'));
      }
      const ms = await c.chamar<RegistroMemoria[]>('memoria', { acao: 'listar', cwd, ...(o.tipo ? { tipo: o.tipo } : {}) });
      if (!ms.length) return console.log('Memória vazia: ela se forma conforme as tarefas terminam.');
      console.log(tabela(['id', 'tipo', '', 'conteúdo', 'usos'], ms.map((m) => [
        String(m.id), m.tipo, m.fixada ? '📌' : '', m.conteudo.slice(0, 90), String(m.usos),
      ])));
    }),
  );

programa
  .command('notificacoes [estado]')
  .description('liga ou desliga as notificações do sistema (on | off); sem argumento, mostra o estado')
  .action(async (estado?: string) => {
    const paths = appPaths();
    if (!estado) return console.log(`notificações: ${loadConfig(paths).notificacoes.ativas ? 'ligadas' : 'desligadas'}`);
    const ativas = z.enum(['on', 'off']).parse(estado) === 'on';
    const arquivo = definirNotificacoes(paths, ativas);
    const c = await conectarDaemon(paths);
    if (c) {
      try {
        await c.chamar('notificacoes', { ativas });
      } catch {
        console.log(cor.fraco('o daemon em execução é de uma versão anterior: vale a partir do próximo início (yy daemon stop).'));
      } finally {
        c.fechar();
      }
    }
    console.log(`notificações ${ativas ? 'ligadas' : 'desligadas'} (${arquivo}).`);
  });

programa
  .command('doctor')
  .description('verifica o ambiente: versões, Claude Code, chaves, endpoint local e daemon')
  .action(async () => {
    const paths = appPaths();
    const itens = await diagnosticar({
      config: loadConfig(paths),
      paths,
      daemonRodando: async () => {
        const c = await conectarDaemon(paths);
        c?.fechar();
        return !!c;
      },
    });
    const marca = { ok: cor.verde('✓'), aviso: cor.amarelo('!'), erro: cor.vermelho('✗') };
    for (const i of itens) console.log(`${marca[i.nivel]} ${i.nome.padEnd(18)} ${i.detalhe}`);
    if (itens.some((i) => i.nivel === 'erro')) process.exitCode = 1;
  });

programa
  .command('caminhos')
  .description('mostra onde ficam dados, configuração e logs')
  .action(() => console.log(JSON.stringify(appPaths(), null, 2)));

const daemon = programa.command('daemon').description('processo local que executa os agentes (inicia sozinho quando preciso)');
daemon.action(async () => {
  const ctx = criarContexto();
  const d = await iniciarDaemon(ctx, { aoParar: () => { ctx.db.close(); process.exit(0); } });
  console.log(`ybyra daemon (pid ${process.pid}) escutando em ${d.servidor.endereco.endereco}${d.servidor.endereco.porta ? `:${d.servidor.endereco.porta}` : ''}`);
  for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sinal, () => void d.parar());
});
daemon.command('start').description('inicia em segundo plano').action(async () => {
  const c = await garantirDaemon(appPaths());
  const r = await c.chamar<{ pid: number }>('ping');
  c.fechar();
  console.log(`daemon rodando (pid ${r.pid}).`);
});
daemon.command('stop').description('para o daemon (tarefas em andamento voltam para a fila)').action(async () => {
  const c = await conectarDaemon(appPaths());
  if (!c) return console.log('daemon não está rodando.');
  await c.chamar('parar');
  c.fechar();
  console.log('daemon parando.');
});
daemon.command('status').description('estado do daemon').action(async () => {
  const paths = appPaths();
  const c = await conectarDaemon(paths);
  if (!c) return console.log('daemon parado.');
  const r = await c.chamar<{ pid: number; emExecucao: number[] }>('ping');
  c.fechar();
  const e = lerEstado(paths);
  console.log(`daemon rodando · pid ${r.pid} · ${e?.endereco.tipo} · desde ${e?.iniciadoEm} · em execução: ${r.emExecucao.map((i) => `#${i}`).join(', ') || 'nenhuma'}`);
});

daemon
  .command('autostart')
  .description('inicia o daemon no login (systemd --user no Linux, chave Run do usuário no Windows)')
  .option('-r, --remover', 'desliga o início automático')
  .option('-s, --status', 'mostra o estado')
  .action(async (o: { remover?: boolean; status?: boolean }) => {
    if (o.status) return console.log(`autostart: ${await statusAutostart()}`);
    if (o.remover) return console.log(`autostart desligado: ${(await removerAutostart()).detalhe}`);
    // Windows: a chave Run abre console, então só dispara `daemon start` (que sobe o daemon escondido e sai).
    const { exe, args } = argvProprio(...(process.platform === 'win32' ? ['daemon', 'start'] : ['daemon']));
    const env: Record<string, string> = {};
    if (process.platform !== 'win32') {
      // O serviço não herda o shell: leva PATH (para achar o claude/git) e YBYRA_HOME.
      for (const k of ['PATH', 'YBYRA_HOME']) if (process.env[k]) env[k] = process.env[k]!;
    }
    const r = await instalarAutostart({ exe, args, env });
    console.log(`${cor.verde('✓')} autostart ligado via ${r.mecanismo}: ${r.detalhe}`);
    console.log(cor.fraco('Chaves de API não são copiadas para o serviço: use secrets.toml (permissão 600) se usar os executores por API.'));
  });

programa
  .command('mcp')
  .description('servidor MCP (stdio) para sessões do Claude Code')
  .action(async () => {
    await rodarServidorMcp({ paths: appPaths(), dirProjeto: process.env['CLAUDE_PROJECT_DIR'] ?? process.cwd() });
  });

const hook = programa.command('hook', { hidden: true });
hook.command('pre-tool').action(async () => {
  process.stdout.write((await hookPreTool(await lerStdin())) + '\n');
});
hook.command('session-start').action(async () => {
  // Nunca quebra a sessão do Claude Code: sem contexto em caso de erro.
  try {
    const ev = JSON.parse((await lerStdin()) || '{}') as { cwd?: string };
    const dir = process.env['CLAUDE_PROJECT_DIR'] ?? ev.cwd ?? process.cwd();
    await comContexto(async (ctx) => {
      const texto = await contextoSessao(ctx, dir);
      if (texto) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: texto } }) + '\n');
    });
  } catch {
    /* silencioso */
  }
});

/* ------------------------------------------------------------------ */

async function comContexto(fn: (ctx: Contexto) => Promise<void>): Promise<void> {
  const ctx = criarContexto();
  try {
    await fn(ctx);
  } finally {
    ctx.db.close();
  }
}

async function comDaemon(fn: (c: ClienteRpc) => Promise<void>): Promise<void> {
  const c = await garantirDaemon(appPaths());
  try {
    await fn(c);
  } finally {
    c.fechar();
  }
}

const num = (id: string) => Number(id.replace(/^#/, ''));

function obter(ctx: Contexto, id: string): Tarefa {
  const t = ctx.repos.tarefas.obter(num(id));
  if (!t) throw new Error(`Tarefa ${id} não existe`);
  return t;
}










programa.parseAsync(process.argv).catch((e: Error) => {
  console.error(cor.vermelho(`erro: ${e.message}`));
  process.exitCode = 1;
});
