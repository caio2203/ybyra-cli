import path from 'node:path';
import type { Logger } from 'pino';
import type { Config } from '../infra/config/schema.js';
import type { AppPaths } from '../infra/platform/paths.js';
import type { Db } from '../infra/db/db.js';
import type { Repos } from '../infra/db/repos.js';
import type { ModelProvider } from '../ports/provider.js';
import type { AgentExecutor } from '../ports/executor.js';
import type { Notifier } from '../ports/notifier.js';
import { Barramento } from './eventos.js';
import { carregarDetectores, type Detector } from './stack.js';
import { appPaths } from '../infra/platform/paths.js';
import { loadConfig } from '../infra/config/load.js';
import { abrirDb } from '../infra/db/db.js';
import { criarRepos } from '../infra/db/repos.js';
import { criarLogger } from '../infra/log.js';
import { ClaudeCliProvider } from '../adapters/providers/claudeCli.js';
import { AnthropicProvider } from '../adapters/providers/anthropic.js';
import { OpenAiCompatProvider } from '../adapters/providers/openaiCompat.js';
import { ClaudeCliExecutor } from '../adapters/executors/claudeCli.js';
import { ClaudeSdkExecutor } from '../adapters/executors/claudeSdk.js';
import { NativoExecutor } from '../adapters/executors/nativo.js';
import { NotifierSistema } from '../adapters/notifiers/sistema.js';
import { argvProprio } from '../daemon/cliente.js';

export type FabricaProvider = (c: Contexto) => ModelProvider;
export type FabricaExecutor = (c: Contexto) => AgentExecutor;

/**
 * Registros por nome: novos provedores/executores são registrados aqui (ou por plugins)
 * sem alterar o núcleo. O nome vem do config.toml.
 */
export const provedores = new Map<string, FabricaProvider>([
  ['claude-cli', () => new ClaudeCliProvider()],
  ['anthropic', (c) => new AnthropicProvider(c.paths.config)],
  ['openai-compat', (c) => new OpenAiCompatProvider(c.config.openai_compat)],
]);

export const executores = new Map<string, FabricaExecutor>([
  ['claude-cli', (c) => new ClaudeCliExecutor({ dirExecucao: path.join(c.paths.state, 'run'), comandoHook: c.comandoHook })],
  ['sdk', (c) => new ClaudeSdkExecutor(c.paths.config)],
  ['nativo', (c) => new NativoExecutor(c.config.openai_compat)],
]);

export interface Contexto {
  paths: AppPaths;
  config: Config;
  db: Db;
  repos: Repos;
  bus: Barramento;
  log: Logger;
  notifier: Notifier;
  detectores: Detector[];
  /** Linha de comando do hook PreToolUse (para o executor claude-cli). */
  comandoHook: string;
  provider(nome?: string): ModelProvider;
  executor(nome: string): AgentExecutor;
}

export interface OpcoesContexto {
  paths?: AppPaths;
  config?: Config;
  db?: Db;
  notifier?: Notifier;
  log?: Logger;
  comandoHook?: string;
  /** Sobrepõe fábricas (testes, plugins). */
  provedores?: Map<string, FabricaProvider>;
  executores?: Map<string, FabricaExecutor>;
}

export function criarContexto(o: OpcoesContexto = {}): Contexto {
  const paths = o.paths ?? appPaths();
  const config = o.config ?? loadConfig(paths);
  const db = o.db ?? abrirDb(paths.db);
  const regProv = new Map([...provedores, ...(o.provedores ?? [])]);
  const regExec = new Map([...executores, ...(o.executores ?? [])]);
  const cacheProv = new Map<string, ModelProvider>();
  const cacheExec = new Map<string, AgentExecutor>();
  const ctx: Contexto = {
    paths,
    config,
    db,
    repos: criarRepos(db),
    bus: new Barramento(),
    log: o.log ?? criarLogger(paths.logs),
    // Lido a cada envio: `yy notificacoes off` vale para o daemon que já está rodando.
    notifier: ((base: Notifier): Notifier => ({ nome: base.nome, notificar: (n) => (config.notificacoes.ativas ? base.notificar(n) : Promise.resolve()) }))(o.notifier ?? new NotifierSistema()),
    detectores: carregarDetectores(paths.config),
    comandoHook: o.comandoHook ?? comandoHookPadrao(),
    provider(nome = config.roteador.provedor) {
      let p = cacheProv.get(nome);
      if (!p) {
        const f = regProv.get(nome);
        if (!f) throw new Error(`Provedor desconhecido: ${nome} (disponíveis: ${[...regProv.keys()].join(', ')})`);
        p = f(ctx);
        cacheProv.set(nome, p);
      }
      return p;
    },
    executor(nome) {
      let e = cacheExec.get(nome);
      if (!e) {
        const f = regExec.get(nome);
        if (!f) throw new Error(`Executor desconhecido: ${nome} (disponíveis: ${[...regExec.keys()].join(', ')})`);
        e = f(ctx);
        cacheExec.set(nome, e);
      }
      return e;
    },
  };
  return ctx;
}

/** Reexecuta este mesmo binário (node + loader + entrada) no modo hook. */
export function comandoHookPadrao(): string {
  const q = (s: string) => `"${s.replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
  const { exe, args } = argvProprio('hook', 'pre-tool');
  return [exe, ...args].map((a) => (/^[\w-]+$/.test(a) ? a : q(a))).join(' ');
}
