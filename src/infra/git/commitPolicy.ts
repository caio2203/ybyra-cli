/**
 * Regra única contra rastros de atribuição automática em commits, merges, branches e tags.
 * Espelhada em .githooks/commit-msg — mantenha as duas em sincronia (há teste para isso).
 */
export interface Violacao {
  regra: string;
  trecho: string;
}

const REGRAS: Array<{ regra: string; re: RegExp }> = [
  { regra: 'trailer de coautoria', re: /co-authored-by/i },
  { regra: 'texto "generated with"', re: /generated with/i },
  { regra: 'menção a Claude', re: /claude/i },
  { regra: 'menção a Anthropic', re: /anthropic/i },
  { regra: 'termo "AI"', re: /(^|[^\p{L}\p{N}])AI(?=[^\p{L}\p{N}]|$)/mu },
  { regra: 'trailer de atribuição', re: /^(assisted|generated)-by:/im },
  { regra: 'emoji de robô', re: /\u{1F916}/u },
];

export function verificarTexto(texto: string): Violacao[] {
  const limpo = texto.replace(/\r\n/g, '\n').split('\n').filter((l) => !l.startsWith('#')).join('\n');
  const out: Violacao[] = [];
  for (const { regra, re } of REGRAS) {
    const m = limpo.match(re);
    if (m) out.push({ regra, trecho: m[0].trim() });
  }
  return out;
}

export class PoliticaCommitError extends Error {
  constructor(public readonly violacoes: Violacao[], alvo: string) {
    super(`${alvo} rejeitado(a) pela política de commits: ${violacoes.map((v) => v.regra).join(', ')}`);
  }
}

export function exigirMensagemValida(mensagem: string, alvo = 'Mensagem de commit'): void {
  if (!mensagem.trim()) throw new PoliticaCommitError([{ regra: 'mensagem vazia', trecho: '' }], alvo);
  const v = verificarTexto(mensagem);
  if (v.length) throw new PoliticaCommitError(v, alvo);
}

export function exigirNomeRefValido(nome: string): void {
  exigirMensagemValida(nome, `Nome de ref "${nome}"`);
}
