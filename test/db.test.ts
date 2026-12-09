import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { abrirDb, migrar } from '../src/infra/db/db.js';
import { criarRepos } from '../src/infra/db/repos.js';
import { migracoes } from '../src/infra/db/migrations/index.js';
import { tmpDir } from './helpers/git.js';

const novo = () => {
  const db = abrirDb(path.join(tmpDir(), 'x.db'));
  return { db, ...criarRepos(db) };
};

describe('banco', () => {
  it('aplica migrações uma vez, em WAL', () => {
    const { db } = novo();
    expect(db.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('wal');
    expect(db.all('SELECT * FROM schema_migrations')).toHaveLength(migracoes.length);
    expect(migrar(db, migracoes)).toBe(0);
  });

  it('cria tarefa e respeita o ciclo de status', () => {
    const { tarefas } = novo();
    const t = tarefas.criar({ titulo: 'x', complexidade: 'baixa', modelo: 'm', executor: 'mock', repo_dir: '/r' });
    expect(t.status).toBe('pendente');
    expect(tarefas.mudarStatus(t.id, 'ativa').status).toBe('ativa');
    expect(tarefas.mudarStatus(t.id, 'aguardando_merge').status).toBe('aguardando_merge');
    expect(() => tarefas.mudarStatus(t.id, 'pendente')).toThrow(/Transição inválida/);
    tarefas.mudarStatus(t.id, 'cancelada');
    expect(() => tarefas.mudarStatus(t.id, 'ativa')).toThrow();
  });

  it('fila de complementos entrega uma única vez', () => {
    const { tarefas, mensagens } = novo();
    const t = tarefas.criar({ titulo: 'x', complexidade: 'baixa', modelo: 'm', executor: 'mock', repo_dir: '/r' });
    mensagens.adicionar(t.id, 'complemento', 'a');
    mensagens.adicionar(t.id, 'complemento', 'b');
    mensagens.adicionar(t.id, 'evento', 'e');
    expect(mensagens.consumirComplementos(t.id).map((m) => m.conteudo)).toEqual(['a', 'b']);
    expect(mensagens.consumirComplementos(t.id)).toEqual([]);
  });

  it('uso agrega por dia e modelo', () => {
    const { uso } = novo();
    uso.registrar({ papel: 'roteador', modelo: 'h', tokensEntrada: 10, tokensSaida: 1, custo: 0.1 });
    uso.registrar({ papel: 'agente', modelo: 'h', tokensEntrada: 5, tokensSaida: 2, custo: 0.2 });
    const [l] = uso.resumoPorDiaModelo();
    expect(l).toMatchObject({ modelo: 'h', entrada: 15, saida: 3 });
    expect(l!.custo).toBeCloseTo(0.3);
  });
});
