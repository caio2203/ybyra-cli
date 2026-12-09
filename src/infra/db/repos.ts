import type { Db } from './db.js';
import {
  podeTransitar, STATUS_ABERTOS,
  type Integracao, type MensagemTarefa, type Papel, type StatusTarefa, type Tarefa, type TipoMensagem,
} from '../../domain/tipos.js';

export type NovaTarefa = Pick<Tarefa, 'titulo' | 'complexidade' | 'modelo' | 'executor' | 'repo_dir'> &
  Partial<Pick<Tarefa, 'brief' | 'stack_detectada' | 'status'>>;

type Atualizavel = Partial<Omit<Tarefa, 'id' | 'criado_em' | 'atualizado_em' | 'status'>>;

const AGORA = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export class TarefasRepo {
  constructor(private readonly db: Db) {}

  criar(t: NovaTarefa): Tarefa {
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO tasks (titulo, brief, complexidade, modelo, executor, status, repo_dir, stack_detectada)
       VALUES ($titulo, $brief, $complexidade, $modelo, $executor, $status, $repo_dir, $stack)`,
      {
        $titulo: t.titulo, $brief: t.brief ?? '', $complexidade: t.complexidade, $modelo: t.modelo,
        $executor: t.executor, $status: t.status ?? 'pendente', $repo_dir: t.repo_dir,
        $stack: t.stack_detectada ?? null,
      },
    );
    return this.obter(lastInsertRowid)!;
  }

  obter(id: number): Tarefa | undefined {
    return this.db.get<Tarefa>('SELECT * FROM tasks WHERE id = $id', { $id: id });
  }

  listar(filtro: { status?: StatusTarefa[]; repoDir?: string } = {}): Tarefa[] {
    const conds: string[] = [];
    const params: Record<string, string> = {};
    if (filtro.status?.length) {
      conds.push(`status IN (${filtro.status.map((_, i) => `$s${i}`).join(',')})`);
      filtro.status.forEach((s, i) => (params[`$s${i}`] = s));
    }
    if (filtro.repoDir) {
      conds.push('repo_dir = $repo');
      params['$repo'] = filtro.repoDir;
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    return this.db.all<Tarefa>(`SELECT * FROM tasks ${where} ORDER BY id`, params);
  }

  abertas(): Tarefa[] {
    return this.listar({ status: STATUS_ABERTOS });
  }

  atualizar(id: number, campos: Atualizavel): Tarefa {
    const chaves = Object.keys(campos).filter((k) => (campos as Record<string, unknown>)[k] !== undefined);
    if (chaves.length) {
      const sets = chaves.map((k) => `${k} = $${k}`).join(', ');
      const params: Record<string, string | number | null> = { $id: id };
      for (const k of chaves) params[`$${k}`] = (campos as Record<string, string | number | null>)[k] ?? null;
      this.db.run(`UPDATE tasks SET ${sets}, atualizado_em = ${AGORA} WHERE id = $id`, params);
    }
    return this.obter(id)!;
  }

  mudarStatus(id: number, para: StatusTarefa): Tarefa {
    const atual = this.obter(id);
    if (!atual) throw new Error(`Tarefa #${id} não existe`);
    if (!podeTransitar(atual.status, para)) {
      throw new Error(`Transição inválida da tarefa #${id}: ${atual.status} → ${para}`);
    }
    this.db.run(`UPDATE tasks SET status = $s, atualizado_em = ${AGORA} WHERE id = $id`, { $s: para, $id: id });
    return this.obter(id)!;
  }

  somarUso(id: number, entrada: number, saida: number, custo: number): void {
    this.db.run(
      `UPDATE tasks SET tokens_entrada = tokens_entrada + $e, tokens_saida = tokens_saida + $s,
       custo_estimado = custo_estimado + $c, atualizado_em = ${AGORA} WHERE id = $id`,
      { $e: entrada, $s: saida, $c: custo, $id: id },
    );
  }
}

export class MensagensRepo {
  constructor(private readonly db: Db) {}

  adicionar(taskId: number, tipo: TipoMensagem, conteudo: string, entregue = tipo !== 'complemento'): number {
    return this.db.run(
      'INSERT INTO task_messages (task_id, tipo, conteudo, entregue) VALUES ($t, $tipo, $c, $e)',
      { $t: taskId, $tipo: tipo, $c: conteudo, $e: entregue ? 1 : 0 },
    ).lastInsertRowid;
  }

