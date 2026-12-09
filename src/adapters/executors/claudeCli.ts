import fs from 'node:fs';
import path from 'node:path';
import type { AgentExecutor, ExecucaoAgente, ResultadoAgente } from '../../ports/executor.js';
import type { Uso } from '../../domain/tipos.js';
import { encontrarExecutavel, rodar } from '../../infra/platform/processo.js';
import { servir, enderecoIpc } from '../../infra/ipc.js';
import { parseResumo, SCHEMA_JSON_RESUMO } from '../../app/resumoAgente.js';
import { contextoPolitica, FERRAMENTAS_CLAUDE, sistemaAgente } from './comum.js';

export interface OpcoesClaudeCli {
  bin?: string;
  /** Diretório para arquivos temporários da execução (fora do worktree). */
  dirExecucao: string;
  /** Linha de comando que roda `ybyra hook pre-tool`. */
  comandoHook: string;
}

interface LinhaStream {
  type: string;
  subtype?: string;
  session_id?: string;
  message?: { content?: Array<{ type: string; text?: string; name?: string; input?: unknown }> };
  result?: string;
  structured_output?: unknown;
  is_error?: boolean;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; costUSD?: number }>;
}

/**
 * Executor padrão: `claude -p` em modo stream-json dentro do worktree.
 * Política aplicada por hook PreToolUse que consulta este processo via IPC para confirmações.
 */
export class ClaudeCliExecutor implements AgentExecutor {
  readonly nome = 'claude-cli';
  constructor(private readonly o: OpcoesClaudeCli) {}

  async executar(e: ExecucaoAgente): Promise<ResultadoAgente> {
    const exe = encontrarExecutavel(this.o.bin ?? 'claude');
    if (!exe) throw new Error('Executável "claude" não encontrado no PATH. Instale o Claude Code ou use executor "sdk"/"nativo".');

    const chave = e.chave ?? `tarefa-${e.taskId}`;
    const dir = path.join(this.o.dirExecucao, chave);
    fs.mkdirSync(dir, { recursive: true });
    const settings = path.join(dir, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({
      includeCoAuthoredBy: false,
      attribution: { commit: '', pr: '' },
      hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: this.o.comandoHook, timeout: 3600 }] }] },
    }, null, 2));

    const endereco = enderecoIpc(`ybyra-conf-${process.pid}-${chave}`, dir);
    const ipc = await servir(endereco, async (msg) => {
      const m = msg as { tipo: string; comando: string; motivo: string };
      if (m.tipo !== 'confirmar') throw new Error('mensagem desconhecida');
      e.onEvento({ tipo: 'aviso', conteudo: `confirmação pedida: ${m.comando} (${m.motivo})` });
      return { permitir: await e.confirmar({ comando: m.comando, motivo: m.motivo, taskId: e.taskId }) };
    });

    const args = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--model', e.modelo,
      '--tools', FERRAMENTAS_CLAUDE.join(','),
      '--strict-mcp-config',
      '--permission-mode', 'default',
      '--max-turns', String(e.maxTurnos),
      '--settings', settings,
      '--append-system-prompt', sistemaAgente(),
      '--json-schema', JSON.stringify(SCHEMA_JSON_RESUMO),
    ];
    if (e.sessao) args.push('--resume', e.sessao);

    const env = {
      ...process.env,
      YBYRA_TASK_ID: String(e.taskId),
      YBYRA_IPC: endereco,
      YBYRA_CTX: JSON.stringify(contextoPolitica(e)),
    };

    let sessao = e.sessao;
    let final: LinhaStream | undefined;
    try {
      const r = await rodar(exe, args, {
        cwd: e.worktreeDir,
        env,
        input: e.prompt,
        signal: e.signal,
        onLinha: (linha) => {
          let j: LinhaStream;
          try {
            j = JSON.parse(linha) as LinhaStream;
          } catch {
            return;
          }
          if (j.session_id) sessao = j.session_id;
          if (j.type === 'assistant') {
            for (const b of j.message?.content ?? []) {
              if (b.type === 'text' && b.text) e.onEvento({ tipo: 'texto', conteudo: b.text });
              if (b.type === 'tool_use') e.onEvento({ tipo: 'ferramenta', conteudo: `${b.name} ${resumirInput(b.input)}` });
            }
          }
          if (j.type === 'result') final = j;
        },
      });
      if (r.abortado) return { resumo: null, textoFinal: '', erro: 'cancelada', sessao, usos: [] };
      if (!final) return { resumo: null, textoFinal: '', erro: `claude terminou sem resultado (${r.code}): ${r.stderr.slice(0, 500)}`, sessao, usos: [] };
    } finally {
      await ipc.fechar();
    }

    const f = final as LinhaStream;
    const resumo = parseResumo(f.structured_output ?? f.result ?? '');
    return {
      resumo,
      textoFinal: f.result ?? '',
      erro: f.is_error ? (f.result ?? f.subtype ?? 'erro') : resumo ? undefined : 'o agente não devolveu o resumo estruturado',
      sessao,
      usos: usosDe(f, e.modelo),
    };
  }
}

function usosDe(f: LinhaStream, modeloPadrao: string): Uso[] {
  if (f.modelUsage && Object.keys(f.modelUsage).length) {
    return Object.entries(f.modelUsage).map(([modelo, u]) => ({
      modelo,
      tokensEntrada: (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0),
      tokensSaida: u.outputTokens ?? 0,
      custoUsd: u.costUSD,
    }));
  }
  const u = f.usage ?? {};
  return [{
    modelo: modeloPadrao,
    tokensEntrada: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    tokensSaida: u.output_tokens ?? 0,
    custoUsd: f.total_cost_usd,
  }];
}

export function resumirInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  const v = i['command'] ?? i['file_path'] ?? i['pattern'] ?? i['path'] ?? '';
  return String(v).replace(/\s+/g, ' ').slice(0, 120);
}
