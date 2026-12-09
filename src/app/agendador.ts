import type { Contexto } from './contexto.js';
import type { Confirmador } from '../ports/executor.js';
import type { Tarefa } from '../domain/tipos.js';
import { executarTarefa, mudarStatus } from './tarefas.js';

/**
 * Agenda a execução dos agentes respeitando `execucao.max_paralelo`.
 * Tarefas na fila ficam `pendente` (na_fila = 1) até haver vaga.
 */
export class Agendador {
  private readonly ativos = new Map<number, { controle: AbortController; promessa: Promise<void> }>();
  private parado = false;

  constructor(private readonly ctx: Contexto, private readonly confirmar: Confirmador) {}

  get emExecucao(): number[] {
    return [...this.ativos.keys()];
  }

  /** Põe a tarefa na fila (ou deixa o complemento para a próxima etapa, se já estiver rodando). */
  enfileirar(id: number): Tarefa {
    const t = this.ctx.repos.tarefas.obter(id);
    if (!t) throw new Error(`Tarefa #${id} não existe`);
    if (this.ativos.has(id) || t.status === 'em_integracao') return t;
    if (['concluida', 'cancelada'].includes(t.status)) throw new Error(`Tarefa #${id} está ${t.status}`);
    if (t.status !== 'pendente') mudarStatus(this.ctx, id, 'pendente', 'na fila');
    const atual = this.ctx.repos.tarefas.atualizar(id, { na_fila: 1 });
    this.tick();
    return atual;
  }

  /** Inicia tarefas da fila enquanto houver vaga. */
  tick(): void {
    if (this.parado) return;
    const max = this.ctx.config.execucao.max_paralelo;
    while (this.ativos.size < max) {
      const prox = this.ctx.db.get<{ id: number }>(
        `SELECT id FROM tasks WHERE status = 'pendente' AND na_fila = 1 ${this.ativos.size ? `AND id NOT IN (${[...this.ativos.keys()].join(',')})` : ''} ORDER BY id LIMIT 1`,
      );
      if (!prox) return;
      this.iniciar(prox.id);
    }
  }

  private iniciar(id: number): void {
    const controle = new AbortController();
    const promessa = executarTarefa(this.ctx, id, { confirmar: this.confirmar, signal: controle.signal })
      .then(() => undefined)
      .catch((e: Error) => this.ctx.log.error({ taskId: id, erro: e.message }, 'falha ao executar tarefa'))
      .finally(() => {
        this.ativos.delete(id);
        this.tick();
      });
    this.ativos.set(id, { controle, promessa });
  }

  cancelar(id: number): Tarefa {
    const t = this.ctx.repos.tarefas.obter(id);
    if (!t) throw new Error(`Tarefa #${id} não existe`);
    const cancelada = mudarStatus(this.ctx, id, 'cancelada', 'pedido do desenvolvedor');
    this.ctx.repos.tarefas.atualizar(id, { na_fila: 0 });
    this.ativos.get(id)?.controle.abort();
    return cancelada;
  }

  /** Espera todas as execuções em andamento terminarem (testes e desligamento). */
  async ocioso(): Promise<void> {
    while (this.ativos.size) await Promise.all([...this.ativos.values()].map((a) => a.promessa));
  }

  /** Interrompe os agentes; as tarefas interrompidas voltam para a fila e são retomadas no próximo início. */
  async parar(): Promise<void> {
    this.parado = true;
    const ids = [...this.ativos.keys()];
    for (const a of this.ativos.values()) a.controle.abort();
    await Promise.all([...this.ativos.values()].map((a) => a.promessa));
    for (const id of ids) {
      const t = this.ctx.repos.tarefas.obter(id);
      if (t?.status === 'ativa') {
        mudarStatus(this.ctx, id, 'pendente', 'daemon desligado');
        this.ctx.repos.tarefas.atualizar(id, { na_fila: 1 });
      }
    }
  }
}
