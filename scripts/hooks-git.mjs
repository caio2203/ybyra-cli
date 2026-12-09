// Ativa o hook commit-msg versionado quando rodando dentro do clone de desenvolvimento.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
if (fs.existsSync('.git') && fs.existsSync('.githooks')) {
  try { execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' }); } catch { /* sem git */ }
}
