import type { Uso } from '../domain/tipos.js';

export interface PedidoModelo {
  modelo: string;
  sistema: string;
  mensagem: string;
  /** JSON Schema da resposta esperada (usado quando o provedor suporta saída estruturada). */
  jsonSchema?: Record<string, unknown> | undefined;
  signal?: AbortSignal | undefined;
}

export interface RespostaModelo {
  /** Texto bruto (ou JSON serializado quando houve saída estruturada). */
  texto: string;
  uso: Uso;
}

/** Porta para chamadas simples de modelo (roteador, análises). */
export interface ModelProvider {
  readonly nome: string;
  completar(p: PedidoModelo): Promise<RespostaModelo>;
}
