#!/usr/bin/env node
// Auditoria: nenhum commit, branch ou tag pode conter rastros de atribuição automática.
// Equivale a: git log --format='%an %ae %cn %ce%n%B' | grep -iE 'claude|anthropic|co-authored'
import { execFileSync } from 'node:child_process';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).replace(/\r\n/g, '\n');
const re = /claude|anthropic|co-authored|generated with/i;
const achados = [];

let log = '';
try {
  log = git('log', '--all', '--format=%H %an %ae %cn %ce%n%B%x00');
} catch {
  console.log('Repositório sem commits.');
  process.exit(0);
}
for (const bloco of log.split('\0')) {
  if (re.test(bloco)) achados.push(`commit ${bloco.trim().slice(0, 40)}: ${bloco.trim().split('\n').find((l) => re.test(l))}`);
}
for (const ref of git('for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/tags').split('\n').filter(Boolean)) {
  if (re.test(ref) || /(^|[^A-Za-z0-9])AI([^A-Za-z0-9]|$)/.test(ref)) achados.push(`ref ${ref}`);
}
if (achados.length) {
  console.error('Rastros encontrados:\n' + achados.join('\n'));
  process.exit(1);
}
console.log('Auditoria ok: nenhum rastro em commits, branches ou tags.');
