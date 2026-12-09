import { z } from 'zod';

const Complexidade = z.enum(['baixa', 'media', 'alta']);
export type Complexidade = z.infer<typeof Complexidade>;

export const ProvedorNome = z.enum(['claude-cli', 'anthropic', 'openai-compat', 'mock']);
export const ExecutorNome = z.enum(['claude-cli', 'sdk', 'nativo', 'mock']);

const Preco = z.object({ entrada: z.number().nonnegative(), saida: z.number().nonnegative() });

export const ConfigSchema = z.object({
  versao: z.literal(1).default(1),
  roteador: z
    .object({
      provedor: ProvedorNome.default('claude-cli'),
      modelo: z.string().default('claude-haiku-5-5'),
      /** Similaridade (0–1) a partir da qual um pedido novo é tratado como possível duplicata; 0 desliga. */
      limiar_duplicata: z.number().min(0).max(1).default(0.6),
    })
    .prefault({}),
  executor: z
    .object({
      padrao: ExecutorNome.default('claude-cli'),
      /** Sobrepõe o executor por complexidade (opcional). */
      por_complexidade: z.partialRecord(Complexidade, ExecutorNome).default({}),
      max_turnos: z.number().int().positive().default(80),
    })
    .prefault({}),
  modelos: z
    .record(Complexidade, z.string())
    .default({ baixa: 'claude-sonnet-5-5', media: 'claude-sonnet-5-5', alta: 'claude-opus-5-5' }),
  openai_compat: z
    .object({
      base_url: z.string().default('http://127.0.0.1:11434/v1'),
      modelo: z.string().default('qwen2.5-coder:14b'),
      api_key_env: z.string().default(''),
      /** Como pedir JSON: json_schema (Ollama ≥0.5, vLLM, LM Studio), json_object ou nenhuma. Cai para json_object se recusado. */
      saida_estruturada: z.enum(['json_schema', 'json_object', 'nenhuma']).default('json_schema'),
      timeout_s: z.number().int().positive().default(600),
      tentativas: z.number().int().min(0).max(5).default(2),
    })
    .prefault({}),
  git: z
    .object({
      prefixo_branch: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/).default('rt'),
      manter_branches: z.boolean().default(false),
    })
    .prefault({}),
  merge: z.object({ auto: z.boolean().default(false) }).prefault({}),
  integracao: z
    .object({
      modelo: z.string().default('claude-opus-5-5'),
      /** Executor da sessão de integração (padrão: executor.padrao). */
      executor: ExecutorNome.optional(),
      /** Tempo máximo de cada comando de verificação (build, lint, testes). */
      timeout_comando_s: z.number().int().positive().default(1200),
    })
    .prefault({}),
  /** Integração com sessões do Claude Code (plugin). */
  notificacoes: z.object({ ativas: z.boolean().default(true) }).prefault({}),
  memoria: z
    .object({
      /** Memória persistente por repositório, compartilhada entre agentes e orquestrador. */
      ativa: z.boolean().default(true),
      itens_roteador: z.number().int().min(0).max(50).default(12),
      itens_brief: z.number().int().min(0).max(50).default(10),
    })
    .prefault({}),
  claude_code: z.object({ delegar_por_padrao: z.boolean().default(true) }).prefault({}),
  execucao: z.object({ max_paralelo: z.number().int().positive().default(3) }).prefault({}),
  /** Preços em USD por milhão de tokens. */
  precos: z.record(z.string(), Preco).default({
    'claude-haiku-5-5': { entrada: 0.1, saida: 0.5 },
    'claude-sonnet-5-5': { entrada: 2, saida: 10 },
    'claude-opus-5-5': { entrada: 4, saida: 20 },
  }),
});

export type Config = z.infer<typeof ConfigSchema>;
export { Complexidade as ComplexidadeSchema };
