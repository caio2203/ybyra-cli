import fs from 'node:fs';
import type { Notifier, Notificacao } from '../../ports/notifier.js';
import { encontrarExecutavel, rodar } from '../../infra/platform/processo.js';

/** WSL: notify-send costuma não ter servidor de notificação; o toast do Windows funciona via powershell.exe. */
export function emWsl(env: NodeJS.ProcessEnv = process.env, versao?: string): boolean {
  if (process.platform !== 'linux') return false;
  if (env['WSL_DISTRO_NAME'] || env['WSL_INTEROP']) return true;
  try {
    return /microsoft/i.test(versao ?? fs.readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
}

/** Script PowerShell de toast; o texto vai escapado como literal de aspas simples, sem marcação XML. */
export function scriptToast(n: Notificacao): string {
  const esc = (s: string) => s.replace(/'/g, "''").replace(/[<>&\r\n]/g, ' ');
  return `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$t = $x.GetElementsByTagName('text'); $t.Item(0).InnerText = '${esc(n.titulo)}'; $t.Item(1).InnerText = '${esc(n.corpo)}'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('ybyra').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
}

/** notify-send no Linux, toast no Windows e no WSL; silencioso se indisponível. */
export class NotifierSistema implements Notifier {
  readonly nome = 'sistema';

  async notificar(n: Notificacao): Promise<void> {
    try {
      const wsl = emWsl();
      if (process.platform === 'win32' || wsl) {
        const ps = encontrarExecutavel(wsl ? 'powershell.exe' : 'powershell') ?? (wsl ? null : 'powershell.exe');
        if (ps) {
          await rodar(ps, ['-NoProfile', '-NonInteractive', '-Command', '-'], { input: scriptToast(n), timeoutMs: 15_000 });
          return;
        }
      }
      const exe = encontrarExecutavel('notify-send');
      if (exe) await rodar(exe, ['-a', 'ybyra', ...(n.urgente ? ['-u', 'critical'] : []), n.titulo, n.corpo], { timeoutMs: 10_000 });
    } catch {
      /* notificação é best-effort */
    }
  }
}

export class NotifierNulo implements Notifier {
  readonly nome = 'nulo';
  async notificar(): Promise<void> {}
}
