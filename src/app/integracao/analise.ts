import path from 'node:path';

/**
 * Detecção heurística de conflitos lógicos: mudanças que o Git mescla sem reclamar, mas que
 * provavelmente quebram juntas. Entrada: diff unificado de cada branch contra a base.
 */
export type TipoAchado = 'funcao' | 'nome_duplicado' | 'rota' | 'migracao' | 'config' | 'dependencia' | 'arquivo';

export interface Achado {
  tipo: TipoAchado;
  severidade: 'conflito' | 'aviso';
  tarefas: number[];
  detalhe: string;
}

export interface DiffTarefa {
  taskId: number;
  diff: string;
}

interface Arquivo {
  caminho: string;
  novo: boolean;
  adicionadas: string[];
  removidas: string[];
  contextos: string[];
}

export function parseDiff(diff: string): Arquivo[] {
  const arquivos: Arquivo[] = [];
  let atual: Arquivo | undefined;
  for (const linha of diff.replace(/\r\n/g, '\n').split('\n')) {
    if (linha.startsWith('diff --git ')) {
      const m = linha.match(/ b\/(.+)$/);
      atual = { caminho: m?.[1] ?? '', novo: false, adicionadas: [], removidas: [], contextos: [] };
      arquivos.push(atual);
    } else if (!atual) continue;
    else if (linha.startsWith('new file mode')) atual.novo = true;
    else if (linha.startsWith('+++ ') || linha.startsWith('--- ')) continue;
    else if (linha.startsWith('@@')) {
      const ctx = linha.replace(/^@@[^@]*@@\s?/, '').trim();
      if (ctx) atual.contextos.push(ctx);
    } else if (linha.startsWith('+')) atual.adicionadas.push(linha.slice(1));
    else if (linha.startsWith('-')) atual.removidas.push(linha.slice(1));
  }
  return arquivos;
}

