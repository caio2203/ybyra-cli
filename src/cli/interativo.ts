import readline from 'node:readline';
import path from 'node:path';
import type { ClienteRpc } from '../infra/rpc.js';
import type { ResultadoMensagem } from '../app/tarefas.js';
import type { ConfirmacaoPendente } from '../app/confirmacoes.js';
import type { MapaEventos } from '../app/eventos.js';
import type { LinhaLog } from '../app/logTarefas.js';
import type { Integracao, Tarefa } from '../domain/tipos.js';
import { mostrarResultado, mostrarLinha, corStatus, mostrarIntegracao } from './apresentacao.js';
import { cor, fmtCusto, tabela } from './saida.js';
import { git } from '../infra/git/git.js';

const AJUDA = `Escreva um pedido em linguagem natural, ou use:
  /ls              tarefas abertas          /show <id>        detalhes de uma tarefa
  /logs <id>       últimos eventos          /diff <id>        diff contra a base
  /cancelar <id>   cancela uma tarefa       /confirmar        confirmações pendentes
  /integrar [ids]  integra as prontas       /aprovar [id]     aprova a integração
  /integracao [id] resumo da integração     /custos           custos por dia e modelo
  /nova <pedido>   cria tarefa mesmo parecida com uma aberta
  /memoria [busca] memória do repositório   /lembrar <texto>  grava uma convenção
  /detalhes        liga/desliga eventos dos agentes          /sair (ou Ctrl+D)`;

export interface OpcoesInterativo {
  cliente: ClienteRpc;
  cwd: string;
  entrada?: NodeJS.ReadableStream;
  saida?: NodeJS.WritableStream;
}

