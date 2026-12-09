/** Migrações versionadas. Nunca edite uma migração já publicada: crie a próxima. */
export interface Migracao {
  versao: number;
  nome: string;
  sql: string;
}

export const migracoes: Migracao[] = [
  {
    versao: 1,
    nome: 'inicial',
    sql: `
CREATE TABLE tasks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  titulo          TEXT NOT NULL,
  brief           TEXT NOT NULL DEFAULT '',
  complexidade    TEXT NOT NULL CHECK (complexidade IN ('baixa','media','alta')),
  modelo          TEXT NOT NULL,
  executor        TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pendente','ativa','aguardando_merge','em_integracao','concluida','falhou','cancelada')),
  repo_dir        TEXT NOT NULL,
  branch_base     TEXT,
  branch_tarefa   TEXT,
  worktree_dir    TEXT,
  stack_detectada TEXT,
  resultado       TEXT,
  resumo_agente   TEXT,
  sessao_agente   TEXT,
  tokens_entrada  INTEGER NOT NULL DEFAULT 0,
  tokens_saida    INTEGER NOT NULL DEFAULT 0,
  custo_estimado  REAL NOT NULL DEFAULT 0,
  criado_em       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX tasks_status ON tasks(status);

CREATE TABLE task_messages (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tipo      TEXT NOT NULL CHECK (tipo IN ('pedido','complemento','evento','confirmacao','resumo','erro')),
  conteudo  TEXT NOT NULL,
  entregue  INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX task_messages_task ON task_messages(task_id, entregue);

CREATE TABLE integracoes (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_dir          TEXT NOT NULL,
  branch_integracao TEXT NOT NULL,
  branch_base       TEXT NOT NULL,
  worktree_dir      TEXT,
  tarefas_incluidas TEXT NOT NULL DEFAULT '[]',
  conflitos         TEXT NOT NULL DEFAULT '[]',
  ajustes           TEXT NOT NULL DEFAULT '[]',
  resultado_testes  TEXT,
  status            TEXT NOT NULL CHECK (status IN ('em_andamento','aguardando_aprovacao','aprovada','falhou','descartada')),
  commit_final      TEXT,
  criado_em         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE uso_modelo (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  integracao_id  INTEGER REFERENCES integracoes(id) ON DELETE SET NULL,
  papel          TEXT NOT NULL CHECK (papel IN ('roteador','agente','integracao')),
  modelo         TEXT NOT NULL,
  tokens_entrada INTEGER NOT NULL DEFAULT 0,
  tokens_saida   INTEGER NOT NULL DEFAULT 0,
  custo_estimado REAL NOT NULL DEFAULT 0,
  criado_em      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX uso_modelo_data ON uso_modelo(criado_em);
`,
  },
  {
    versao: 2,
    nome: 'fila_de_execucao',
    sql: `
-- 1 = pronta para o agendador rodar; 0 = parada (ex.: aguardando resposta do desenvolvedor).
ALTER TABLE tasks ADD COLUMN na_fila INTEGER NOT NULL DEFAULT 0;
CREATE INDEX tasks_fila ON tasks(status, na_fila);
`,
  },
  {
    versao: 3,
    nome: 'integracao_detalhes',
    sql: `
ALTER TABLE integracoes ADD COLUMN base_sha TEXT;
ALTER TABLE integracoes ADD COLUMN analise TEXT;
ALTER TABLE integracoes ADD COLUMN resumo TEXT;
ALTER TABLE integracoes ADD COLUMN culpado TEXT;
CREATE INDEX integracoes_status ON integracoes(status);
`,
  },
  {
    versao: 4,
    nome: 'memoria',
    sql: `
CREATE TABLE memoria (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_dir      TEXT NOT NULL,
  tipo          TEXT NOT NULL CHECK (tipo IN ('tarefa','decisao','convencao','aprendizado','nota')),
  conteudo      TEXT NOT NULL,
  arquivos      TEXT NOT NULL DEFAULT '[]',
  task_id       INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  integracao_id INTEGER REFERENCES integracoes(id) ON DELETE SET NULL,
  fixada        INTEGER NOT NULL DEFAULT 0,
  usos          INTEGER NOT NULL DEFAULT 0,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX memoria_repo ON memoria(repo_dir, tipo);
`,
  },
];
