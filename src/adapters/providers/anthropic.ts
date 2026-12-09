import Anthropic from '@anthropic-ai/sdk';
import type { ModelProvider, PedidoModelo, RespostaModelo } from '../../ports/provider.js';
import { lerSegredo } from '../../infra/config/segredos.js';

/** API da Anthropic com chave (ANTHROPIC_API_KEY ou secrets.toml). */
export class AnthropicProvider implements ModelProvider {
  readonly nome = 'anthropic';
  private cliente: Anthropic | undefined;
  constructor(private readonly dirConfig: string) {}

  async completar(p: PedidoModelo): Promise<RespostaModelo> {
    this.cliente ??= new Anthropic({ apiKey: lerSegredo('ANTHROPIC_API_KEY', this.dirConfig) });
    const r = await this.cliente.messages.create(
      {
        model: p.modelo,
        max_tokens: 4096,
        system: p.sistema,
        messages: [{ role: 'user', content: p.mensagem }],
      },
      { signal: p.signal },
    );
    const texto = r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    return {
      texto,
      uso: { modelo: p.modelo, tokensEntrada: r.usage.input_tokens, tokensSaida: r.usage.output_tokens },
    };
  }
}
