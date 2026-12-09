import type { Config } from '../infra/config/schema.js';
import type { Uso } from '../domain/tipos.js';

/** Custo informado pelo provedor tem prioridade; senão usa a tabela de preços (USD/MTok). */
export function custoDe(u: Uso, precos: Config['precos']): number {
  if (typeof u.custoUsd === 'number') return u.custoUsd;
  const p = precos[u.modelo] ?? Object.entries(precos).find(([k]) => u.modelo.startsWith(k))?.[1];
  if (!p) return 0;
  return (u.tokensEntrada * p.entrada + u.tokensSaida * p.saida) / 1_000_000;
}
