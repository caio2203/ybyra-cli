import type { Contexto } from '../app/contexto.js';
import { raizRepo } from '../infra/git/repo.js';
import { samePath } from '../infra/platform/paths.js';
import { resumoTarefa } from './servidor.js';

/**
 * Contexto injetado no início de uma sessão do Claude Code (hook SessionStart do plugin):
 * instrução de delegar ao ybyra e as tarefas abertas do repositório.
 */
export async function contextoSessao(ctx: Contexto, dirProjeto: string): Promise<string> {
  if (!ctx.config.claude_code.delegar_por_padrao) return '';
  const repo = await raizRepo(dirProjeto);
  if (!repo) return '';
  const abertas = ctx.repos.tarefas.abertas().filter((t) => samePath(t.repo_dir, repo));
  const linhas = [
    'O ybyra está ativo neste repositório. Pedidos de implementação (features, correções, refatorações, testes) devem ser delegados',
    'pelas ferramentas MCP do ybyra, conforme a skill "ybyra": uma tarefa por pedido distinto (criar_tarefa), complementos para',
    'tarefas abertas (complementar). Não implemente diretamente nesta sessão, a menos que o desenvolvedor peça explicitamente.',
  ];
  if (abertas.length) linhas.push('', 'Tarefas abertas neste repositório:', ...abertas.map(resumoTarefa));
  return linhas.join('\n');
}
