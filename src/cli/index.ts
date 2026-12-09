#!/usr/bin/env node
import { Command } from 'commander';
import * as p from '@clack/prompts';
import { criarContexto, type Contexto } from '../app/contexto.js';
import {
  processarMensagem, executarTarefa, recuperarOrfas, cancelarTarefa, criarTarefa, stackDaTarefa,
} from '../app/tarefas.js';
import { descreverStack } from '../app/stack.js';
import { hookPreTool } from './hook.js';
import { git } from '../infra/git/git.js';
import type { Confirmador, EventoAgente } from '../ports/executor.js';
import type { Tarefa } from '../domain/tipos.js';
import { lerStdin, fmtCusto, tabela, cor } from './saida.js';

const programa = new Command();
programa
  .name('ybyra')
  .description('Roteador local de tarefas: um agente dedicado por tarefa, cada um em sua branch e worktree.')
  .version('0.1.0')
  .argument('[pedido...]', 'pedido em linguagem natural')
  .option('-e, --executor <nome>', 'força o executor desta tarefa (claude-cli | sdk | nativo)')
  .option('-C, --dir <dir>', 'diretório do repositório (padrão: diretório atual)')
  .action(async (partes: string[], opts: { executor?: string; dir?: string }) => {
    const pedido = partes.join(' ').trim();
    if (!pedido) {
      programa.outputHelp();
      console.log('\nO modo interativo chega na fase 4.');
      return;
    }
    await comContexto((ctx) => enviar(ctx, pedido, opts.dir ?? process.cwd(), opts.executor));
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
        String(t.id), corStatus(t.status), t.titulo.slice(0, 50), t.branch_tarefa ?? '-', fmtCusto(t.custo_estimado),
      ])));
    }),
  );

