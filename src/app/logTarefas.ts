import fs from 'node:fs';
import path from 'node:path';
import type { Barramento } from './eventos.js';

export interface LinhaLog {
  em: string;
  tipo: string;
  texto: string;
}

/** Log de eventos por tarefa em JSONL (state/tarefas/<id>.jsonl): base de `yy logs <id> -f`. */
export class LogTarefas {
  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  arquivo(id: number): string {
    return path.join(this.dir, `${id}.jsonl`);
  }

  escrever(id: number, tipo: string, texto: string): LinhaLog {
    const l: LinhaLog = { em: new Date().toISOString(), tipo, texto };
    fs.appendFileSync(this.arquivo(id), JSON.stringify(l) + '\n');
    return l;
  }

  ler(id: number, ultimas?: number): LinhaLog[] {
    const f = this.arquivo(id);
    if (!fs.existsSync(f)) return [];
    const linhas = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LinhaLog);
    return ultimas ? linhas.slice(-ultimas) : linhas;
  }

  /** Assina o barramento e grava os eventos relevantes de cada tarefa. */
  assinar(bus: Barramento): () => void {
    const offs = [
      bus.on('agente.evento', (d) => this.escrever(d.taskId, d.evento.tipo, d.evento.conteudo)),
      bus.on('tarefa.status', (d) => this.escrever(d.taskId, 'status', `${d.de} → ${d.para}${d.motivo ? ` (${d.motivo})` : ''}`)),
      bus.on('tarefa.criada', (d) => this.escrever(d.taskId, 'criada', `${d.titulo} (${d.branch})`)),
      bus.on('confirmacao.pedida', (d) => this.escrever(d.taskId, 'confirmacao', `[${d.id}] ${d.comando} — ${d.motivo}`)),
      bus.on('confirmacao.respondida', (d) => this.escrever(d.taskId, 'confirmacao', `[${d.id}] ${d.permitir ? 'permitido' : 'negado'} (${d.por})`)),
    ];
    return () => offs.forEach((f) => f());
  }
}
