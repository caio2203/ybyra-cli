import fs from 'node:fs';
import path from 'node:path';
import { packageRoot } from '../infra/config/load.js';

/** Prompts versionados em src/prompts/<nome>.v<N>.md. */
export const VERSOES = { roteador: 1, agente: 1, brief: 1, integracao: 1 } as const;
export type NomePrompt = keyof typeof VERSOES;

const cache = new Map<string, string>();

export function prompt(nome: NomePrompt): string {
  const arquivo = `${nome}.v${VERSOES[nome]}.md`;
  let t = cache.get(arquivo);
  if (t === undefined) {
    t = fs.readFileSync(path.join(packageRoot(), 'src', 'prompts', arquivo), 'utf8').replace(/\r\n/g, '\n');
    cache.set(arquivo, t);
  }
  return t;
}

export function renderizar(modelo: string, vars: Record<string, string | number>): string {
  return modelo.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in vars)) throw new Error(`Variável de prompt ausente: ${k}`);
    return String(vars[k]);
  });
}
