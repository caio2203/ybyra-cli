import { prompt, renderizar } from '../prompts/index.js';
import { descreverStack, type StackDetectada } from './stack.js';
import type { Complexidade } from '../domain/tipos.js';

export interface DadosBrief {
  id: number;
  titulo: string;
  objetivo: string;
  complexidade: Complexidade;
  repo: string;
  worktree: string;
  branch: string;
  branchBase: string;
  stack: StackDetectada;
  /** Seção pronta de memória do projeto e tarefas em paralelo (pode ser vazia). */
  memoria?: string | undefined;
}

const ou = (s: string, alt: string) => (s.trim() ? `\`${s}\`` : alt);

export function montarBrief(d: DadosBrief): string {
  const semStack = d.stack.origem === 'nenhuma';
  return renderizar(prompt('brief'), {
    id: d.id,
    titulo: d.titulo,
    objetivo: d.objetivo.trim(),
    repo: d.repo,
    worktree: d.worktree,
    branch: d.branch,
    branch_base: d.branchBase,
    stack: descreverStack(d.stack),
    complexidade: d.complexidade,
    memoria: d.memoria ?? '',
    contexto_extra: d.stack.arquivoProjeto ? `- Configuração do projeto: ${d.stack.arquivoProjeto}` : '',
    restricoes_extra: semStack
      ? '- Nenhuma stack foi detectada: investigue o projeto e pergunte antes de rodar build ou instalação.'
      : d.stack.ignorar.length
        ? `- Ignore os diretórios: ${d.stack.ignorar.join(', ')}.`
        : '',
    cmd_preparar: ou(d.stack.comandos.preparar ?? '', '(não definido)'),
    cmd_build: ou(d.stack.comandos.build, '(não definido)'),
    cmd_test: semStack || !d.stack.comandos.test ? '(não definido: descubra e pergunte antes de rodar)' : d.stack.comandos.test,
    cmd_lint: ou(d.stack.comandos.lint, '(não definido)'),
  }).replace(/\n{3,}/g, '\n\n');
}
