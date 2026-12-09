import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';
import { z } from 'zod';
import { defaultFile } from '../infra/config/load.js';

const Comandos = z.object({
  /** Instala dependências antes do build (worktrees nascem sem elas). */
  preparar: z.string().optional(),
  build: z.string().optional(),
  test: z.string().optional(),
  lint: z.string().optional(),
});

const DetectorSchema = Comandos.extend({
  nome: z.string(),
  linguagem: z.string(),
  arquivos: z.array(z.string()).min(1),
  ignorar: z.array(z.string()).default([]),
  variante: z.array(Comandos.extend({ quando: z.string() })).default([]),
});
const DetectoresSchema = z.object({ detector: z.array(DetectorSchema) });
export type Detector = z.infer<typeof DetectorSchema>;

const SO = z.enum(['linux', 'windows', 'macos']);
const ProjetoSchema = z.object({
  comandos: Comandos.extend({
    linux: Comandos.optional(),
    windows: Comandos.optional(),
    macos: Comandos.optional(),
  }).optional(),
  ignorar: z.array(z.string()).optional(),
  permitidos: z.array(z.string()).optional(),
  stack: z.string().optional(),
});
export type ConfigProjeto = z.infer<typeof ProjetoSchema>;

export interface StackDetectada {
  /** Nomes dos detectores que casaram, por prioridade. Vazio = sem detecção. */
  stacks: string[];
  linguagens: string[];
  comandos: { preparar?: string; build: string; test: string; lint: string };
  ignorar: string[];
  permitidos: string[];
  /** Origem dos comandos: detecção automática, arquivo do projeto, ou nenhuma. */
  origem: 'deteccao' | 'projeto' | 'nenhuma';
  arquivoProjeto?: string | undefined;
}

export const ARQUIVOS_PROJETO = ['.ybyra.toml', '.rt.toml'];

export function carregarDetectores(dirConfig?: string): Detector[] {
  const user = dirConfig ? path.join(dirConfig, 'detectors.toml') : undefined;
  const arquivo = user && fs.existsSync(user) ? user : defaultFile('detectors.toml');
  return parseDetectores(fs.readFileSync(arquivo, 'utf8'), arquivo);
}

export function parseDetectores(texto: string, origem = 'detectors.toml'): Detector[] {
  const r = DetectoresSchema.safeParse(parse(texto));
  if (!r.success) throw new Error(`detectors inválido (${origem}): ${r.error.message}`);
  return r.data.detector;
}

function casa(arquivos: string[], padrao: string): boolean {
  if (!padrao.includes('*')) {
    // Windows/macOS: sistema de arquivos insensível; Linux: exato.
    return process.platform === 'linux' ? arquivos.includes(padrao) : arquivos.some((a) => a.toLowerCase() === padrao.toLowerCase());
  }
  const re = new RegExp('^' + padrao.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
  return arquivos.some((a) => re.test(a));
}

function soAtual(): z.infer<typeof SO> {
  return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
}

export function detectarStack(dir: string, detectores: Detector[], so = soAtual()): StackDetectada {
  const arquivos = fs.readdirSync(dir);
  const casados = detectores.filter((d) => d.arquivos.some((p) => casa(arquivos, p)));
  const base: StackDetectada = {
    stacks: casados.map((d) => d.nome),
    linguagens: [...new Set(casados.map((d) => d.linguagem))],
    comandos: { build: '', test: '', lint: '' },
    ignorar: [...new Set(casados.flatMap((d) => d.ignorar))],
    permitidos: [],
    origem: casados.length ? 'deteccao' : 'nenhuma',
  };
  const principal = casados[0];
  if (principal) {
    let cmd = { preparar: principal.preparar ?? '', build: principal.build ?? '', test: principal.test ?? '', lint: principal.lint ?? '' };
    for (const v of principal.variante) {
      if (casa(arquivos, v.quando)) cmd = { preparar: v.preparar ?? cmd.preparar, build: v.build ?? cmd.build, test: v.test ?? cmd.test, lint: v.lint ?? cmd.lint };
    }
    base.comandos = cmd;
  }
  return aplicarProjeto(dir, base, so);
}

function aplicarProjeto(dir: string, s: StackDetectada, so: z.infer<typeof SO>): StackDetectada {
  const nome = ARQUIVOS_PROJETO.find((n) => fs.existsSync(path.join(dir, n)));
  if (!nome) return s;
  const arquivo = path.join(dir, nome);
  const r = ProjetoSchema.safeParse(parse(fs.readFileSync(arquivo, 'utf8')));
  if (!r.success) throw new Error(`${nome} inválido: ${r.error.message}`);
  const p = r.data;
  const geral = p.comandos ?? {};
  const porSo = geral[so] ?? {};
  const pick = (k: 'build' | 'test' | 'lint') => porSo[k] ?? geral[k] ?? s.comandos[k];
  const preparar = porSo.preparar ?? geral.preparar ?? s.comandos.preparar;
  return {
    ...s,
    stacks: p.stack ? [p.stack, ...s.stacks.filter((x) => x !== p.stack)] : s.stacks,
    comandos: { ...(preparar ? { preparar } : {}), build: pick('build'), test: pick('test'), lint: pick('lint') },
    ignorar: p.ignorar ?? s.ignorar,
    permitidos: p.permitidos ?? [],
    origem: 'projeto',
    arquivoProjeto: arquivo,
  };
}

export function descreverStack(s: StackDetectada): string {
  if (s.origem === 'nenhuma') return 'nenhuma stack detectada';
  const nomes = s.stacks.length ? s.stacks.join(', ') : 'definida pelo projeto';
  return `${nomes}${s.linguagens.length ? ` (${s.linguagens.join(', ')})` : ''}`;
}
