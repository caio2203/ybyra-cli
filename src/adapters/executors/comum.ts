import type { ContextoPolitica } from '../../app/politica.js';
import { shellPadrao } from '../../app/politica.js';
import type { ExecucaoAgente } from '../../ports/executor.js';
import { prompt } from '../../prompts/index.js';

export function contextoPolitica(e: ExecucaoAgente): ContextoPolitica {
  return {
    worktree: e.worktreeDir,
    stackDetectada: e.stack.origem !== 'nenhuma',
    permitidos: e.stack.permitidos,
    shell: shellPadrao(),
  };
}

export function sistemaAgente(): string {
  return prompt('agente');
}

/** Ferramentas nativas do Claude Code habilitadas para os agentes (as demais ficam desligadas). */
export const FERRAMENTAS_CLAUDE = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'TodoWrite'];
