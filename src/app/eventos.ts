import { EventEmitter } from 'node:events';
import type { StatusIntegracao, StatusTarefa, Uso } from '../domain/tipos.js';
import type { EventoAgente } from '../ports/executor.js';

/** Barramento tipado: banco, logs, notificações e (futuramente) daemon/TUI/MCP assinam aqui. */
export interface MapaEventos {
  'tarefa.criada': { taskId: number; titulo: string; branch: string };
  'tarefa.status': { taskId: number; de: StatusTarefa; para: StatusTarefa; motivo?: string | undefined };
  'agente.evento': { taskId: number; evento: EventoAgente };
  'agente.confirmacao': { taskId: number; comando: string; motivo: string };
  'uso.registrado': { taskId?: number | undefined; papel: string; uso: Uso; custo: number };
  'confirmacao.pedida': { id: string; taskId: number; comando: string; motivo: string };
  'confirmacao.respondida': { id: string; taskId: number; permitir: boolean; por: string };
  'integracao.status': { integracaoId: number; status: StatusIntegracao; etapa?: string | undefined; motivo?: string | undefined };
  'integracao.evento': { integracaoId: number; evento: EventoAgente };
}

export class Barramento {
  private readonly ee = new EventEmitter();
  emitir<K extends keyof MapaEventos>(nome: K, dados: MapaEventos[K]): void {
    this.ee.emit(nome, dados);
  }
  on<K extends keyof MapaEventos>(nome: K, fn: (d: MapaEventos[K]) => void): () => void {
    this.ee.on(nome, fn);
    return () => this.ee.off(nome, fn);
  }
}
