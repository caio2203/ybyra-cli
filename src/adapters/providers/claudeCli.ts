import type { ModelProvider, PedidoModelo, RespostaModelo } from '../../ports/provider.js';
import { encontrarExecutavel, rodar } from '../../infra/platform/processo.js';

/** Chamadas simples via `claude -p` (usa a instalação e o login do Claude Code). */
export class ClaudeCliProvider implements ModelProvider {
  readonly nome = 'claude-cli';
  constructor(private readonly bin = 'claude') {}

  async completar(p: PedidoModelo): Promise<RespostaModelo> {
    const exe = encontrarExecutavel(this.bin);
    if (!exe) throw new Error('Executável "claude" não encontrado no PATH. Instale o Claude Code ou troque roteador.provedor.');
    const args = [
      '-p', '--output-format', 'json', '--model', p.modelo,
      '--tools', '', '--strict-mcp-config', '--no-session-persistence',
      '--setting-sources', '', '--system-prompt', p.sistema,
    ];
    if (p.jsonSchema) args.push('--json-schema', JSON.stringify(p.jsonSchema));
    const r = await rodar(exe, args, { input: p.mensagem, signal: p.signal, timeoutMs: 180_000 });
    if (r.code !== 0) throw new Error(`claude -p falhou (${r.code}): ${(r.stderr || r.stdout).slice(0, 500)}`);
    const j = JSON.parse(r.stdout) as {
      result?: string; structured_output?: unknown; is_error?: boolean; total_cost_usd?: number;
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
    };
    if (j.is_error) throw new Error(`claude -p retornou erro: ${j.result ?? ''}`);
    const u = j.usage ?? {};
    return {
      texto: j.structured_output !== undefined ? JSON.stringify(j.structured_output) : (j.result ?? ''),
      uso: {
        modelo: p.modelo,
        tokensEntrada: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        tokensSaida: u.output_tokens ?? 0,
        custoUsd: j.total_cost_usd,
      },
    };
  }
}
