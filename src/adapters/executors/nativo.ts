import fs from 'node:fs';
import path from 'node:path';
import type { AgentExecutor, ExecucaoAgente, ResultadoAgente } from '../../ports/executor.js';
import type { Uso } from '../../domain/tipos.js';
import { avaliarCaminho, avaliarComando, type ContextoPolitica } from '../../app/politica.js';
import { ResumoAgenteSchema, SCHEMA_JSON_RESUMO } from '../../app/resumoAgente.js';
import { chatCompletions, type ChatMsg, type ConfigOpenAiCompat } from '../providers/openaiCompat.js';
import { shellDoSistema, type Shell } from '../../infra/shell.js';
import { contextoPolitica, sistemaAgente } from './comum.js';

const LIMITE_SAIDA = 20_000;

const FERRAMENTAS = [
  fn('ler_arquivo', 'Lê um arquivo de texto do worktree.', { caminho: str(), inicio: int(), linhas: int() }, ['caminho']),
  fn('listar', 'Lista um diretório do worktree.', { caminho: str() }, []),
  fn('buscar', 'Busca uma expressão regular nos arquivos do worktree.', { padrao: str(), caminho: str() }, ['padrao']),
  fn('escrever_arquivo', 'Cria ou substitui um arquivo.', { caminho: str(), conteudo: str() }, ['caminho', 'conteudo']),
  fn('editar_arquivo', 'Substitui um trecho exato (único) de um arquivo.', { caminho: str(), antigo: str(), novo: str() }, ['caminho', 'antigo', 'novo']),
  fn('executar', 'Executa um comando no shell do sistema, dentro do worktree.', { comando: str() }, ['comando']),
  { type: 'function', function: { name: 'concluir', description: 'Finaliza a tarefa entregando o resumo estruturado.', parameters: SCHEMA_JSON_RESUMO } },
];

/** Executor "IA nativa": endpoint local compatível com OpenAI e ferramentas próprias do ybyra. */
export class NativoExecutor implements AgentExecutor {
  readonly nome = 'nativo';
  constructor(private readonly cfg: ConfigOpenAiCompat, private readonly shell: Shell = shellDoSistema()) {}

