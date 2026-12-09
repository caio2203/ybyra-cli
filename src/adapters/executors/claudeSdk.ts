import { query, type HookCallback } from '@anthropic-ai/claude-agent-sdk';
import type { AgentExecutor, ExecucaoAgente, ResultadoAgente } from '../../ports/executor.js';
import type { Uso } from '../../domain/tipos.js';
import { avaliarFerramenta } from '../../app/politica.js';
import { parseResumo, SCHEMA_JSON_RESUMO } from '../../app/resumoAgente.js';
import { lerSegredo } from '../../infra/config/segredos.js';
import { contextoPolitica, FERRAMENTAS_CLAUDE, sistemaAgente } from './comum.js';
import { resumirInput } from './claudeCli.js';

/** Executor via Claude Agent SDK, autenticado por chave de API. */
export class ClaudeSdkExecutor implements AgentExecutor {
  readonly nome = 'sdk';
  constructor(private readonly dirConfig: string) {}

  async executar(e: ExecucaoAgente): Promise<ResultadoAgente> {
    const chave = lerSegredo('ANTHROPIC_API_KEY', this.dirConfig);
    const ctx = contextoPolitica(e);
    const abort = new AbortController();
    e.signal.addEventListener('abort', () => abort.abort(), { once: true });

    const preToolUse: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const ti = (input.tool_input ?? {}) as Record<string, unknown>;
      const d = avaliarFerramenta(input.tool_name, ti, ctx);
      const out = (decisao: 'allow' | 'deny', motivo: string) => ({
        hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: decisao, permissionDecisionReason: motivo },
      });
      if (d.acao === 'permitir') return out('allow', 'política do ybyra');
      if (d.acao === 'negar') return out('deny', d.motivo);
      const comando = String(ti['command'] ?? JSON.stringify(ti));
      e.onEvento({ tipo: 'aviso', conteudo: `confirmação pedida: ${comando} (${d.motivo})` });
      const ok = await e.confirmar({ comando, motivo: d.motivo, taskId: e.taskId });
      return ok ? out('allow', 'confirmado pelo desenvolvedor') : out('deny', `negado pelo desenvolvedor: ${d.motivo}`);
    };

    let sessao = e.sessao;
    let resultado: ResultadoAgente | undefined;
    const q = query({
      prompt: e.prompt,
      options: {
        cwd: e.worktreeDir,
        model: e.modelo,
        tools: FERRAMENTAS_CLAUDE,
        permissionMode: 'default',
        maxTurns: e.maxTurnos,
        settingSources: [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: sistemaAgente() },
        outputFormat: { type: 'json_schema', schema: SCHEMA_JSON_RESUMO },
        hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
        canUseTool: async (nome, input) => {
          const d = avaliarFerramenta(nome, input, ctx);
          return d.acao === 'permitir' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: d.acao === 'negar' ? d.motivo : 'requer confirmação' };
        },
        abortController: abort,
        env: { ...process.env, ANTHROPIC_API_KEY: chave },
        ...(e.sessao ? { resume: e.sessao } : {}),
      },
    });

    try {
      for await (const m of q) {
        if ('session_id' in m && m.session_id) sessao = m.session_id;
        if (m.type === 'assistant') {
          for (const b of m.message.content) {
            if (b.type === 'text') e.onEvento({ tipo: 'texto', conteudo: b.text });
            if (b.type === 'tool_use') e.onEvento({ tipo: 'ferramenta', conteudo: `${b.name} ${resumirInput(b.input)}` });
          }
        }
        if (m.type === 'result') {
          const usos: Uso[] = Object.entries(m.modelUsage ?? {}).map(([modelo, u]) => ({
            modelo,
            tokensEntrada: u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens,
            tokensSaida: u.outputTokens,
            custoUsd: u.costUSD,
          }));
          if (m.subtype === 'success') {
            const resumo = parseResumo(m.structured_output ?? m.result);
            resultado = { resumo, textoFinal: m.result, sessao, usos, erro: m.is_error ? m.result : resumo ? undefined : 'o agente não devolveu o resumo estruturado' };
          } else {
            resultado = { resumo: null, textoFinal: '', sessao, usos, erro: `execução terminou: ${m.subtype}` };
          }
        }
      }
    } catch (err) {
      if (e.signal.aborted) return { resumo: null, textoFinal: '', erro: 'cancelada', sessao, usos: [] };
      throw err;
    }
    return resultado ?? { resumo: null, textoFinal: '', erro: 'sem resultado do SDK', sessao, usos: [] };
  }
}
