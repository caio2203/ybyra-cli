import fs from 'node:fs';
import path from 'node:path';
import { migracoes as todas, type Migracao } from './migrations/index.js';
import { carregarSqlite } from './sqlite.js';

export type Valor = string | number | bigint | null | Uint8Array;
export type Params = Record<string, Valor | undefined>;

/** Adaptador mínimo: o resto do código não conhece o driver. */
export interface Db {
  exec(sql: string): void;
  run(sql: string, params?: Params): { changes: number; lastInsertRowid: number };
  get<T>(sql: string, params?: Params): T | undefined;
  all<T>(sql: string, params?: Params): T[];
  tx<T>(fn: () => T): T;
  close(): void;
}

/** Remove chaves undefined (node:sqlite rejeita) */
function limpar(p?: Params): Record<string, Valor> {
  const out: Record<string, Valor> = {};
  if (p) for (const [k, v] of Object.entries(p)) if (v !== undefined) out[k] = v;
  return out;
}

export function abrirDb(arquivo: string, migracoes: Migracao[] = todas): Db {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const { DatabaseSync } = carregarSqlite();
  const raw = new DatabaseSync(arquivo);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  const db: Db = {
    exec: (sql) => raw.exec(sql),
    run(sql, params) {
      const r = raw.prepare(sql).run(limpar(params));
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    get: <T,>(sql: string, params?: Params) => raw.prepare(sql).get(limpar(params)) as T | undefined,
    all: <T,>(sql: string, params?: Params) => raw.prepare(sql).all(limpar(params)) as T[],
    tx(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const r = fn();
        raw.exec('COMMIT');
        return r;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
    close: () => raw.close(),
  };
  migrar(db, migracoes);
  return db;
}

export function migrar(db: Db, migracoes: Migracao[]): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    versao INTEGER PRIMARY KEY, nome TEXT NOT NULL,
    aplicada_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  const atual = db.get<{ v: number | null }>('SELECT MAX(versao) AS v FROM schema_migrations')?.v ?? 0;
  let aplicadas = 0;
  for (const m of [...migracoes].sort((a, b) => a.versao - b.versao)) {
    if (m.versao <= atual) continue;
    db.tx(() => {
      db.exec(m.sql);
      db.run('INSERT INTO schema_migrations (versao, nome) VALUES ($v, $n)', { $v: m.versao, $n: m.nome });
    });
    aplicadas++;
  }
  return aplicadas;
}