  async executar(e: ExecucaoAgente): Promise<ResultadoAgente> {
    const ctx = contextoPolitica(e);
    ctx.shell = this.shell.tipo;
    const modelo = e.modelo.startsWith('claude-') ? this.cfg.modelo : e.modelo;
    const ignorar = new Set(['.git', ...e.stack.ignorar]);
    const msgs: ChatMsg[] = [
      { role: 'system', content: `${sistemaAgente()}\n\nShell: ${this.shell.tipo}. Use a ferramenta "concluir" para terminar.` },
      { role: 'user', content: e.prompt },
    ];
    const usos: Uso[] = [];

    for (let turno = 0; turno < e.maxTurnos; turno++) {
      if (e.signal.aborted) return { resumo: null, textoFinal: '', erro: 'cancelada', usos };
      const r = await chatCompletions(this.cfg, { model: modelo, messages: msgs, tools: FERRAMENTAS, tool_choice: 'auto' }, e.signal);
      usos.push({ modelo, tokensEntrada: r.usage?.prompt_tokens ?? 0, tokensSaida: r.usage?.completion_tokens ?? 0, custoUsd: 0 });
      const msg = r.choices[0]?.message;
      if (!msg) return { resumo: null, textoFinal: '', erro: 'resposta vazia do modelo', usos };
      msgs.push(msg);
      if (msg.content) e.onEvento({ tipo: 'texto', conteudo: msg.content });
      const chamadas = msg.tool_calls ?? [];
      if (!chamadas.length) {
        msgs.push({ role: 'user', content: 'Continue usando as ferramentas. Quando terminar, chame "concluir".' });
        continue;
      }
      for (const c of chamadas) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(c.function.arguments || '{}') as Record<string, unknown>;
        } catch {
          /* argumentos inválidos viram erro da ferramenta */
        }
        if (c.function.name === 'concluir') {
          const p = ResumoAgenteSchema.safeParse(args);
          if (p.success) return { resumo: p.data, textoFinal: p.data.resumo, usos };
          msgs.push({ role: 'tool', tool_call_id: c.id, content: `Resumo inválido: ${p.error.message}` });
          continue;
        }
        e.onEvento({ tipo: 'ferramenta', conteudo: `${c.function.name} ${String(args['caminho'] ?? args['comando'] ?? args['padrao'] ?? '')}` });
        let saida: string;
        try {
          saida = await this.ferramenta(c.function.name, args, ctx, e, ignorar);
        } catch (err) {
          saida = `erro: ${(err as Error).message}`;
        }
        msgs.push({ role: 'tool', tool_call_id: c.id, content: saida.slice(0, LIMITE_SAIDA) });
      }
    }
    return { resumo: null, textoFinal: '', erro: `limite de ${e.maxTurnos} turnos atingido`, usos };
  }

  private async ferramenta(nome: string, a: Record<string, unknown>, ctx: ContextoPolitica, e: ExecucaoAgente, ignorar: Set<string>): Promise<string> {
    const caminho = (k = 'caminho') => {
      const p = typeof a[k] === 'string' && a[k] ? (a[k] as string) : '.';
      const d = avaliarCaminho(p, ctx);
      if (d.acao !== 'permitir') throw new Error(d.acao === 'negar' ? d.motivo : 'negado');
      return path.resolve(ctx.worktree, p);
    };
    switch (nome) {
      case 'ler_arquivo': {
        const linhas = fs.readFileSync(caminho(), 'utf8').split(/\r?\n/);
        const ini = Math.max(0, Number(a['inicio'] ?? 1) - 1);
        const n = Number(a['linhas'] ?? 2000);
        return linhas.slice(ini, ini + n).map((l, i) => `${ini + i + 1}\t${l}`).join('\n');
      }
      case 'listar':
        return fs.readdirSync(caminho(), { withFileTypes: true }).map((d) => (d.isDirectory() ? `${d.name}/` : d.name)).join('\n');
      case 'buscar': {
        const re = new RegExp(String(a['padrao']));
        const res: string[] = [];
        const andar = (dir: string) => {
          for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
            if (ignorar.has(d.name) || res.length > 200) continue;
            const p = path.join(dir, d.name);
            if (d.isDirectory()) andar(p);
            else if (fs.statSync(p).size < 1_000_000) {
              fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((l, i) => {
                if (re.test(l)) res.push(`${path.relative(ctx.worktree, p)}:${i + 1}: ${l.slice(0, 200)}`);
              });
            }
          }
        };
        andar(caminho());
        return res.join('\n') || '(nada encontrado)';
      }
      case 'escrever_arquivo': {
        const p = caminho();
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, String(a['conteudo'] ?? ''));
        return 'ok';
      }
      case 'editar_arquivo': {
        const p = caminho();
        const atual = fs.readFileSync(p, 'utf8');
        const antigo = String(a['antigo']);
        const n = atual.split(antigo).length - 1;
        if (n !== 1) throw new Error(`o trecho aparece ${n} vezes; precisa ser único`);
        fs.writeFileSync(p, atual.replace(antigo, () => String(a['novo'])));
        return 'ok';
      }
      case 'executar': {
        const cmd = String(a['comando'] ?? '');
        const d = avaliarComando(cmd, ctx);
        if (d.acao === 'negar') return `negado pela política: ${d.motivo}`;
        if (d.acao === 'confirmar' && !(await e.confirmar({ comando: cmd, motivo: d.motivo, taskId: e.taskId }))) {
          return `negado pelo desenvolvedor: ${d.motivo}`;
        }
        const r = await this.shell.executar(cmd, { cwd: ctx.worktree, signal: e.signal, timeoutMs: 600_000 });
        return `código de saída: ${r.code}\n${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`;
      }
      default:
        throw new Error(`ferramenta desconhecida: ${nome}`);
    }
  }
}

function fn(name: string, description: string, props: Record<string, unknown>, required: string[]) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties: props, required } } };
}
function str() {
  return { type: 'string' };
}
function int() {
  return { type: 'integer' };
}
