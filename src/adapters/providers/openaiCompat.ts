import type { ModelProvider, PedidoModelo, RespostaModelo } from '../../ports/provider.js';

export interface ConfigOpenAiCompat {
  base_url: string;
  modelo: string;
  api_key_env: string;
}

/** Endpoint local compatível com OpenAI (Ollama, llama.cpp, LM Studio, vLLM). Só fetch, sem SDK. */
export class OpenAiCompatProvider implements ModelProvider {
  readonly nome = 'openai-compat';
  constructor(private readonly cfg: ConfigOpenAiCompat) {}

  async completar(p: PedidoModelo): Promise<RespostaModelo> {
    const modelo = p.modelo.startsWith('claude-') ? this.cfg.modelo : p.modelo;
    const j = await chatCompletions(this.cfg, {
      model: modelo,
      messages: [
        { role: 'system', content: p.sistema },
        { role: 'user', content: p.mensagem },
      ],
      ...(p.jsonSchema ? { response_format: { type: 'json_object' } } : {}),
    }, p.signal);
    return {
      texto: j.choices[0]?.message.content ?? '',
      uso: { modelo, tokensEntrada: j.usage?.prompt_tokens ?? 0, tokensSaida: j.usage?.completion_tokens ?? 0, custoUsd: 0 },
    };
  }
}

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export interface ChatResp {
  choices: Array<{ message: ChatMsg; finish_reason: string }>;
  usage?: { prompt_tokens: number; completion_tokens: number };
}

export async function chatCompletions(cfg: ConfigOpenAiCompat, body: Record<string, unknown>, signal?: AbortSignal): Promise<ChatResp> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const chave = cfg.api_key_env ? process.env[cfg.api_key_env] : undefined;
  if (chave) headers['authorization'] = `Bearer ${chave}`;
  const url = cfg.base_url.replace(/\/+$/, '') + '/chat/completions';
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: signal ?? null });
  if (!r.ok) throw new Error(`${url} respondeu ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()) as ChatResp;
}
