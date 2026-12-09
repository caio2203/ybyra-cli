import { z } from 'zod';

const Id = z.coerce.number().int().positive();

export const IntencaoSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('nova_tarefa'),
    titulo: z.string().min(1).max(80),
    brief: z.string().min(1),
    complexidade: z.enum(['baixa', 'media', 'alta']),
    repo_dir: z.string().min(1).optional(),
    relacionadas: z.array(Id).optional(),
  }),
  z.object({ tipo: z.literal('continuar'), taskId: Id, complemento: z.string().min(1) }),
  z.object({ tipo: z.literal('status'), taskId: Id.optional() }),
  z.object({ tipo: z.literal('cancelar'), taskId: Id }),
  z.object({ tipo: z.literal('integrar'), taskIds: z.array(Id).optional() }),
  z.object({ tipo: z.literal('conversa'), resposta: z.string().min(1) }),
  z.object({ tipo: z.literal('esclarecer'), pergunta: z.string().min(1) }),
]);

export type Intencao = z.infer<typeof IntencaoSchema>;
