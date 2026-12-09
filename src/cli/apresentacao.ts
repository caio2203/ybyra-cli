import * as p from '@clack/prompts';
import type { ResultadoMensagem } from '../app/tarefas.js';
import { stackDaTarefa } from '../app/tarefas.js';
import { descreverStack } from '../app/stack.js';
import type { LinhaLog } from '../app/logTarefas.js';
import type { ConfirmacaoPendente } from '../app/confirmacoes.js';
import type { MapaEventos } from '../app/eventos.js';
import type { ClienteRpc } from '../infra/rpc.js';
import type { Integracao, Tarefa } from '../domain/tipos.js';
import { cor } from './saida.js';

/* Apresentação compartilhada entre os comandos e o modo interativo. */

/** Mostra o resultado e devolve o id da tarefa afetada (se houver). */
export function mostrarResultado(r: ResultadoMensagem): number | undefined {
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

export function resumoFinal(t: Tarefa): void {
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

export async function perguntarConfirmacao(c: ClienteRpc, x: ConfirmacaoPendente): Promise<void> {
  if (!process.stdin.isTTY) {
    console.log(cor.amarelo(`! confirmação pendente [${x.id}] #${x.taskId}: ${x.comando} (${x.motivo}) — responda com: yy confirmar ${x.id}`));
    return;
  }
  const r = await p.confirm({ message: `Tarefa #${x.taskId} quer executar:\n  ${x.comando}\n  motivo: ${x.motivo}\nPermitir?`, initialValue: false });
  await c.chamar('confirmar', { id: x.id, permitir: r === true }).catch(() => console.log(cor.fraco('(já respondida)')));
}

export function mostrarLinha(l: LinhaLog): void {
  const hora = cor.fraco(l.em.slice(11, 19));
  const texto = l.texto.split('\n')[0]!.slice(0, 160);
  if (l.tipo === 'ferramenta') console.log(`${hora} ${cor.fraco(`› ${texto}`)}`);
  else if (['aviso', 'bloqueio', 'confirmacao'].includes(l.tipo)) console.log(`${hora} ${cor.amarelo(`! ${texto}`)}`);
  else if (l.tipo === 'status' || l.tipo === 'criada') console.log(`${hora} ${cor.ciano(texto)}`);
  else console.log(`${hora} ${texto}`);
}

export function corStatus(t: Pick<Tarefa, 'status' | 'na_fila'>): string {
  const s = t.status === 'pendente' && t.na_fila ? 'na fila' : t.status;
  if (s === 'aguardando_merge' || s === 'concluida') return cor.verde(s);
  if (s === 'falhou') return cor.vermelho(s);
  if (s === 'ativa') return cor.ciano(s);
  return cor.amarelo(s);
}

export function mostrarIntegracao(i: Integracao): void {
  console.log(`\n[${corStatusIntegracao(i.status)}]`);
  if (i.resumo) console.log(i.resumo);
  if (i.status === 'aguardando_aprovacao') console.log(cor.fraco(`\naprove com: yy aprovar ${i.id} · descarte com: yy descartar ${i.id}`));
}

export function corStatusIntegracao(s: string): string {
  if (s === 'aprovada') return cor.verde(s);
  if (s === 'aguardando_aprovacao') return cor.ciano(s);
  if (s === 'falhou') return cor.vermelho(s);
  return cor.amarelo(s);
}

/** Segue os eventos de uma tarefa até ela parar, respondendo confirmações neste terminal. */
export async function acompanhar(c: ClienteRpc, id: number): Promise<void> {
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

export async function acompanharIntegracao(c: ClienteRpc, id: number): Promise<void> {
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