  listar(taskId: number): MensagemTarefa[] {
    return this.db.all<MensagemTarefa>('SELECT * FROM task_messages WHERE task_id = $t ORDER BY id', { $t: taskId });
  }

  /** Retira da fila os complementos pendentes (marca como entregues). */
  consumirComplementos(taskId: number): MensagemTarefa[] {
    return this.db.tx(() => {
      const pend = this.db.all<MensagemTarefa>(
        `SELECT * FROM task_messages WHERE task_id = $t AND tipo = 'complemento' AND entregue = 0 ORDER BY id`,
        { $t: taskId },
      );
      if (pend.length) this.db.run(`UPDATE task_messages SET entregue = 1 WHERE task_id = $t AND tipo = 'complemento'`, { $t: taskId });
      return pend;
    });
  }
}

export interface RegistroUso {
  papel: Papel;
  modelo: string;
  tokensEntrada: number;
  tokensSaida: number;
  custo: number;
  taskId?: number | undefined;
  integracaoId?: number | undefined;
}

export type AgrupamentoCusto = 'dia' | 'modelo' | 'tarefa' | 'integracao' | 'papel';
export interface LinhaCusto {
  chave: string;
  chamadas: number;
  entrada: number;
  saida: number;
  custo: number;
}

export class UsoRepo {
  constructor(private readonly db: Db) {}

  registrar(u: RegistroUso): void {
    this.db.run(
      `INSERT INTO uso_modelo (task_id, integracao_id, papel, modelo, tokens_entrada, tokens_saida, custo_estimado)
       VALUES ($t, $i, $p, $m, $e, $s, $c)`,
      { $t: u.taskId ?? null, $i: u.integracaoId ?? null, $p: u.papel, $m: u.modelo, $e: u.tokensEntrada, $s: u.tokensSaida, $c: u.custo },
    );
  }

  /** Relatório agregado; `desde` no formato AAAA-MM-DD (inclusive). */
  relatorio(por: AgrupamentoCusto, desde?: string): LinhaCusto[] {
    const chave: Record<AgrupamentoCusto, string> = {
      dia: `substr(u.criado_em, 1, 10)`,
      modelo: `u.modelo`,
      papel: `u.papel`,
      tarefa: `CASE WHEN u.task_id IS NULL THEN '-' ELSE '#' || u.task_id || ' ' || COALESCE(t.titulo, '') END`,
      integracao: `CASE WHEN u.integracao_id IS NULL THEN '-' ELSE 'integração #' || u.integracao_id END`,
    };
    const filtro = por === 'tarefa' ? 'u.task_id IS NOT NULL' : por === 'integracao' ? 'u.integracao_id IS NOT NULL' : '1 = 1';
    return this.db.all<LinhaCusto>(
      `SELECT ${chave[por]} AS chave, COUNT(*) AS chamadas, SUM(u.tokens_entrada) AS entrada,
              SUM(u.tokens_saida) AS saida, SUM(u.custo_estimado) AS custo
       FROM uso_modelo u LEFT JOIN tasks t ON t.id = u.task_id
       WHERE ${filtro} AND ($desde IS NULL OR substr(u.criado_em, 1, 10) >= $desde)
       GROUP BY chave ORDER BY ${por === 'dia' ? 'chave DESC' : 'custo DESC, chave'}`,
      { $desde: desde ?? null },
    );
  }

  resumoPorDiaModelo(): Array<{ dia: string; modelo: string; entrada: number; saida: number; custo: number }> {
    return this.db.all(
      `SELECT substr(criado_em, 1, 10) AS dia, modelo, SUM(tokens_entrada) AS entrada,
              SUM(tokens_saida) AS saida, SUM(custo_estimado) AS custo
       FROM uso_modelo GROUP BY dia, modelo ORDER BY dia DESC, modelo`,
    );
  }
}

type IntegracaoAtualizavel = Partial<Omit<Integracao, 'id' | 'criado_em' | 'atualizado_em'>>;

export class IntegracoesRepo {
  constructor(private readonly db: Db) {}

