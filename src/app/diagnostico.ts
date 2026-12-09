import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '../infra/config/schema.js';
import type { AppPaths } from '../infra/platform/paths.js';
import { encontrarExecutavel, rodar } from '../infra/platform/processo.js';
import { listarModelos } from '../adapters/providers/openaiCompat.js';
import { lerSegredo } from '../infra/config/segredos.js';

export interface ItemDiagnostico {
  nome: string;
  nivel: 'ok' | 'aviso' | 'erro';
  detalhe: string;
}

/** Compara versões "a.b.c" numericamente. */
export function versaoMinima(atual: string, minima: string): boolean {
  const a = atual.split('.').map((x) => parseInt(x, 10) || 0);
  const m = minima.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, m.length); i++) {
    if ((a[i] ?? 0) !== (m[i] ?? 0)) return (a[i] ?? 0) > (m[i] ?? 0);
  }
  return true;
}

export interface OpcoesDiagnostico {
  config: Config;
  paths: AppPaths;
  env?: NodeJS.ProcessEnv;
  versaoNode?: string;
  daemonRodando?: () => Promise<boolean>;
}

/** Verifica o ambiente: versões, executáveis, provedores em uso, permissões e daemon. */
export async function diagnosticar(o: OpcoesDiagnostico): Promise<ItemDiagnostico[]> {
  const env = o.env ?? process.env;
  const itens: ItemDiagnostico[] = [];
  const add = (nome: string, nivel: ItemDiagnostico['nivel'], detalhe: string) => itens.push({ nome, nivel, detalhe });

  const node = o.versaoNode ?? process.versions.node;
  add('node', versaoMinima(node, '22.13.0') ? 'ok' : 'erro', `${node}${versaoMinima(node, '22.13.0') ? '' : ' (requer ≥ 22.13)'}`);

  const git = encontrarExecutavel('git', env);
  if (!git) add('git', 'erro', 'não encontrado no PATH');
  else {
    const v = /(\d+\.\d+\.\d+)/.exec((await rodar(git, ['--version'], { timeoutMs: 10_000 })).stdout)?.[1] ?? '0';
    // merge-tree --write-tree (simulação de integração) chegou no 2.38.
    add('git', versaoMinima(v, '2.38.0') ? 'ok' : 'erro', `${v}${versaoMinima(v, '2.38.0') ? '' : ' (requer ≥ 2.38 para a integração)'}`);
  }

  const usados = new Set<string>([
    o.config.roteador.provedor,
    o.config.executor.padrao,
    ...Object.values(o.config.executor.por_complexidade),
    ...(o.config.integracao.executor ? [o.config.integracao.executor] : []),
  ]);

  if (usados.has('claude-cli')) {
    const claude = encontrarExecutavel('claude', env);
    if (!claude) add('claude', 'erro', 'Claude Code CLI não encontrado (necessário para o provedor/executor claude-cli)');
    else {
      const r = await rodar(claude, ['--version'], { timeoutMs: 15_000 }).catch(() => null);
      add('claude', r?.code === 0 ? 'ok' : 'aviso', r?.stdout.trim() || 'não respondeu a --version');
    }
  }

  if (usados.has('anthropic') || usados.has('sdk')) {
    let chave = '';
    let problema = '';
    try {
      chave = lerSegredo('ANTHROPIC_API_KEY', o.paths.config);
    } catch (e) {
      problema = (e as Error).message;
    }
    add('ANTHROPIC_API_KEY', chave ? 'ok' : 'erro', chave ? 'definida' : problema || 'ausente (variável de ambiente ou secrets.toml com permissão 600)');
  }

  if (usados.has('openai-compat') || usados.has('nativo')) {
    const cfg = o.config.openai_compat;
    try {
      const modelos = await listarModelos(cfg);
      const tem = modelos.includes(cfg.modelo);
      add('endpoint local', tem ? 'ok' : 'aviso', `${cfg.base_url} · ${modelos.length} modelo(s)${tem ? '' : ` · "${cfg.modelo}" não está na lista (ex.: ollama pull ${cfg.modelo})`}`);
    } catch (e) {
      add('endpoint local', 'erro', `${cfg.base_url} indisponível: ${(e as Error).message}`);
    }
  }

  const segredos = path.join(o.paths.config, 'secrets.toml');
  if (fs.existsSync(segredos) && process.platform !== 'win32') {
    const modo = fs.statSync(segredos).mode & 0o777;
    add('secrets.toml', modo & 0o077 ? 'erro' : 'ok', modo & 0o077 ? `permissão ${modo.toString(8)} (use chmod 600)` : 'permissão 600');
  }

  if (o.daemonRodando) {
    const vivo = await o.daemonRodando();
    add('daemon', vivo ? 'ok' : 'aviso', vivo ? 'rodando' : 'parado (inicia sozinho quando preciso)');
  }

  add('dados', 'ok', o.paths.data);
  return itens;
}
