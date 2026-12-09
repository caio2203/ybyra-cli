import { styleText } from 'node:util';

const s = (f: Parameters<typeof styleText>[0]) => (t: string) => styleText(f, t);
export const cor = {
  verde: s('green'), vermelho: s('red'), amarelo: s('yellow'), ciano: s('cyan'), fraco: s('dim'), negrito: s('bold'),
};

export function fmtCusto(v: number): string {
  return `US$ ${v.toFixed(v < 0.01 && v > 0 ? 4 : 2)}`;
}

const visivel = (t: string) => t.replace(/\x1b\[[0-9;]*m/g, '').length;

export function tabela(cab: string[], linhas: string[][]): string {
  const larg = cab.map((c, i) => Math.max(visivel(c), ...linhas.map((l) => visivel(l[i] ?? ''))));
  const fmt = (l: string[]) => l.map((c, i) => c + ' '.repeat(larg[i]! - visivel(c))).join('  ').trimEnd();
  return [cor.negrito(fmt(cab)), ...linhas.map(fmt)].join('\n');
}

export async function lerStdin(): Promise<string> {
  let d = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) d += c;
  return d;
}
