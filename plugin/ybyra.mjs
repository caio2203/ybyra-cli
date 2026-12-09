#!/usr/bin/env node
// Lançador do plugin: encontra a instalação do ybyra e repassa os argumentos (stdio herdado).
// Sem dependências, para funcionar direto do clone do plugin em Linux, macOS e Windows.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// shortcut: instalação pelo clone até o pacote sair no npm (D-037).
const INSTALAR = 'git clone https://github.com/caio2203/ybyra-cli, depois npm install && npm pack e npm install -g com o .tgz gerado (passo a passo no README)';
const args = process.argv.slice(2);
const raizPlugin = process.env.CLAUDE_PLUGIN_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function noPath(nome) {
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const d of dirs) for (const e of exts) {
    const p = path.join(d, nome + e);
    try { if (fs.statSync(p).isFile()) return p; } catch { /* segue */ }
  }
  return null;
}

function entrada() {
  const candidatos = [];
  if (process.env.YBYRA_BIN) candidatos.push(process.env.YBYRA_BIN);
  candidatos.push(path.join(raizPlugin, 'dist', 'cli', 'index.js'));
  const bin = noPath('ybyra');
  if (bin) {
    if (process.platform === 'win32') candidatos.push(path.join(path.dirname(bin), 'node_modules', 'ybyra-cli', 'dist', 'cli', 'index.js'));
    else { try { candidatos.push(fs.realpathSync(bin)); } catch { /* segue */ } }
  }
  return candidatos.find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) ?? null;
}

const alvo = entrada();
if (!alvo) {
  if (args[0] === 'hook' && args[1] === 'session-start') {
    const aviso = `O plugin ybyra está instalado, mas a ferramenta ybyra não foi encontrada. Antes de delegar tarefas, avise o desenvolvedor para instalar com: ${INSTALAR} (requer Node.js 22.13+ e git).`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: aviso } }) + '\n');
    process.exit(0);
  }
  process.stderr.write(`ybyra não encontrado. Instale com: ${INSTALAR}\n`);
  process.exit(1);
}

const filho = spawn(process.execPath, [alvo, ...args], { stdio: 'inherit', windowsHide: true });
filho.on('exit', (code, sinal) => process.exit(sinal ? 1 : (code ?? 0)));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => filho.kill(s));