const DEFINICOES = [
  /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/, // Go
  /\b(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/, // JS/TS
  /\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, // arrow
  /\bdef\s+([A-Za-z_]\w*)\s*\(/, // Python/Ruby
  /\bfn\s+([A-Za-z_]\w*)\s*[<(]/, // Rust
  /\b(?:class|interface|struct|enum|trait)\s+([A-Za-z_]\w*)/,
  /\btype\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/, // Go
  /\b(?:public|private|protected|internal)\s+(?:static\s+)?(?:final\s+)?(?:async\s+)?[\w<>[\],.?]+\s+([A-Za-z_]\w*)\s*\(/, // Java/C#
];

export function simbolosDefinidos(linhas: string[]): string[] {
  const out = new Set<string>();
  for (const l of linhas) {
    for (const re of DEFINICOES) {
      const m = l.match(re);
      if (m?.[1] && !['if', 'for', 'while', 'switch', 'return', 'new'].includes(m[1])) {
        out.add(m[1]);
        break;
      }
    }
  }
  return [...out];
}

const ROTAS = [
  /\b(?:get|post|put|patch|delete|options|head|all|route|handle|handlefunc|handler|mount)\s*\(\s*["'`]([^"'`\s]+)["'`]/i,
  /@(?:Get|Post|Put|Patch|Delete|Request)Mapping\s*\(\s*(?:value\s*=\s*|path\s*=\s*)?\{?\s*"([^"]+)"/,
  /@(?:app|router|bp|api)\.(?:get|post|put|patch|delete|route)\s*\(\s*["']([^"']+)["']/i,
  /["'`](?:GET|POST|PUT|PATCH|DELETE)\s+(\/[^"'`\s]*)["'`]/,
];

export function rotas(linhas: string[]): string[] {
  const out = new Set<string>();
  for (const l of linhas) {
    for (const re of ROTAS) {
      const m = l.match(re);
      if (m?.[1]?.startsWith('/')) out.add(m[1].replace(/\/+$/, '') || '/');
    }
  }
  return [...out];
}

const MANIFESTOS = /(^|\/)(package\.json|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|requirements[^/]*\.txt|pyproject\.toml|Pipfile|composer\.json|Gemfile|.*\.csproj)$/;
const LOCKS = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|go\.sum|Cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|Gemfile\.lock|bun\.lockb?)$/;
const CONFIGS = /(^|\/)(\.env[^/]*|[^/]*\.(ya?ml|toml|ini|properties|conf)|config[^/]*\.json|appsettings[^/]*\.json)$/i;
const MIGRACAO = /(^|\/)(migrations?|migrate|db\/migrate|alembic\/versions|flyway)(\/|$)/i;

/** Dependências declaradas em linhas adicionadas de um manifesto: nome → versão. */
export function dependencias(caminho: string, linhas: string[]): Map<string, string> {
  const deps = new Map<string, string>();
  const nome = path.posix.basename(caminho);
  for (const l of linhas) {
    let m: RegExpMatchArray | null = null;
    if (nome === 'package.json' || nome === 'composer.json') m = l.match(/^\s*"(@?[\w./-]+)"\s*:\s*"([~^<>=*\d][^"]*)"/);
    else if (nome === 'go.mod') m = l.match(/^\s*(?:require\s+)?([\w.-]+\.[\w./-]+)\s+(v[\w.+-]+)/);
    else if (/^requirements/.test(nome)) m = l.match(/^\s*([A-Za-z0-9_.-]+)\s*(?:\[[^\]]*\])?\s*([=<>!~]=?\s*[\w.*]+)/);
    else if (nome === 'Cargo.toml' || nome === 'pyproject.toml' || nome === 'Pipfile') m = l.match(/^\s*"?([\w.-]+)"?\s*=\s*(?:\{[^}]*version\s*=\s*)?"([^"]+)"/);
    else if (nome === 'Gemfile') m = l.match(/^\s*gem\s+["']([\w.-]+)["']\s*,\s*["']([^"']+)["']/);
    else if (nome === 'pom.xml' || nome.startsWith('build.gradle')) m = l.match(/["']([\w.-]+:[\w.-]+):([\w.-]+)["']/);
    if (m?.[1] && m[2] && !['name', 'version', 'description', 'main', 'type', 'module', 'go', 'edition'].includes(m[1])) deps.set(m[1], m[2].trim());
  }
  return deps;
}

function chavesConfig(linhas: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of linhas) {
    const m = l.match(/^\s*["']?([A-Za-z_][\w.-]*)["']?\s*[:=]\s*(.*?)\s*,?\s*$/);
    if (m?.[1] && m[2] !== undefined && m[2] !== '' && !m[2].startsWith('{') && !m[2].startsWith('[')) out.set(m[1], m[2]);
  }
  return out;
}

function prefixoMigracao(caminho: string): string | null {
  const m = path.posix.basename(caminho).match(/^(V?\d+)[_.-]/i);
  return m?.[1] ?? null;
}

/** Compara as branches duas a duas e devolve os achados (conflitos lógicos e avisos). */
export function analisarConflitosLogicos(diffs: DiffTarefa[]): Achado[] {
  const porTarefa = diffs.map((d) => ({ taskId: d.taskId, arquivos: parseDiff(d.diff) }));
  const achados: Achado[] = [];
  const add = (a: Achado) => {
    const chave = `${a.tipo}|${a.tarefas.join(',')}|${a.detalhe}`;
    if (!achados.some((x) => `${x.tipo}|${x.tarefas.join(',')}|${x.detalhe}` === chave)) achados.push(a);
  };

  for (let i = 0; i < porTarefa.length; i++) {
    for (let j = i + 1; j < porTarefa.length; j++) {
      const A = porTarefa[i]!;
      const B = porTarefa[j]!;
      const par = [A.taskId, B.taskId];
      const mapaB = new Map(B.arquivos.map((f) => [f.caminho, f]));

      for (const fa of A.arquivos) {
        const fb = mapaB.get(fa.caminho);
        if (!fb) continue;
        if (LOCKS.test(fa.caminho)) continue;
        // Mesma função/símbolo alterado nas duas branches, no mesmo arquivo.
        const sa = new Set([...simbolosDefinidos([...fa.adicionadas, ...fa.removidas, ...fa.contextos])]);
        const comuns = simbolosDefinidos([...fb.adicionadas, ...fb.removidas, ...fb.contextos]).filter((s) => sa.has(s));
        for (const s of comuns) add({ tipo: 'funcao', severidade: 'conflito', tarefas: par, detalhe: `${s} alterada nas duas branches (${fa.caminho})` });
        if (MANIFESTOS.test(fa.caminho)) {
          const da = dependencias(fa.caminho, fa.adicionadas);
          const db = dependencias(fb.caminho, fb.adicionadas);
          let incompat = false;
          for (const [nome, va] of da) {
            const vb = db.get(nome);
            if (vb !== undefined && vb !== va) {
              incompat = true;
              add({ tipo: 'dependencia', severidade: 'conflito', tarefas: par, detalhe: `${nome}: ${va} × ${vb} (${fa.caminho})` });
            }
          }
          if (!incompat) add({ tipo: 'dependencia', severidade: 'aviso', tarefas: par, detalhe: `as duas branches alteram ${fa.caminho}` });
        } else if (CONFIGS.test(fa.caminho)) {
          const ca = chavesConfig(fa.adicionadas);
          const cb = chavesConfig(fb.adicionadas);
          for (const [k, va] of ca) {
            const vb = cb.get(k);
            if (vb !== undefined) add({ tipo: 'config', severidade: vb === va ? 'aviso' : 'conflito', tarefas: par, detalhe: `${k} definida nas duas branches${vb === va ? '' : ` com valores diferentes (${va} × ${vb})`} (${fa.caminho})` });
          }
        } else if (!comuns.length) {
          add({ tipo: 'arquivo', severidade: 'aviso', tarefas: par, detalhe: `as duas branches alteram ${fa.caminho}` });
        }
      }

      // Mesmo nome definido nas duas branches em arquivos diferentes do mesmo diretório (duplicidade).
      const defsA = new Map<string, string>();
      for (const f of A.arquivos) for (const s of simbolosDefinidos(f.adicionadas)) defsA.set(`${path.posix.dirname(f.caminho)}::${s}`, f.caminho);
      for (const f of B.arquivos) {
        for (const s of simbolosDefinidos(f.adicionadas)) {
          const outro = defsA.get(`${path.posix.dirname(f.caminho)}::${s}`);
          if (outro && outro !== f.caminho) add({ tipo: 'nome_duplicado', severidade: 'conflito', tarefas: par, detalhe: `${s} definido em ${outro} e em ${f.caminho}` });
        }
      }

      // Mesma rota registrada nas duas branches.
      const ra = new Set(A.arquivos.flatMap((f) => rotas(f.adicionadas)));
      for (const r of new Set(B.arquivos.flatMap((f) => rotas(f.adicionadas)))) {
        if (ra.has(r)) add({ tipo: 'rota', severidade: 'conflito', tarefas: par, detalhe: `rota ${r} registrada nas duas branches` });
      }

      // Migrações novas nas duas branches.
      const ma = A.arquivos.filter((f) => f.novo && MIGRACAO.test(f.caminho));
      const mb = B.arquivos.filter((f) => f.novo && MIGRACAO.test(f.caminho));
      if (ma.length && mb.length) {
        const pa = new Map(ma.map((f) => [prefixoMigracao(f.caminho), f.caminho]));
        let repetida = false;
        for (const f of mb) {
          const p = prefixoMigracao(f.caminho);
          if (p && pa.has(p)) {
            repetida = true;
            add({ tipo: 'migracao', severidade: 'conflito', tarefas: par, detalhe: `numeração ${p} repetida: ${pa.get(p)} e ${f.caminho}` });
          }
        }
        if (!repetida) add({ tipo: 'migracao', severidade: 'aviso', tarefas: par, detalhe: 'as duas branches criam migrações: confira a ordem' });
      }
    }
  }
  return achados;
}

/**
 * Ordem de integração: primeiro quem mexe em dependências e migrações (fundação),
 * depois quem tem menos conflitos; empate pela ordem de criação.
 */
export function ordemIntegracao(diffs: DiffTarefa[], achados: Achado[]): number[] {
  const fundacao = (d: DiffTarefa) => parseDiff(d.diff).some((f) => MANIFESTOS.test(f.caminho) || MIGRACAO.test(f.caminho));
  const conflitos = (id: number) => achados.filter((a) => a.severidade === 'conflito' && a.tarefas.includes(id)).length;
  return [...diffs]
    .sort((a, b) => Number(fundacao(b)) - Number(fundacao(a)) || conflitos(a.taskId) - conflitos(b.taskId) || a.taskId - b.taskId)
    .map((d) => d.taskId);
}
