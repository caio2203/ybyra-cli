import type { Notifier, Notificacao } from '../../ports/notifier.js';
import { encontrarExecutavel, rodar } from '../../infra/platform/processo.js';

/** notify-send no Linux, toast via PowerShell no Windows; silencioso se indisponível. */
export class NotifierSistema implements Notifier {
  readonly nome = 'sistema';

  async notificar(n: Notificacao): Promise<void> {
    try {
      if (process.platform === 'win32') {
        const ps = encontrarExecutavel('powershell') ?? 'powershell.exe';
        const esc = (s: string) => s.replace(/'/g, "''").replace(/[<>&]/g, '');
        const script = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$t = $x.GetElementsByTagName('text'); $t.Item(0).InnerText = '${esc(n.titulo)}'; $t.Item(1).InnerText = '${esc(n.corpo)}'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('ybyra').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
        await rodar(ps, ['-NoProfile', '-NonInteractive', '-Command', '-'], { input: script, timeoutMs: 10_000 });
        return;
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
