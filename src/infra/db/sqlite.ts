import { createRequire } from 'node:module';

type SqliteModule = typeof import('node:sqlite');

/**
 * Carrega node:sqlite silenciando apenas o ExperimentalWarning dele (Node 22).
 * Ver docs/decisoes.md (D-002).
 */
export function carregarSqlite(): SqliteModule {
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const msg = typeof warning === 'string' ? warning : warning.message;
    if (/SQLite/i.test(msg)) return;
    return (original as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)('node:sqlite') as SqliteModule;
  } finally {
    process.emitWarning = original;
  }
}
