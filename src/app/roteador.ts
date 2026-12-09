import { z } from 'zod';
import { IntencaoSchema, type Intencao } from '../domain/intencoes.js';
import type { Tarefa, Uso } from '../domain/tipos.js';
import type { ModelProvider } from '../ports/provider.js';
import { prompt } from '../prompts/index.js';
import type { ItemContexto } from './memoria.js';

export interface ResumoTarefaAberta {
  id: number;
  status: string;
  resumo: string;
  /** Arquivos que a tarefa está alterando agora. */
  arquivos?: string[];
}

/** Do brief renderizado, só o objetivo (o resto é igual para todas as tarefas). */
export function objetivo(brief: string): string {
  const m = /## Objetivo\n([\s\S]*?)(\n## |$)/.exec(brief);
  return (m?.[1] ?? brief).replace(/\s+/g, ' ').trim();
}

export function resumirAbertas(tarefas: Tarefa[], arquivos: Map<number, string[]> = new Map()): ResumoTarefaAberta[] {
  return tarefas.map((t) => {
    const a = arquivos.get(t.id);
    return {
      id: t.id,
      status: t.status,
      resumo: `${t.titulo} — ${objetivo(t.brief)}`.slice(0, 240),
      ...(a?.length ? { arquivos: a.slice(0, 15) } : {}),
    };
  });
}

/** Extrai o primeiro objeto JSON de um texto (tolera cercas de código e texto ao redor). */
export function extrairJson(texto: string): unknown {
  const semCerca = texto.replace(/```(?:json)?/gi, '').trim();
  try {
    return JSON.parse(semCerca);
  } catch {
    const ini = semCerca.indexOf('{');
    const fim = semCerca.lastIndexOf('}');
    if (ini >= 0 && fim > ini) return JSON.parse(semCerca.slice(ini, fim + 1));
    throw new SyntaxError('nenhum JSON na resposta');
  }
}

/** Schema "achatado" para provedores com saída estruturada (uniões discriminadas são mal suportadas). */
export const SCHEMA_JSON_ROTEADOR: Record<string, unknown> = {
  type: 'object',
  properties: {
    tipo: { type: 'string', enum: ['nova_tarefa', 'continuar', 'status', 'cancelar', 'integrar', 'conversa', 'esclarecer'] },
    titulo: { type: 'string' },
    brief: { type: 'string' },
    complexidade: { type: 'string', enum: ['baixa', 'media', 'alta'] },
    repo_dir: { type: 'string' },
    taskId: { type: 'integer' },
    taskIds: { type: 'array', items: { type: 'integer' } },
    relacionadas: { type: 'array', items: { type: 'integer' } },
    complemento: { type: 'string' },
    resposta: { type: 'string' },
    pergunta: { type: 'string' },
  },
  required: ['tipo'],
};

export interface OpcoesRoteador {
  provider: ModelProvider;
  modelo: string;
  onUso?: ((u: Uso) => void) | undefined;
  signal?: AbortSignal | undefined;
}

/** Remove nulos/strings vazias que alguns modelos preenchem em campos opcionais. */
function normalizar(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== ''));
}

export async function rotear(mensagem: string, abertas: ResumoTarefaAberta[], o: OpcoesRoteador, memoria: ItemContexto[] = []): Promise<Intencao> {
  const entrada = JSON.stringify({ tarefas_abertas: abertas, ...(memoria.length ? { memoria_projeto: memoria } : {}), mensagem }, null, 2);
  let tentativa = entrada;
  let ultimoErro = '';
  for (let i = 0; i < 2; i++) {
    const r = await o.provider.completar({
      modelo: o.modelo,
      sistema: prompt('roteador'),
      mensagem: tentativa,
      jsonSchema: SCHEMA_JSON_ROTEADOR,
      signal: o.signal,
    });
    o.onUso?.(r.uso);
    try {
      const parsed = IntencaoSchema.parse(normalizar(extrairJson(r.texto)));
      return validarReferencias(parsed, abertas);
    } catch (e) {
      ultimoErro = e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message;
      tentativa = `${entrada}\n\nSua resposta anterior era inválida (${ultimoErro}). Responda somente com o JSON correto.`;
    }
  }
  return { tipo: 'esclarecer', pergunta: 'Não consegui entender o pedido. Pode reformular com mais detalhes?' };
}

/** Uma referência a tarefa inexistente vira pedido de esclarecimento. */
function validarReferencias(i: Intencao, abertas: ResumoTarefaAberta[]): Intencao {
  const ids = new Set(abertas.map((a) => a.id));
  if ((i.tipo === 'continuar' || i.tipo === 'cancelar') && !ids.has(i.taskId)) {
    return { tipo: 'esclarecer', pergunta: `Não há tarefa aberta #${i.taskId}. A qual tarefa você se refere?` };
  }
  return i;
}
