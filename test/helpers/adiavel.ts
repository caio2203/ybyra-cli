export interface Adiavel<T = void> {
  promessa: Promise<T>;
  resolver: (v: T) => void;
}
export function adiavel<T = void>(): Adiavel<T> {
  let resolver!: (v: T) => void;
  const promessa = new Promise<T>((r) => (resolver = r));
  return { promessa, resolver };
}
export async function ate(cond: () => boolean, ms = 5000): Promise<void> {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error('condição não atingida a tempo');
    await new Promise((r) => setTimeout(r, 10));
  }
}
