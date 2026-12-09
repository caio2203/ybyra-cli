import { avaliarFerramenta, type ContextoPolitica } from '../app/politica.js';
import { requisitar } from '../infra/ipc.js';

/**
 * `ybyra hook pre-tool`: hook PreToolUse do Claude Code.
 * Lê o evento do stdin, aplica a política e, se preciso, pede confirmação ao processo ybyra via IPC.
 */
export async function hookPreTool(stdin: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const saida = (decisao: 'allow' | 'deny', motivo: string) =>
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decisao, permissionDecisionReason: motivo } });
  try {
    const ev = JSON.parse(stdin) as { tool_name: string; tool_input: Record<string, unknown> };
    const ctx = JSON.parse(env['YBYRA_CTX'] ?? 'null') as ContextoPolitica | null;
    if (!ctx) return saida('deny', 'contexto do ybyra ausente');
    const d = avaliarFerramenta(ev.tool_name, ev.tool_input ?? {}, ctx);
    if (d.acao === 'permitir') return saida('allow', 'política do ybyra');
    if (d.acao === 'negar') return saida('deny', d.motivo);
    const endereco = env['YBYRA_IPC'];
    if (!endereco) return saida('deny', `${d.motivo} (sem canal de confirmação)`);
    const comando = String(ev.tool_input['command'] ?? JSON.stringify(ev.tool_input));
    const r = await requisitar<{ permitir: boolean }>(endereco, { tipo: 'confirmar', comando, motivo: d.motivo });
    return r.permitir ? saida('allow', 'confirmado pelo desenvolvedor') : saida('deny', `negado pelo desenvolvedor: ${d.motivo}`);
  } catch (e) {
    return saida('deny', `erro no hook do ybyra: ${(e as Error).message}`);
  }
}
