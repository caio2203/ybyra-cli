#!/usr/bin/env node
import path from 'node:path';
import { Command } from 'commander';
import * as p from '@clack/prompts';
import { criarContexto, type Contexto } from '../app/contexto.js';
import { stackDaTarefa, type ResultadoMensagem } from '../app/tarefas.js';
import { descreverStack } from '../app/stack.js';
import { LogTarefas, type LinhaLog } from '../app/logTarefas.js';
import type { ConfirmacaoPendente } from '../app/confirmacoes.js';
import type { MapaEventos } from '../app/eventos.js';
import { hookPreTool } from './hook.js';
import { rodarServidorMcp } from '../mcp/servidor.js';
import { contextoSessao } from '../mcp/sessao.js';
import { git } from '../infra/git/git.js';
import { appPaths } from '../infra/platform/paths.js';
import { garantirDaemon, conectarDaemon } from '../daemon/cliente.js';
import { iniciarDaemon } from '../daemon/daemon.js';
import { lerEstado } from '../daemon/estado.js';
import type { ClienteRpc } from '../infra/rpc.js';
import type { Integracao, Tarefa } from '../domain/tipos.js';
import { lerStdin, fmtCusto, tabela, cor } from './saida.js';

const programa = new Command();
programa
  .name('ybyra')
  .enablePositionalOptions()
  .description('Roteador local de tarefas: um agente dedicado por tarefa, cada um em sua branch e worktree.')
  .version('0.4.0')
  .argument('[pedido...]', 'pedido em linguagem natural')
  .option('-e, --executor <nome>', 'força o executor desta tarefa (claude-cli | sdk | nativo)')
  .option('-C, --dir <dir>', 'diretório do repositório (padrão: diretório atual)')
  .option('-w, --esperar', 'acompanha a tarefa até terminar, respondendo confirmações aqui')
  .action(async (partes: string[], opts: { executor?: string; dir?: string; esperar?: boolean }) => {
    const pedido = partes.join(' ').trim();
    if (!pedido) {
      programa.outputHelp();
      console.log('\nO modo interativo chega na fase 4.');
      return;
    }
    await comDaemon(async (c) => {
      const s = process.stdout.isTTY ? p.spinner() : { start: (m: string) => console.log(cor.fraco(m)), stop: (m: string) => console.log(cor.fraco(m)) };
      s.start('Interpretando o pedido');
      let r: ResultadoMensagem;
      try {
        r = await c.chamar<ResultadoMensagem>('mensagem', { texto: pedido, cwd: path.resolve(opts.dir ?? process.cwd()), ...(opts.executor ? { executor: opts.executor } : {}) });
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
  .description('custos por dia e por modelo')
  .action(() =>
    comContexto(async (ctx) => {
      const linhas = ctx.repos.uso.resumoPorDiaModelo();
      if (!linhas.length) return console.log('Sem uso registrado.');
      console.log(tabela(['dia', 'modelo', 'entrada', 'saída', 'custo'], linhas.map((l) => [
        l.dia, l.modelo, String(l.entrada), String(l.saida), fmtCusto(l.custo),
      ])));
      console.log(`total: ${fmtCusto(linhas.reduce((s, l) => s + l.custo, 0))}`);
    }),
  );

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

/** Mostra o resultado e devolve o id da tarefa afetada (se houver). */
function mostrarResultado(r: ResultadoMensagem): number | undefined {
  switch (r.tipo) {
    case 'texto':
      console.log(r.pergunta ? cor.amarelo(`? ${r.texto}`) : r.texto);
      return;
    case 'integrar':
      console.log(r.mensagem);
      if (r.integracaoId) console.log(cor.fraco(`acompanhe: yy integracao ${r.integracaoId} -f`));
      return;
    case 'status':
      if (!r.tarefas.length) console.log('Nenhuma tarefa aberta.');
      for (const t of r.tarefas) console.log(`#${t.id} [${corStatus(t)}] ${t.titulo}${t.resultado ? ` — ${t.resultado}` : ''}`);
      return;
    case 'cancelada':
      console.log(`Tarefa #${r.tarefa.id} cancelada.`);
      return;
    case 'complemento':
      console.log(`Complemento entregue à tarefa #${r.tarefa.id} (${r.tarefa.titulo}).`);
      console.log(cor.fraco(r.tarefa.status === 'ativa' ? 'O agente recebe na próxima etapa.' : 'A tarefa voltou para a fila.'));
      return r.tarefa.id;
    case 'tarefa_criada': {
      const t = r.tarefa;
      console.log(`${cor.verde('✓')} Tarefa #${t.id} criada: ${cor.negrito(t.titulo)}`);
      console.log(`  branch ${t.branch_tarefa} (base ${t.branch_base}) · stack: ${descreverStack(stackDaTarefa(t))}`);
      console.log(`  executor ${t.executor} · modelo ${t.modelo}`);
      console.log(cor.fraco(`  acompanhe: yy logs ${t.id} -f`));
      return t.id;
    }
  }
}

/** Segue os eventos de uma tarefa até ela parar, respondendo confirmações neste terminal. */
async function acompanhar(c: ClienteRpc, id: number): Promise<void> {
  const parada = (t: Tarefa) => !['ativa'].includes(t.status) && !(t.status === 'pendente' && t.na_fila);
  await new Promise<void>((resolve) => {
    let fila = Promise.resolve();
    const off = c.aoEvento((nome, dados) => {
      fila = fila.then(async () => {
        if (nome === 'agente.evento') {
          const d = dados as MapaEventos['agente.evento'];
          mostrarLinha({ em: new Date().toISOString(), tipo: d.evento.tipo, texto: d.evento.conteudo });
        } else if (nome === 'confirmacao.pedida') {
          await perguntarConfirmacao(c, dados as ConfirmacaoPendente);
        } else if (nome === 'tarefa.status') {
          const d = dados as MapaEventos['tarefa.status'];
          mostrarLinha({ em: new Date().toISOString(), tipo: 'status', texto: `${d.de} → ${d.para}${d.motivo ? ` (${d.motivo})` : ''}` });
          const { tarefa } = await c.chamar<{ tarefa: Tarefa }>('obter', { taskId: id });
          if (parada(tarefa)) {
            off();
            resumoFinal(tarefa);
            resolve();
          }
        }
      });
    });
    c.aoFechar(() => resolve());
    void (async () => {
      await c.chamar('assinar', { taskId: id });
      const { tarefa, confirmacoes } = await c.chamar<{ tarefa: Tarefa; confirmacoes: ConfirmacaoPendente[] }>('obter', { taskId: id });
      for (const x of confirmacoes) await perguntarConfirmacao(c, x);
      if (parada(tarefa)) {
        off();
        resumoFinal(tarefa);
        resolve();
      }
    })();
  });
}

async function acompanharIntegracao(c: ClienteRpc, id: number): Promise<void> {
  await new Promise<void>((resolve) => {
    let fila = Promise.resolve();
    const off = c.aoEvento((nome, dados) => {
      fila = fila.then(async () => {
        if (nome === 'integracao.evento') {
          const d = dados as MapaEventos['integracao.evento'];
          mostrarLinha({ em: new Date().toISOString(), tipo: d.evento.tipo, texto: d.evento.conteudo });
        } else if (nome === 'confirmacao.pedida') {
          await perguntarConfirmacao(c, dados as ConfirmacaoPendente);
        } else if (nome === 'integracao.status') {
          const d = dados as MapaEventos['integracao.status'];
          mostrarLinha({ em: new Date().toISOString(), tipo: 'status', texto: `${d.status}${d.etapa ? `: ${d.etapa}` : ''}` });
          if (d.status !== 'em_andamento') {
            off();
            const { integracao } = await c.chamar<{ integracao: Integracao }>('obter_integracao', { id });
            mostrarIntegracao(integracao);
            resolve();
          }
        }
      });
    });
    c.aoFechar(() => resolve());
    void (async () => {
      await c.chamar('assinar', {});
      const { integracao } = await c.chamar<{ integracao: Integracao }>('obter_integracao', { id });
      if (integracao.status !== 'em_andamento') {
        off();
        mostrarIntegracao(integracao);
        resolve();
      }
    })();
  });
}

function mostrarIntegracao(i: Integracao): void {
  console.log(`\n[${corStatusIntegracao(i.status)}]`);
  if (i.resumo) console.log(i.resumo);
  if (i.status === 'aguardando_aprovacao') console.log(cor.fraco(`\naprove com: yy aprovar ${i.id} · descarte com: yy descartar ${i.id}`));
}

function corStatusIntegracao(s: string): string {
  if (s === 'aprovada') return cor.verde(s);
  if (s === 'aguardando_aprovacao') return cor.ciano(s);
  if (s === 'falhou') return cor.vermelho(s);
  return cor.amarelo(s);
}

function resumoFinal(t: Tarefa): void {
  console.log();
  if (t.status === 'aguardando_merge') {
    console.log(`${cor.verde('✓')} Tarefa #${t.id} pronta para integração (${t.branch_tarefa}).`);
    if (t.resumo_agente) console.log(`\n${t.resumo_agente}`);
    console.log(cor.fraco(`\nRevise com: yy diff ${t.id}`));
  } else if (t.status === 'pendente') {
    console.log(cor.amarelo(`? ${t.resultado ?? 'aguardando você'}`));
    console.log(cor.fraco(`Responda com: yy continuar ${t.id} "sua resposta"`));
  } else {
    console.log(cor.vermelho(`✗ Tarefa #${t.id}: ${t.status}${t.resultado ? ` — ${t.resultado}` : ''}`));
  }
}

async function perguntarConfirmacao(c: ClienteRpc, x: ConfirmacaoPendente): Promise<void> {
  if (!process.stdin.isTTY) {
    console.log(cor.amarelo(`! confirmação pendente [${x.id}] #${x.taskId}: ${x.comando} (${x.motivo}) — responda com: yy confirmar ${x.id}`));
    return;
  }
  const r = await p.confirm({ message: `Tarefa #${x.taskId} quer executar:\n  ${x.comando}\n  motivo: ${x.motivo}\nPermitir?`, initialValue: false });
  await c.chamar('confirmar', { id: x.id, permitir: r === true }).catch(() => console.log(cor.fraco('(já respondida)')));
}

function mostrarLinha(l: LinhaLog): void {
  const hora = cor.fraco(l.em.slice(11, 19));
  const texto = l.texto.split('\n')[0]!.slice(0, 160);
  if (l.tipo === 'ferramenta') console.log(`${hora} ${cor.fraco(`› ${texto}`)}`);
  else if (['aviso', 'bloqueio', 'confirmacao'].includes(l.tipo)) console.log(`${hora} ${cor.amarelo(`! ${texto}`)}`);
  else if (l.tipo === 'status' || l.tipo === 'criada') console.log(`${hora} ${cor.ciano(texto)}`);
  else console.log(`${hora} ${texto}`);
}

function corStatus(t: Pick<Tarefa, 'status' | 'na_fila'>): string {
  const s = t.status === 'pendente' && t.na_fila ? 'na fila' : t.status;
  if (s === 'aguardando_merge' || s === 'concluida') return cor.verde(s);
  if (s === 'falhou') return cor.vermelho(s);
  if (s === 'ativa') return cor.ciano(s);
  return cor.amarelo(s);
}

programa.parseAsync(process.argv).catch((e: Error) => {
  console.error(cor.vermelho(`erro: ${e.message}`));
  process.exitCode = 1;
});
