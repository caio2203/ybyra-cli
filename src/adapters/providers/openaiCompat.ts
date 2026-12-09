import type { ModelProvider, PedidoModelo, RespostaModelo } from '../../ports/provider.js';

export interface ConfigOpenAiCompat {
  base_url: string;
  modelo: string;
  api_key_env: string;
  saida_estruturada?: 'json_schema' | 'json_object' | 'nenhuma' | undefined;
  timeout_s?: number | undefined;
  tentativas?: number | undefined;
}

/** Endpoint local compatível com OpenAI (Ollama, llama.cpp, LM Studio, vLLM). Só fetch, sem SDK. */
export class OpenAiCompatProvider implements ModelProvider {
  readonly nome = 'openai-compat';
  /** O servidor recusou json_schema uma vez: passa a usar json_object. */
  private semSchema = false;
  constructor(private readonly cfg: ConfigOpenAiCompat) {}

  async completar(p: PedidoModelo): Promise<RespostaModelo> {
    const modelo = p.modelo.startsWith('claude-') ? this.cfg.modelo : p.modelo;
    const modo = this.cfg.saida_estruturada ?? 'json_schema';
    const mensagens = [
      { role: 'system', content: p.jsonSchema && modo === 'nenhuma' ? `${p.sistema}\n\nResponda somente com JSON.` : p.sistema },
      { role: 'user', content: p.mensagem },
    ];
    const formato = (schema: boolean): Record<string, unknown> => {
      if (!p.jsonSchema || modo === 'nenhuma') return {};
      if (schema && modo === 'json_schema' && !this.semSchema) {
        return { response_format: { type: 'json_schema', json_schema: { name: 'resposta', schema: p.jsonSchema, strict: false } } };
      }
      return { response_format: { type: 'json_object' } };
    };
    let j: ChatResp;
    try {
      j = await chatCompletions(this.cfg, { model: modelo, messages: mensagens, ...formato(true) }, p.signal);
    } catch (e) {
      // Servidores antigos rejeitam json_schema com 400/422: tenta json_object e lembra.
      if (!(e instanceof ErroHttp) || ![400, 422].includes(e.status) || modo !== 'json_schema' || this.semSchema || !p.jsonSchema) throw e;
      this.semSchema = true;
      j = await chatCompletions(this.cfg, { model: modelo, messages: mensagens, ...formato(false) }, p.signal);
    }
    // Sem custoUsd: o custo sai da tabela [precos] (0 para modelos locais sem preço).
    return {
      texto: j.choices[0]?.message.content ?? '',
      uso: { modelo, tokensEntrada: j.usage?.prompt_tokens ?? 0, tokensSaida: j.usage?.completion_tokens ?? 0 },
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

export class ErroHttp extends Error {
  constructor(readonly status: number, mensagem: string) {
    super(mensagem);
  }
}

const transitorio = (status: number) => status === 408 || status === 429 || status >= 500;

function cabecalhos(cfg: ConfigOpenAiCompat): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  const chave = cfg.api_key_env ? process.env[cfg.api_key_env] : undefined;
  if (chave) h['authorization'] = `Bearer ${chave}`;
  return h;
}

/** POST /chat/completions com timeout e novas tentativas (rede, 408, 429, 5xx) com espera exponencial. */
export async function chatCompletions(cfg: ConfigOpenAiCompat, body: Record<string, unknown>, signal?: AbortSignal): Promise<ChatResp> {
  const url = cfg.base_url.replace(/\/+$/, '') + '/chat/completions';
  const tentativas = cfg.tentativas ?? 2;
  for (let n = 0; ; n++) {
    const sinais = [AbortSignal.timeout((cfg.timeout_s ?? 600) * 1000), ...(signal ? [signal] : [])];
    try {
      const r = await fetch(url, { method: 'POST', headers: cabecalhos(cfg), body: JSON.stringify(body), signal: AbortSignal.any(sinais) });
      if (r.ok) return (await r.json()) as ChatResp;
      const erro = new ErroHttp(r.status, `${url} respondeu ${r.status}: ${(await r.text()).slice(0, 300)}`);
      if (!transitorio(r.status) || n >= tentativas) throw erro;
    } catch (e) {
      if (e instanceof ErroHttp && (!transitorio(e.status) || n >= tentativas)) throw e;
      if (signal?.aborted) throw e;
      if (!(e instanceof ErroHttp)) {
        if (n >= tentativas) throw new Error(`${url} indisponível: ${(e as Error).message}`);
      }
    }
    await new Promise((r) => setTimeout(r, 300 * 2 ** n));
  }
}

/** Lista os modelos do endpoint (GET /models). */
export async function listarModelos(cfg: ConfigOpenAiCompat, timeoutMs = 3000): Promise<string[]> {
  const url = cfg.base_url.replace(/\/+$/, '') + '/models';
  const r = await fetch(url, { headers: cabecalhos(cfg), signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new ErroHttp(r.status, `${url} respondeu ${r.status}`);
  const j = (await r.json()) as { data?: Array<{ id: string }> };
  return (j.data ?? []).map((m) => m.id);
}
