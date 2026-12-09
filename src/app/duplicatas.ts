import type { Tarefa } from '../domain/tipos.js';

/** Palavras que não distinguem um pedido de outro (pt/en + verbos genéricos de tarefa). */
const VAZIAS = new Set(
  `a o as os um uma uns umas de da do das dos em no na nos nas por para pra com sem que e ou se ao aos à às
   isso esse essa este esta aquele aquela também mais muito pouco todo toda todos todas nao não sim
   the an and or of to in on for with from by is are be this that it as at
   adiciona adicionar adicione cria criar crie faz fazer faça implementa implementar implemente
   ajusta ajustar ajuste muda mudar mude atualiza atualizar atualize coloca colocar coloque
   add create make implement update change fix new novo nova quero preciso precisa favor
   teste testes test tests funcao function arquivo file`.split(/\s+/),
);

/** Normaliza: minúsculas, sem acentos, sem palavras vazias, plural simples removido. */
export function termos(texto: string): Set<string> {
  return new Set(
    texto
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((p) => p.length >= 3 && !VAZIAS.has(p))
      .map((p) => (p.length > 4 && p.endsWith('s') && !p.endsWith('ss') ? p.slice(0, -1) : p)),
  );
}

/**
 * Similaridade entre dois pedidos: coeficiente de sobreposição (|A∩B| / min(|A|,|B|)),
 * que tolera um pedido curto contido num brief longo. Pedidos com menos de 2 termos não comparam.
 */
export function similaridade(a: Set<string>, b: Set<string>): number {
  const menor = Math.min(a.size, b.size);
  if (menor < 2) return 0;
  let comum = 0;
  for (const t of a) if (b.has(t)) comum++;
  return comum / menor;
}

export interface Duplicata {
  tarefa: Tarefa;
  similaridade: number;
}

/** Tarefa aberta (mesmo repositório) que parece o mesmo pedido; null se nenhuma passa do limiar. */
export function procurarDuplicata(nova: { titulo: string; brief: string; mensagem?: string }, abertas: Tarefa[], limiar: number): Duplicata | null {
  if (limiar <= 0) return null;
  const tNova = termos(`${nova.titulo} ${nova.mensagem ?? nova.brief}`);
  let melhor: Duplicata | null = null;
  for (const t of abertas) {
    // Compara título com título e o pedido com título + brief: o maior vale.
    const s = Math.max(similaridade(termos(nova.titulo), termos(t.titulo)), similaridade(tNova, termos(`${t.titulo} ${t.brief}`)));
    if (s >= limiar && (!melhor || s > melhor.similaridade)) melhor = { tarefa: t, similaridade: s };
  }
  return melhor;
}
