import type { Complexidade } from '../infra/config/schema.js';

export type { Complexidade };

export const STATUS_TAREFA = [
  'pendente', 'ativa', 'aguardando_merge', 'em_integracao', 'concluida', 'falhou', 'cancelada',
] as const;
export type StatusTarefa = (typeof STATUS_TAREFA)[number];

/** Status em que a tarefa ainda está "viva" para o roteador. */
export const STATUS_ABERTOS: StatusTarefa[] = ['pendente', 'ativa', 'aguardando_merge', 'em_integracao'];

export interface Tarefa {
  id: number;
  titulo: string;
  brief: string;
  complexidade: Complexidade;
  modelo: string;
  executor: string;
  status: StatusTarefa;
  repo_dir: string;
  branch_base: string | null;
  branch_tarefa: string | null;
  worktree_dir: string | null;
  stack_detectada: string | null;
  resultado: string | null;
  resumo_agente: string | null;
  sessao_agente: string | null;
  na_fila: number;
  tokens_entrada: number;
  tokens_saida: number;
  custo_estimado: number;
  criado_em: string;
  atualizado_em: string;
}

export type TipoMensagem = 'pedido' | 'complemento' | 'evento' | 'confirmacao' | 'resumo' | 'erro';

export interface MensagemTarefa {
  id: number;
  task_id: number;
  tipo: TipoMensagem;
  conteudo: string;
  entregue: number;
  criado_em: string;
}

export type Papel = 'roteador' | 'agente' | 'integracao';

export interface Uso {
  modelo: string;
  tokensEntrada: number;
  tokensSaida: number;
  /** Custo informado pelo provedor; se ausente, é calculado pela tabela de preços. */
  custoUsd?: number | undefined;
}

/** Transições permitidas. Mantém o ciclo de vida explícito e testável. */
const TRANSICOES: Record<StatusTarefa, StatusTarefa[]> = {
  pendente: ['ativa', 'cancelada', 'falhou'],
  ativa: ['aguardando_merge', 'falhou', 'cancelada', 'pendente'],
  aguardando_merge: ['pendente', 'ativa', 'em_integracao', 'cancelada', 'concluida'],
  em_integracao: ['concluida', 'aguardando_merge', 'ativa', 'falhou'],
  concluida: [],
  falhou: ['pendente', 'ativa', 'cancelada'],
  cancelada: [],
};

export function podeTransitar(de: StatusTarefa, para: StatusTarefa): boolean {
  return de === para || TRANSICOES[de].includes(para);
}

export const STATUS_INTEGRACAO = ['em_andamento', 'aguardando_aprovacao', 'aprovada', 'falhou', 'descartada'] as const;
export type StatusIntegracao = (typeof STATUS_INTEGRACAO)[number];

export interface Integracao {
  id: number;
  repo_dir: string;
  branch_integracao: string;
  branch_base: string;
  worktree_dir: string | null;
  /** JSON: number[] (ordem de integração). */
  tarefas_incluidas: string;
  /** JSON: ConflitoRegistrado[]. */
  conflitos: string;
  /** JSON: AjusteRegistrado[]. */
  ajustes: string;
  /** JSON: ResultadoVerificacao. */
  resultado_testes: string | null;
  status: StatusIntegracao;
  commit_final: string | null;
  base_sha: string | null;
  /** JSON: AnaliseIntegracao. */
  analise: string | null;
  resumo: string | null;
  culpado: string | null;
  criado_em: string;
  atualizado_em: string;
}