  criar(i: Pick<Integracao, 'repo_dir' | 'branch_integracao' | 'branch_base' | 'base_sha'> & { tarefas: number[] }): Integracao {
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO integracoes (repo_dir, branch_integracao, branch_base, base_sha, tarefas_incluidas, status)
       VALUES ($r, $bi, $bb, $sha, $t, 'em_andamento')`,
      { $r: i.repo_dir, $bi: i.branch_integracao, $bb: i.branch_base, $sha: i.base_sha, $t: JSON.stringify(i.tarefas) },
    );
    return this.obter(lastInsertRowid)!;
  }

  obter(id: number): Integracao | undefined {
    return this.db.get<Integracao>('SELECT * FROM integracoes WHERE id = $id', { $id: id });
  }

  listar(filtro: { status?: string[]; repoDir?: string } = {}): Integracao[] {
    const conds: string[] = [];
    const params: Record<string, string> = {};
    if (filtro.status?.length) {
      conds.push(`status IN (${filtro.status.map((_, i) => `$s${i}`).join(',')})`);
      filtro.status.forEach((s, i) => (params[`$s${i}`] = s));
    }
    if (filtro.repoDir) {
      conds.push('repo_dir = $repo');
      params['$repo'] = filtro.repoDir;
    }
    return this.db.all<Integracao>(`SELECT * FROM integracoes ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY id`, params);
  }

  atualizar(id: number, campos: IntegracaoAtualizavel): Integracao {
    const chaves = Object.keys(campos).filter((k) => (campos as Record<string, unknown>)[k] !== undefined);
    if (chaves.length) {
      const params: Record<string, string | number | null> = { $id: id };
      for (const k of chaves) params[`$${k}`] = (campos as Record<string, string | number | null>)[k] ?? null;
      this.db.run(`UPDATE integracoes SET ${chaves.map((k) => `${k} = $${k}`).join(', ')}, atualizado_em = ${AGORA} WHERE id = $id`, params);
    }
    return this.obter(id)!;
  }
}

export const TIPOS_MEMORIA = ['tarefa', 'decisao', 'convencao', 'aprendizado', 'nota'] as const;
export type TipoMemoria = (typeof TIPOS_MEMORIA)[number];

export interface RegistroMemoria {
  id: number;
  repo_dir: string;
  tipo: TipoMemoria;
  conteudo: string;
  /** JSON: string[] */
  arquivos: string;
  task_id: number | null;
  integracao_id: number | null;
  fixada: number;
  usos: number;
  criado_em: string;
}

export class MemoriaRepo {
  constructor(private readonly db: Db) {}

  adicionar(m: Omit<RegistroMemoria, 'id' | 'criado_em' | 'usos'>): RegistroMemoria {
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO memoria (repo_dir, tipo, conteudo, arquivos, task_id, integracao_id, fixada)
       VALUES ($r, $t, $c, $a, $task, $int, $f)`,
      { $r: m.repo_dir, $t: m.tipo, $c: m.conteudo, $a: m.arquivos, $task: m.task_id, $int: m.integracao_id, $f: m.fixada },
    );
    return this.obter(lastInsertRowid)!;
  }

  obter(id: number): RegistroMemoria | undefined {
    return this.db.get<RegistroMemoria>('SELECT * FROM memoria WHERE id = $id', { $id: id });
  }

  /** Em ordem de criação (mais antiga primeiro). */
  listar(f: { repoDir?: string; tipos?: readonly TipoMemoria[] } = {}): RegistroMemoria[] {
    const conds: string[] = [];
    const params: Record<string, string> = {};
    if (f.repoDir) {
      conds.push('repo_dir = $repo');
      params['$repo'] = f.repoDir;
    }
    if (f.tipos?.length) {
      conds.push(`tipo IN (${f.tipos.map((_, i) => `$t${i}`).join(',')})`);
      f.tipos.forEach((t, i) => (params[`$t${i}`] = t));
    }
    return this.db.all<RegistroMemoria>(`SELECT * FROM memoria ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY id`, params);
  }

  fixar(id: number, fixada: boolean): RegistroMemoria | undefined {
    this.db.run('UPDATE memoria SET fixada = $f WHERE id = $id', { $f: fixada ? 1 : 0, $id: id });
    return this.obter(id);
  }

  remover(id: number): boolean {
    return this.db.run('DELETE FROM memoria WHERE id = $id', { $id: id }).changes > 0;
  }

  marcarUso(ids: number[]): void {
    for (const id of ids) this.db.run('UPDATE memoria SET usos = usos + 1 WHERE id = $id', { $id: id });
  }
}

export interface Repos {
  tarefas: TarefasRepo;
  mensagens: MensagensRepo;
  uso: UsoRepo;
  integracoes: IntegracoesRepo;
  memoria: MemoriaRepo;
}

export function criarRepos(db: Db): Repos {
  return {
    tarefas: new TarefasRepo(db), mensagens: new MensagensRepo(db), uso: new UsoRepo(db),
    integracoes: new IntegracoesRepo(db), memoria: new MemoriaRepo(db),
  };
}
