import crypto from 'node:crypto';
import type { Barramento } from './eventos.js';
import type { Notifier } from '../ports/notifier.js';
import type { Confirmador } from '../ports/executor.js';

export interface ConfirmacaoPendente {
  id: string;
  taskId: number;
  comando: string;
  motivo: string;
  criadoEm: string;
}

/**
 * Confirmações de comandos perigosos pedidas pelos agentes enquanto rodam no daemon.
 * Qualquer cliente (CLI, sessão do Claude Code via MCP) pode responder; sem resposta no prazo, nega.
 */
export class CentralConfirmacoes {
  private readonly pendentes = new Map<string, { p: ConfirmacaoPendente; resolver: (ok: boolean) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly bus: Barramento, private readonly notifier: Notifier, private readonly prazoMs = 15 * 60_000) {}

  readonly pedir: Confirmador = ({ comando, motivo, taskId }) =>
    new Promise<boolean>((resolver) => {
      const id = crypto.randomBytes(4).toString('hex');
      const p: ConfirmacaoPendente = { id, taskId, comando, motivo, criadoEm: new Date().toISOString() };
      const timer = setTimeout(() => this.finalizar(id, false, 'prazo esgotado'), this.prazoMs);
      timer.unref();
      this.pendentes.set(id, { p, resolver, timer });
      this.bus.emitir('confirmacao.pedida', { id, taskId, comando, motivo });
      void this.notifier.notificar({ titulo: `ybyra #${taskId} pede confirmação`, corpo: `${comando}\n(${motivo}) — responda com: yy confirmar ${id}`, urgente: true });
    });

  responder(id: string, permitir: boolean, por = 'cli'): boolean {
    return this.finalizar(id, permitir, por);
  }

  listar(taskId?: number): ConfirmacaoPendente[] {
    return [...this.pendentes.values()].map((x) => x.p).filter((p) => taskId === undefined || p.taskId === taskId);
  }

  /** Nega tudo que estiver pendente de uma tarefa (ex.: cancelada). */
  negarDaTarefa(taskId: number): void {
    for (const p of this.listar(taskId)) this.finalizar(p.id, false, 'tarefa encerrada');
  }

  private finalizar(id: string, permitir: boolean, por: string): boolean {
    const x = this.pendentes.get(id);
    if (!x) return false;
    clearTimeout(x.timer);
    this.pendentes.delete(id);
    this.bus.emitir('confirmacao.respondida', { id, taskId: x.p.taskId, permitir, por });
    x.resolver(permitir);
    return true;
  }
}
