import type { StackDetectada } from '../stack.js';
import type { Shell } from '../../infra/shell.js';

export type Etapa = 'preparar' | 'build' | 'lint' | 'test';

export interface PassoVerificacao {
  etapa: Etapa;
  comando: string;
  ok: boolean;
  codigo: number | null;
  /** Final da saída (stdout + stderr), para diagnóstico. */
  saida: string;
}

export interface ResultadoVerificacao {
  ok: boolean;
  passos: PassoVerificacao[];
  avisos: string[];
}

const CAUDA = 4000;

/**
 * Verificação feita pelo próprio sistema (não confia no relato do agente):
 * roda build, lint e testes do projeto no diretório informado.
 */
export async function verificar(
  dir: string,
  stack: StackDetectada,
  shell: Shell,
  o: { etapas?: Etapa[]; timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<ResultadoVerificacao> {
  const passos: PassoVerificacao[] = [];
  const avisos: string[] = [];
  for (const etapa of o.etapas ?? (['preparar', 'build', 'lint', 'test'] as Etapa[])) {
    const comando = (stack.comandos[etapa] ?? '').trim();
    if (!comando) {
      if (etapa === 'test') avisos.push('nenhum comando de teste definido: configure em .ybyra.toml');
      continue;
    }
    const r = await shell.executar(comando, { cwd: dir, timeoutMs: o.timeoutMs, ...(o.signal ? { signal: o.signal } : {}) });
    const saida = `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`.trim();
    passos.push({ etapa, comando, ok: r.code === 0 && !r.abortado, codigo: r.code, saida: saida.slice(-CAUDA) });
    if (r.abortado || (etapa === 'preparar' && r.code !== 0)) break;
  }
  return { ok: passos.every((p) => p.ok), passos, avisos };
}

export function descreverVerificacao(v: ResultadoVerificacao): string {
  const linhas = v.passos.map((p) => `- ${p.etapa}: ${p.ok ? 'ok' : `FALHOU (código ${p.codigo})`} — \`${p.comando}\`` +
    (p.ok || !p.saida ? '' : `\n\n\`\`\`\n${p.saida.slice(-1500)}\n\`\`\``));
  return [...linhas, ...v.avisos.map((a) => `- aviso: ${a}`)].join('\n') || '- nenhum comando de verificação definido';
}
