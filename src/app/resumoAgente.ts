import { z } from 'zod';
import type { ResumoAgente } from '../ports/executor.js';
import { extrairJson } from './roteador.js';

export const ResumoAgenteSchema = z.object({
  concluida: z.boolean(),
  resumo: z.string(),
  arquivos: z.array(z.string()).default([]),
  decisoes: z.array(z.string()).default([]),
  riscos: z.array(z.string()).default([]),
  testes: z
    .object({
      executados: z.boolean(),
      passaram: z.boolean(),
      comando: z.string().default(''),
      saida_resumida: z.string().default(''),
    })
    .default({ executados: false, passaram: false, comando: '', saida_resumida: '' }),
  mensagem_commit: z.string().default(''),
  pergunta: z.string().optional(),
  /** Convenções/fatos do projeto úteis para as próximas tarefas (vão para a memória compartilhada). */
  aprendizados: z.array(z.string()).optional(),
  /** Integração: tarefas devolvidas ao agente original, com instruções. */
  devolver: z.array(z.object({ taskId: z.number().int(), instrucoes: z.string() })).optional(),
  /** Integração: cada tarefa ainda cumpre seu critério de conclusão? */
  criterios: z.array(z.object({ taskId: z.number().int(), cumpre: z.boolean(), observacao: z.string().default('') })).optional(),
});

/** draft-07 sem $schema: aceito pelo Claude Code, pelo SDK e por endpoints OpenAI-compatíveis. */
export const SCHEMA_JSON_RESUMO = (() => {
  const { $schema: _, ...resto } = z.toJSONSchema(ResumoAgenteSchema, { io: 'input', target: 'draft-07' }) as Record<string, unknown>;
  return resto;
})();

export function parseResumo(v: unknown): ResumoAgente | null {
  try {
    const obj = typeof v === 'string' ? extrairJson(v) : v;
    const r = ResumoAgenteSchema.safeParse(obj);
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
