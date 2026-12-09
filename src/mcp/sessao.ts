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
  if (ctx.config.memoria.ativa) {
    // Fixadas, convenções e o que as últimas tarefas fizeram: a sessão conhece o histórico ao conversar com o desenvolvedor.
    const mem = ctx.repos.memoria.listar({ repoDir: repo });
    const fixas = mem.filter((m) => m.fixada || m.tipo === 'convencao').slice(-10);
    const ultimas = mem.filter((m) => m.tipo === 'tarefa' && !m.fixada).slice(-5);
    if (fixas.length || ultimas.length) {
      linhas.push('', 'Memória do projeto (ybyra; mais em "memoria"):', ...[...fixas, ...ultimas].map((m) => `- [${m.tipo}] ${m.conteudo}`));
    }
  }
  return linhas.join('\n');
}