programa
  .command('show <id>')
  .description('detalhes de uma tarefa')
  .action((id: string) =>
    comContexto(async (ctx) => {
      const t = obter(ctx, id);
      console.log(`${cor.negrito(`#${t.id} ${t.titulo}`)}  [${corStatus(t.status)}]`);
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
  .command('cancel <id>')
  .alias('cancelar')
  .description('cancela uma tarefa (o worktree é preservado)')
  .action((id: string) =>
    comContexto(async (ctx) => {
      const t = cancelarTarefa(ctx, obter(ctx, id).id);
      console.log(`Tarefa #${t.id} cancelada. Worktree preservado em ${t.worktree_dir}.`);
    }),
  );

programa
  .command('continuar <id>')
  .description('retoma o agente de uma tarefa (entrega os complementos na fila)')
  .action((id: string) => comContexto(async (ctx) => rodarAgente(ctx, obter(ctx, id))));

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
  .action(() => comContexto(async (ctx) => console.log(JSON.stringify(ctx.paths, null, 2))));

const hook = programa.command('hook', { hidden: true });
hook.command('pre-tool').action(async () => {
  process.stdout.write((await hookPreTool(await lerStdin())) + '\n');
});

/* ------------------------------------------------------------------ */

async function comContexto(fn: (ctx: Contexto) => Promise<void>): Promise<void> {
  const ctx = criarContexto();
  try {
    const orfas = recuperarOrfas(ctx);
    if (orfas.length) console.log(cor.amarelo(`Tarefas interrompidas marcadas como falhou: ${orfas.map((i) => `#${i}`).join(', ')} (worktrees preservados).`));
    await fn(ctx);
  } finally {
    ctx.db.close();
  }
}

function obter(ctx: Contexto, id: string): Tarefa {
  const t = ctx.repos.tarefas.obter(Number(id.replace(/^#/, '')));
  if (!t) throw new Error(`Tarefa ${id} não existe`);
  return t;
}

async function enviar(ctx: Contexto, pedido: string, cwd: string, executor?: string): Promise<void> {
  const s = process.stdout.isTTY ? p.spinner() : { start: (m: string) => console.log(cor.fraco(m)), stop: (m: string) => console.log(cor.fraco(m)) };
  s.start('Interpretando o pedido');
  let r = await processarMensagem(ctx, pedido, cwd).catch((e: Error) => {
    s.stop('Falha no roteador');
    throw e;
  });
  s.stop('Pedido interpretado');

  if (r.tipo === 'tarefa_criada' && executor && executor !== r.tarefa.executor) {
    r = { ...r, tarefa: ctx.repos.tarefas.atualizar(r.tarefa.id, { executor }) };
  }
  switch (r.tipo) {
    case 'texto':
      console.log(r.pergunta ? cor.amarelo(`? ${r.texto}`) : r.texto);
      return;
    case 'integrar':
      console.log(r.mensagem);
      return;
    case 'status':
      if (!r.tarefas.length) return console.log('Nenhuma tarefa aberta.');
      for (const t of r.tarefas) console.log(`#${t.id} [${corStatus(t.status)}] ${t.titulo}${t.resultado ? ` — ${t.resultado}` : ''}`);
      return;
    case 'cancelada':
      console.log(`Tarefa #${r.tarefa.id} cancelada.`);
      return;
    case 'complemento': {
      const t = r.tarefa;
      console.log(`Complemento adicionado à tarefa #${t.id} (${t.titulo}).`);
      if (t.status === 'ativa') return console.log('O agente está rodando; o complemento será entregue na próxima etapa.');
      if (t.status === 'em_integracao') return console.log('A tarefa está em integração; o complemento fica na fila.');
      await rodarAgente(ctx, t);
      return;
    }
    case 'tarefa_criada': {
      const t = r.tarefa;
      console.log(`${cor.verde('✓')} Tarefa #${t.id} criada: ${cor.negrito(t.titulo)}`);
      console.log(`  branch ${t.branch_tarefa} (base ${t.branch_base}) · stack: ${descreverStack(stackDaTarefa(t))}`);
      console.log(`  executor ${t.executor} · modelo ${t.modelo} · worktree ${t.worktree_dir}`);
      await rodarAgente(ctx, t);
      return;
    }
  }
}

async function rodarAgente(ctx: Contexto, t: Tarefa): Promise<void> {
  const controle = new AbortController();
  const aoInterromper = () => {
    console.log(cor.amarelo('\nInterrompendo o agente...'));
    controle.abort();
  };
  process.once('SIGINT', aoInterromper);
  console.log(cor.fraco(`  agente da tarefa #${t.id} trabalhando (Ctrl+C interrompe)\n`));
  try {
    const final = await executarTarefa(ctx, t.id, { confirmar: confirmarNoTerminal, onEvento: mostrarEvento, signal: controle.signal });
    console.log();
    if (final.status === 'aguardando_merge') {
      console.log(`${cor.verde('✓')} Tarefa #${final.id} pronta para integração (${final.branch_tarefa}).`);
      if (final.resumo_agente) console.log(`\n${final.resumo_agente}`);
      console.log(cor.fraco(`\nRevise com: ybyra diff ${final.id}`));
    } else if (final.status === 'pendente') {
      console.log(cor.amarelo(`? ${final.resultado}`));
      console.log(cor.fraco(`Responda com: ybyra "sua resposta sobre a tarefa #${final.id}"`));
    } else {
      console.log(cor.vermelho(`✗ Tarefa #${final.id}: ${final.status} — ${final.resultado ?? ''}`));
    }
  } finally {
    process.off('SIGINT', aoInterromper);
  }
}

const confirmarNoTerminal: Confirmador = async ({ comando, motivo, taskId }) => {
  if (!process.stdin.isTTY) return false;
  const r = await p.confirm({ message: `Tarefa #${taskId} quer executar:\n  ${comando}\n  motivo: ${motivo}\nPermitir?`, initialValue: false });
  return r === true;
};

function mostrarEvento(e: EventoAgente): void {
  const linha = e.conteudo.split('\n')[0]!.slice(0, 160);
  if (e.tipo === 'ferramenta') console.log(cor.fraco(`  › ${linha}`));
  else if (e.tipo === 'aviso' || e.tipo === 'bloqueio') console.log(cor.amarelo(`  ! ${linha}`));
  else console.log(`  ${linha}`);
}

function corStatus(s: string): string {
  if (s === 'aguardando_merge' || s === 'concluida') return cor.verde(s);
  if (s === 'falhou') return cor.vermelho(s);
  if (s === 'ativa') return cor.ciano(s);
  return cor.amarelo(s);
}

export { criarTarefa };

programa.parseAsync(process.argv).catch((e: Error) => {
  console.error(cor.vermelho(`erro: ${e.message}`));
  process.exitCode = 1;
});
