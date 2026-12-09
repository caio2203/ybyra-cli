import path from 'node:path';
import { isInside } from '../infra/platform/paths.js';

/**
 * Política única de ferramentas dos agentes, usada pelos três executores:
 * - claude-cli: via hook PreToolUse (processo `ybyra hook pre-tool`);
 * - sdk: via hook em processo;
 * - nativo: direto nas ferramentas próprias.
 */
export type Decisao = { acao: 'permitir' } | { acao: 'confirmar'; motivo: string } | { acao: 'negar'; motivo: string };

export type TipoShell = 'bash' | 'powershell';

export interface ContextoPolitica {
  worktree: string;
  /** Sem stack detectada: build/instalação exigem confirmação. */
  stackDetectada: boolean;
  /** Prefixos de comando liberados pelo .ybyra.toml do projeto. */
  permitidos: string[];
  shell: TipoShell;
}

interface Regra {
  re: RegExp;
  motivo: string;
}

/** Comandos perigosos: sempre exigem confirmação do desenvolvedor. */
const PERIGOSOS: Record<TipoShell | 'ambos', Regra[]> = {
  ambos: [
    { re: /\b(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)\b[^|]*\|\s*(sh|bash|zsh|iex|invoke-expression|pwsh|powershell)\b/i, motivo: 'baixa e executa script remoto' },
    { re: /\b(npm|pnpm|yarn|cargo|twine|gem|dotnet\s+nuget)\s+publish\b|\bmvn\b.*\bdeploy\b/i, motivo: 'publicação de pacote' },
    { re: /\bdocker\s+(system|volume|image|container)\s+prune\b|\bdocker\s+rm\s+-f\b/i, motivo: 'remoção de recursos do Docker' },
    { re: /\b(psql|mysql|sqlite3|mongo(sh)?)\b.*\b(drop\s+(database|table)|truncate)\b/i, motivo: 'destrói dados de banco' },
  ],
  bash: [
    { re: /\brm\s+(-[a-z]*r[a-z]*\s+-?[a-z]*f|-[a-z]*f[a-z]*\s+-?[a-z]*r|-[a-z]*(rf|fr)[a-z]*|--recursive\b.*--force|--force\b.*--recursive)/i, motivo: 'remoção recursiva forçada (rm -rf)' },
    { re: /(^|[;&|]\s*|\s)(sudo|su|doas|pkexec)\s/, motivo: 'elevação de privilégio' },
    { re: /\b(mkfs(\.\w+)?|fdisk|parted|wipefs)\b|\bdd\s+[^|]*\bof=\/dev\//, motivo: 'operação de disco' },
    { re: /\b(shutdown|reboot|poweroff|halt)\b|\binit\s+[06]\b/, motivo: 'desliga ou reinicia o sistema' },
    { re: /\bchmod\s+(-R\s+)?[0-7]*777\b|\bchown\s+-R\b/, motivo: 'permissões amplas/recursivas' },
    { re: /\bfind\b.*\s-delete\b|\bfind\b.*-exec\s+rm\b/, motivo: 'remoção em massa via find' },
    { re: /\bkill(all)?\s+-9\s+-1\b|:\(\)\s*\{\s*:\|:&\s*\};:/, motivo: 'mata todos os processos' },
    { re: />\s*\/dev\/(sd|nvme|hd)/, motivo: 'escrita direta em disco' },
  ],
  powershell: [
    { re: /\b(remove-item|rm|ri|del|erase|rd|rmdir)\b(?=.*\s-r(ecurse)?\b)(?=.*\s-fo(rce)?\b)/i, motivo: 'remoção recursiva forçada (Remove-Item -Recurse -Force)' },
    { re: /\b(rd|rmdir)\s+\/s\b|\bdel\s+\/[sfq]/i, motivo: 'remoção recursiva (cmd)' },
    { re: /\bstart-process\b.*-verb\s+runas\b|\brunas(\.exe)?\s/i, motivo: 'elevação de privilégio' },
    { re: /\b(format-volume|clear-disk|initialize-disk|remove-partition|diskpart)\b/i, motivo: 'operação de disco' },
    { re: /\b(stop-computer|restart-computer)\b|\bshutdown(\.exe)?\s+\/[rsp]/i, motivo: 'desliga ou reinicia o sistema' },
    { re: /\bset-executionpolicy\b|\breg(\.exe)?\s+(delete|add)\b|\bremove-itemproperty\b.*hk(lm|cu):/i, motivo: 'altera política ou registro do sistema' },
    { re: /\bstop-process\b.*-force\b.*(-name\s+\*|\*)/i, motivo: 'mata processos em massa' },
  ],
};

/** Subcomandos git de leitura (o resto é exclusivo do sistema). */
const GIT_LEITURA = new Set([
  'status', 'diff', 'log', 'show', 'blame', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'describe',
  'shortlog', 'cat-file', 'rev-list', 'merge-base', 'name-rev', 'whatchanged', 'help', 'version',
]);

/** Comandos de build/instalação que pedem confirmação quando a stack não foi detectada. */
const BUILD = /^(make|cmake|ninja|npm|pnpm|yarn|bun|npx|pip3?|uv|poetry|cargo|go\s+(build|install|get|mod)|mvn|mvnw|\.\/mvnw|gradle|gradlew|\.\/gradlew|dotnet|composer|bundle|gem)\b/i;

/** Divide um comando composto em segmentos (&&, ||, ;, |, quebras de linha, subshells). */
export function segmentos(cmd: string): string[] {
  const internos = [...cmd.matchAll(/\$\(([^)]*)\)|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? '');
  return [cmd, ...internos]
    .flatMap((c) => c.split(/&&|\|\||[;\n|]/))
    .map((s) => s.trim().replace(/^[({]\s*/, ''))
    .filter(Boolean);
}

/** Separa tokens respeitando aspas simples/duplas (suficiente para a análise de política). */
function tokens(seg: string): string[] {
  // Aspas órfãs sobram quando o comando foi partido em && ou ; dentro de bash -c "...".
  return [...seg.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? (m[3] ?? '').replace(/^["']+|["']+$/g, ''));
}

function avaliarGit(seg: string): Decisao | null {
  const t = tokens(seg);
  const i = t.findIndex((x) => /^git(\.exe)?$/i.test(path.basename(x)));
  if (i < 0) return null;
  // pula opções globais: -C <dir>, -c k=v, --no-pager...
  let j = i + 1;
  while (j < t.length && t[j]!.startsWith('-')) {
    if (t[j] === '-C' || t[j] === '-c') return { acao: 'negar', motivo: 'git com -C/-c não é permitido aos agentes' };
    j++;
  }
  const sub = t[j];
  if (!sub) return { acao: 'permitir' };
  if (GIT_LEITURA.has(sub)) return { acao: 'permitir' };
  if (sub === 'branch' && t.slice(j + 1).every((a) => ['-a', '-r', '-v', '-vv', '--list', '--show-current', '--all'].includes(a))) {
    return { acao: 'permitir' };
  }
  if (sub === 'stash' && ['list', 'show'].includes(t[j + 1] ?? '')) return { acao: 'permitir' };
  return { acao: 'negar', motivo: `git ${sub} é reservado ao sistema (commits, branches e merges são feitos pelo ybyra)` };
}

const ORDEM = { permitir: 0, confirmar: 1, negar: 2 } as const;
function pior(a: Decisao, b: Decisao): Decisao {
  return ORDEM[b.acao] > ORDEM[a.acao] ? b : a;
}

export function avaliarComando(cmd: string, ctx: ContextoPolitica): Decisao {
  let d: Decisao = { acao: 'permitir' };
  // Aplica as listas dos dois shells: no Windows o Claude Code usa Git Bash, e PowerShell pode ser chamado de dentro do bash.
  const regras = [...PERIGOSOS.ambos, ...PERIGOSOS.bash, ...PERIGOSOS.powershell];
  // Regras que atravessam pipes (ex.: curl | sh) valem para o comando inteiro.
  for (const r of PERIGOSOS.ambos) if (r.re.test(cmd)) d = pior(d, { acao: 'confirmar', motivo: r.motivo });
  // Texto inteiro, aspas incluídas: pega git escondido em bash -c "...", eval '...', pwsh -Command "...".
  for (const m of cmd.matchAll(/\bgit(\.exe)?\s[^"'`;&|\n)]*/gi)) {
    const g = avaliarGit(m[0]);
    if (g) d = pior(d, g);
  }
  for (const seg of segmentos(cmd)) {
    const g = avaliarGit(seg);
    if (g) d = pior(d, g);
    for (const r of regras) if (r.re.test(seg)) d = pior(d, { acao: 'confirmar', motivo: r.motivo });
    const cd = seg.match(/^(cd|pushd|set-location|sl)\s+(.+)$/i);
    if (cd) {
      const alvo = cd[2]!.trim().replace(/^["']|["']$/g, '');
      const abs = path.resolve(ctx.worktree, alvo.replace(/^~(?=$|[\\/])/, process.env['HOME'] ?? '~'));
      if (!isInside(ctx.worktree, abs)) d = pior(d, { acao: 'negar', motivo: `sair do worktree (${alvo}) não é permitido` });
    }
    if (!ctx.stackDetectada && BUILD.test(seg) && !ctx.permitidos.some((p) => seg.startsWith(p))) {
      d = pior(d, { acao: 'confirmar', motivo: 'stack não detectada: build/instalação requer confirmação' });
    }
  }
  return d;
}

/** Caminhos de arquivos tocados por ferramentas devem estar dentro do worktree. */
export function avaliarCaminho(alvo: string, ctx: Pick<ContextoPolitica, 'worktree'>): Decisao {
  const abs = path.resolve(ctx.worktree, alvo);
  if (!isInside(ctx.worktree, abs)) return { acao: 'negar', motivo: `caminho fora do worktree: ${alvo}` };
  const rel = path.relative(ctx.worktree, abs).split(path.sep);
  if (rel[0]?.toLowerCase() === '.git') return { acao: 'negar', motivo: 'o diretório .git é gerenciado pelo sistema' };
  return { acao: 'permitir' };
}

/** Avalia uma chamada de ferramenta no formato do Claude Code (Read/Edit/Write/Glob/Grep/Bash...). */
export function avaliarFerramenta(nome: string, input: Record<string, unknown>, ctx: ContextoPolitica): Decisao {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : undefined);
  switch (nome) {
    case 'Bash':
    case 'PowerShell':
      return avaliarComando(str('command') ?? '', { ...ctx, shell: nome === 'PowerShell' ? 'powershell' : ctx.shell });
    case 'Read':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit': {
      const p = str('file_path') ?? str('notebook_path');
      return p ? avaliarCaminho(p, ctx) : { acao: 'negar', motivo: 'caminho ausente' };
    }
    case 'Glob':
    case 'Grep':
    case 'LS': {
      const p = str('path');
      return p ? avaliarCaminho(p, ctx) : { acao: 'permitir' };
    }
    case 'TodoWrite':
    case 'StructuredOutput':
      return { acao: 'permitir' };
    default:
      return { acao: 'negar', motivo: `ferramenta ${nome} não habilitada para agentes do ybyra` };
  }
}

export function shellPadrao(): TipoShell {
  return process.platform === 'win32' ? 'powershell' : 'bash';
}
