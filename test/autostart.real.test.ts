import path from 'node:path';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tmpDir } from './helpers/git.js';
import { spawnSync } from 'node:child_process';
import { appPaths } from '../src/infra/platform/paths.js';
import { conectarDaemon } from '../src/daemon/cliente.js';
import { instalarAutostart, removerAutostart, statusAutostart, comandoRegistradoWindows, arquivoUnidade } from '../src/infra/platform/autostart.js';

/**
 * Instala de verdade (systemd --user / chave Run do Windows) com nome e YBYRA_HOME descartáveis.
 * Só roda com YBYRA_TESTE_AUTOSTART=1 (CI do Windows e verificação manual) e precisa do build em dist/.
 */
describe.runIf(process.env['YBYRA_TESTE_AUTOSTART'] === '1')('autostart real', () => {
  it('instala, o daemon sobe pelo mecanismo do sistema e tudo é removido', { timeout: 90_000 }, async () => {
    const cli = path.resolve('dist', 'cli', 'index.js');
    expect(fs.existsSync(cli)).toBe(true);
    const home = tmpDir('ybyra-autostart-');
    const paths = appPaths({ YBYRA_HOME: home });
    process.env['YBYRA_SERVICO'] = `ybyra-teste-${process.pid}`;
    const win = process.platform === 'win32';
    try {
      const r = await instalarAutostart({
        exe: process.execPath,
        args: [cli, 'daemon', ...(win ? ['start'] : [])],
        env: win ? {} : { PATH: process.env['PATH'] ?? '', YBYRA_HOME: home },
      });
      expect(await statusAutostart()).not.toBe('desligado');
      if (win) {
        // O login não dá para simular: executa exatamente a linha gravada no registro, como o Windows fará.
        const cmd = (await comandoRegistradoWindows())!;
        expect(cmd).toContain(cli);
        // Argumentos literais: o escape padrão do Node (\") não é entendido pelo cmd.exe.
        const s = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], { env: { ...process.env, YBYRA_HOME: home }, windowsVerbatimArguments: true, timeout: 60_000 });
        expect(s.status).toBe(0);
      } else {
        expect(r.detalhe).toBe(arquivoUnidade());
      }
      let pid = 0;
      for (const limite = Date.now() + 60_000; !pid && Date.now() < limite; await new Promise((r) => setTimeout(r, 500))) {
        const c = await conectarDaemon(paths);
        if (!c) continue;
        pid = (await c.chamar<{ pid: number }>('ping')).pid;
        await c.chamar('parar').catch(() => undefined);
        c.fechar();
      }
      expect(pid).toBeGreaterThan(0);
    } finally {
      await removerAutostart();
      expect(await statusAutostart()).toBe('desligado');
      delete process.env['YBYRA_SERVICO'];
    }
  });
});