/** Modo interativo: pedidos em linguagem natural + eventos ao vivo + confirmações no próprio prompt. */
export async function modoInterativo(o: OpcoesInterativo): Promise<void> {
  const c = o.cliente;
  const saida = o.saida ?? process.stdout;
  const rl = readline.createInterface({ input: o.entrada ?? process.stdin, output: saida, prompt: cor.ciano('yy› '), terminal: (saida as NodeJS.WriteStream).isTTY ?? false });
  // O iterador nasce já aqui: linhas que chegam antes do laço (ex.: colagem, stdin redirecionado) não se perdem.
  const linhas = rl[Symbol.asyncIterator]();
  const fila: ConfirmacaoPendente[] = [];
  let detalhes = false;
  let ocupado = false;

  /** Imprime acima do prompt sem atrapalhar o que está sendo digitado. */
  const imprimir = (fn: () => void) => {
    if ((saida as NodeJS.WriteStream).isTTY) {
      readline.clearLine(saida, 0);
      readline.cursorTo(saida, 0);
    }
    fn();
    if (!ocupado) promptAtual();
  };
  const promptAtual = () => {
    const x = fila[0];
    if (x) {
      rl.setPrompt(cor.amarelo(`! #${x.taskId} quer executar: ${x.comando}\n  (${x.motivo}) Permitir? [s/N] `));
    } else rl.setPrompt(cor.ciano('yy› '));
    rl.prompt(true);
  };

  c.aoEvento((nome, dados) => {
    if (nome === 'confirmacao.pedida') {
      fila.push(dados as ConfirmacaoPendente);
      imprimir(() => {});
    } else if (nome === 'confirmacao.respondida') {
      const d = dados as MapaEventos['confirmacao.respondida'];
      const i = fila.findIndex((x) => x.id === d.id);
      if (i >= 0) {
        fila.splice(i, 1);
        imprimir(() => console.log(cor.fraco(`  confirmação ${d.id} respondida em outro lugar (${d.permitir ? 'permitida' : 'negada'})`)));
      }
    } else if (nome === 'tarefa.status') {
      const d = dados as MapaEventos['tarefa.status'];
      imprimir(() => mostrarLinha({ em: new Date().toISOString(), tipo: 'status', texto: `#${d.taskId}: ${d.de} → ${d.para}${d.motivo ? ` (${d.motivo})` : ''}` }));
    } else if (nome === 'integracao.status') {
      const d = dados as MapaEventos['integracao.status'];
      imprimir(() => mostrarLinha({ em: new Date().toISOString(), tipo: 'status', texto: `integração #${d.integracaoId}: ${d.status}${d.etapa ? ` — ${d.etapa}` : ''}` }));
    } else if (detalhes && (nome === 'agente.evento' || nome === 'integracao.evento')) {
      const d = dados as MapaEventos['agente.evento'] & MapaEventos['integracao.evento'];
      const quem = d.taskId ? `#${d.taskId}` : `int#${d.integracaoId}`;
      imprimir(() => mostrarLinha({ em: new Date().toISOString(), tipo: d.evento.tipo, texto: `${quem} ${d.evento.conteudo}` }));
    }
  });
  await c.chamar('assinar', {});
  for (const x of await c.chamar<ConfirmacaoPendente[]>('confirmacoes')) fila.push(x);

  console.log(cor.negrito('ybyra · modo interativo') + cor.fraco(`  (${path.basename(o.cwd)} · /ajuda para comandos)`));
  promptAtual();

  const num = (s?: string) => {
    const n = Number((s ?? '').replace(/^#/, ''));
    if (!Number.isInteger(n) || n <= 0) throw new Error('informe o id');
    return n;
  };

  const comando = async (linha: string): Promise<boolean> => {
    const [cmd, ...args] = linha.slice(1).split(/\s+/);
    switch (cmd) {
      case 'sair':
      case 'q':
        return false;
      case 'ajuda':
      case '?':
        console.log(AJUDA);
        break;
      case 'detalhes':
        detalhes = !detalhes;
        console.log(`eventos dos agentes: ${detalhes ? 'ligados' : 'desligados'}`);
        break;
      case 'ls': {
        const ts = await c.chamar<Tarefa[]>('listar', { todas: args[0] === '-a' });
        console.log(ts.length ? tabela(['#', 'status', 'título', 'custo'], ts.map((t) => [String(t.id), corStatus(t), t.titulo.slice(0, 50), fmtCusto(t.custo_estimado)])) : 'Nenhuma tarefa aberta.');
        break;
      }
      case 'show': {
        const { tarefa: t } = await c.chamar<{ tarefa: Tarefa }>('obter', { taskId: num(args[0]) });
        console.log(`${cor.negrito(`#${t.id} ${t.titulo}`)} [${corStatus(t)}] ${t.branch_tarefa ?? ''}`);
        if (t.resultado) console.log(`resultado: ${t.resultado}`);
        if (t.resumo_agente) console.log(t.resumo_agente);
        break;
      }
      case 'logs':
        for (const l of await c.chamar<LinhaLog[]>('logs', { taskId: num(args[0]), ultimas: 20 })) mostrarLinha(l);
        break;
      case 'diff': {
        const { tarefa: t } = await c.chamar<{ tarefa: Tarefa }>('obter', { taskId: num(args[0]) });
        console.log((await git(t.repo_dir, ['diff', '--stat', `${t.branch_base}...${t.branch_tarefa}`])).stdout || 'Sem diferenças.');
        break;
      }
      case 'cancelar':
        console.log(`Tarefa #${(await c.chamar<Tarefa>('cancelar', { taskId: num(args[0]) })).id} cancelada.`);
        break;
      case 'confirmar':
        console.log(fila.length ? `${fila.length} confirmação(ões) pendente(s): responda no prompt.` : 'Nenhuma confirmação pendente.');
        break;
      case 'integrar': {
        const r = await c.chamar<{ integracao: Integracao; analise: string }>('integrar', { ...(args.length ? { taskIds: args.map(num) } : {}), cwd: o.cwd });
        console.log(`Integração #${r.integracao.id} iniciada.\n${r.analise}`);
        break;
      }
      case 'integracao': {
        const r = await c.chamar<{ integracao: Integracao }>('obter_integracao', args[0] ? { id: num(args[0]) } : {});
        mostrarIntegracao(r.integracao);
        break;
      }
      case 'aprovar': {
        const ap = await c.chamar<Integracao>('aprovar', args[0] ? { id: num(args[0]) } : { repoDir: o.cwd });
        console.log(`${cor.verde('✓')} ${ap.branch_base} avançou para ${ap.commit_final?.slice(0, 8)}.`);
        break;
      }
      case 'memoria': {
        const busca = args.join(' ');
        if (busca) {
          const itens = await c.chamar<Array<{ id: number; tipo: string; texto: string; tarefa?: string }>>('memoria', { acao: 'buscar', cwd: o.cwd, texto: busca });
          console.log(itens.length ? itens.map((i) => `${i.id} [${i.tipo}] ${i.texto}${i.tarefa ? ` (${i.tarefa})` : ''}`).join('\n') : 'Nada relevante.');
        } else {
          const ms = await c.chamar<Array<{ id: number; tipo: string; conteudo: string; fixada: number }>>('memoria', { acao: 'listar', cwd: o.cwd });
          console.log(ms.length ? ms.slice(-20).map((m) => `${m.id} [${m.tipo}]${m.fixada ? ' 📌' : ''} ${m.conteudo}`).join('\n') : 'Memória vazia.');
        }
        break;
      }
      case 'lembrar':
        if (!args.length) throw new Error('use /lembrar <texto>');
        console.log(`memória ${(await c.chamar<{ id: number }>('memoria', { acao: 'adicionar', cwd: o.cwd, texto: args.join(' '), tipo: 'convencao' })).id} gravada.`);
        break;
      case 'custos': {
        const ls = await c.chamar<Array<{ dia: string; modelo: string; custo: number }>>('custos');
        console.log(ls.length ? tabela(['dia', 'modelo', 'custo'], ls.map((l) => [l.dia, l.modelo, fmtCusto(l.custo)])) : 'Sem uso registrado.');
        break;
      }
      default:
        console.log(`comando desconhecido: /${cmd} (veja /ajuda)`);
    }
    return true;
  };

  for (let r = await linhas.next(); !r.done; r = await linhas.next()) {
    const bruta = r.value;
    const linha = bruta.trim();
    ocupado = true;
    try {
      const x = fila[0];
      if (x) {
        const permitir = /^(s|sim|y|yes)$/i.test(linha);
        fila.shift();
        await c.chamar('confirmar', { id: x.id, permitir, por: 'interativo' }).catch(() => console.log(cor.fraco('(já respondida)')));
        console.log(permitir ? cor.verde('  permitido') : cor.amarelo('  negado'));
      } else if (!linha) {
        // nada
      } else if (/^\/nova\s+\S/.test(linha)) {
        mostrarResultado(await c.chamar<ResultadoMensagem>('mensagem', { texto: linha.replace(/^\/nova\s+/, ''), cwd: o.cwd, nova: true }));
      } else if (linha.startsWith('/')) {
        if (!(await comando(linha))) break;
      } else {
        const r = await c.chamar<ResultadoMensagem>('mensagem', { texto: linha, cwd: o.cwd });
        mostrarResultado(r);
      }
    } catch (e) {
      console.log(cor.vermelho(`erro: ${(e as Error).message}`));
    } finally {
      ocupado = false;
    }
    promptAtual();
  }
  rl.close();
}
