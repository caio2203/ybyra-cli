import path from 'node:path';
import type { ModelProvider, PedidoModelo, RespostaModelo } from '../../src/ports/provider.js';
import type { AgentExecutor, ExecucaoAgente, ResultadoAgente, ResumoAgente } from '../../src/ports/executor.js';
import { criarContexto, type Contexto } from '../../src/app/contexto.js';
import { abrirDb } from '../../src/infra/db/db.js';
import { ConfigSchema } from '../../src/infra/config/schema.js';
import { appPaths } from '../../src/infra/platform/paths.js';
import { NotifierNulo } from '../../src/adapters/notifiers/sistema.js';
import type { Notifier } from '../../src/ports/notifier.js';
import { criarLogger } from '../../src/infra/log.js';
import { tmpDir } from './git.js';

/** Provedor que responde em sequência (ou por função), registrando os pedidos. */
export class ProviderMock implements ModelProvider {
  readonly nome = 'mock';
  pedidos: PedidoModelo[] = [];
  constructor(private respostas: Array<string | ((p: PedidoModelo) => string)>) {}
  async completar(p: PedidoModelo): Promise<RespostaModelo> {
    this.pedidos.push(p);
    const r = this.respostas.length > 1 ? this.respostas.shift()! : this.respostas[0]!;
    return { texto: typeof r === 'function' ? r(p) : r, uso: { modelo: p.modelo, tokensEntrada: 100, tokensSaida: 20 } };
  }
}

export type Acao = (e: ExecucaoAgente) => Promise<Partial<ResumoAgente> | null> | Partial<ResumoAgente> | null;

/** Executor que roda uma ação arbitrária no worktree (ex.: escrever arquivos). */
export class ExecutorMock implements AgentExecutor {
  readonly nome = 'mock';
  execucoes: ExecucaoAgente[] = [];
  constructor(private acao: Acao) {}
  async executar(e: ExecucaoAgente): Promise<ResultadoAgente> {
    this.execucoes.push(e);
    const r = await this.acao(e);
    const resumo: ResumoAgente | null = r
      ? {
          concluida: true, resumo: 'feito', arquivos: [], decisoes: [], riscos: [],
          testes: { executados: true, passaram: true, comando: 'go test ./...', saida_resumida: 'ok' },
          mensagem_commit: 'feat: implementa a tarefa', ...r,
        }
      : null;
    return { resumo, textoFinal: '', sessao: `sessao-${e.taskId}`, usos: [{ modelo: e.modelo, tokensEntrada: 1000, tokensSaida: 200 }] };
  }
}

export function ctxTeste(o: { provider?: ModelProvider; executor?: AgentExecutor; config?: Record<string, unknown>; notifier?: Notifier } = {}): Contexto {
  const home = tmpDir('ybyra-home-');
  const paths = appPaths({ YBYRA_HOME: home });
  const config = ConfigSchema.parse({ roteador: { provedor: 'mock' }, executor: { padrao: 'mock' }, ...o.config });
  return criarContexto({
    paths,
    config,
    db: abrirDb(path.join(home, 'teste.db')),
    notifier: o.notifier ?? new NotifierNulo(),
    log: criarLogger(null),
    comandoHook: 'true',
    provedores: new Map([['mock', () => o.provider ?? new ProviderMock(['{"tipo":"conversa","resposta":"ok"}'])]]),
    executores: new Map([['mock', () => o.executor ?? new ExecutorMock(() => ({}))]]),
  });
}
