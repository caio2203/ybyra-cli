import type { Uso } from '../domain/tipos.js';
import type { StackDetectada } from '../app/stack.js';

/** Resultado estruturado que todo agente deve entregar ao concluir. */
export interface ResumoAgente {
  concluida: boolean;
  resumo: string;
  arquivos: string[];
  decisoes: string[];
  riscos: string[];
  testes: { executados: boolean; passaram: boolean; comando: string; saida_resumida: string };
  mensagem_commit: string;
  /** Pergunta ao usuário quando o agente precisa de esclarecimento para continuar. */
  pergunta?: string | undefined;
  /** Integração: tarefas devolvidas ao agente original. */
  devolver?: Array<{ taskId: number; instrucoes: string }> | undefined;
  /** Convenções e fatos do projeto que valem para as próximas tarefas (vão para a memória). */
  aprendizados?: string[] | undefined;
  /** Integração: critério de conclusão de cada tarefa. */
  criterios?: Array<{ taskId: number; cumpre: boolean; observacao: string }> | undefined;
}

export interface EventoAgente {
  tipo: 'texto' | 'ferramenta' | 'bloqueio' | 'aviso';
  conteudo: string;
}

/** Decisão do usuário (ou política) sobre um comando que requer confirmação. */
export type Confirmador = (pergunta: { comando: string; motivo: string; taskId: number }) => Promise<boolean>;

export interface ExecucaoAgente {
  taskId: number;
  /** Identificador da execução para arquivos temporários (padrão: tarefa-<id>). */
  chave?: string | undefined;
  brief: string;
  /** Mensagem do turno (brief na primeira vez; complementos depois). */
  prompt: string;
  modelo: string;
  worktreeDir: string;
  stack: StackDetectada;
  maxTurnos: number;
  /** Sessão anterior para retomar (quando o executor suporta). */
  sessao?: string | undefined;
  confirmar: Confirmador;
  onEvento: (e: EventoAgente) => void;
  signal: AbortSignal;
}

export interface ResultadoAgente {
  resumo: ResumoAgente | null;
  textoFinal: string;
  erro?: string | undefined;
  sessao?: string | undefined;
  usos: Uso[];
}

/** Porta para executores de agente: claude-cli, sdk, nativo (e futuros). */
export interface AgentExecutor {
  readonly nome: string;
  executar(e: ExecucaoAgente): Promise<ResultadoAgente>;
}
