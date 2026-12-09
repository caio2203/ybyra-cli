import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

/**
 * IPC local por JSON em linhas: socket Unix no Linux/macOS, named pipe no Windows.
 * Nunca escuta em 0.0.0.0. Usado só pelo hook do agente para pedir confirmações.
 *
 * Não junte com o RPC do daemon: o hook herda o ambiente do agente (o Bash dele vê as mesmas variáveis).
 * Este canal só sabe *pedir* confirmação ao desenvolvedor; o token do daemon permitiria ao agente aprovar a si mesmo.
 */
export function enderecoIpc(nome: string, dirEstado: string): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\${nome}`;
  return path.join(dirEstado, `${nome}.sock`);
}

export type Handler = (msg: unknown) => Promise<unknown>;

export async function servir(endereco: string, handler: Handler): Promise<{ fechar: () => Promise<void> }> {
  if (process.platform !== 'win32') {
    fs.mkdirSync(path.dirname(endereco), { recursive: true });
    if (fs.existsSync(endereco)) fs.unlinkSync(endereco);
  }
  const server = net.createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const linha = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!linha.trim()) continue;
        void (async () => {
          try {
            const resp = await handler(JSON.parse(linha));
            sock.write(JSON.stringify({ ok: true, dados: resp }) + '\n');
          } catch (e) {
            sock.write(JSON.stringify({ ok: false, erro: (e as Error).message }) + '\n');
          }
        })();
      }
    });
    sock.on('error', () => {});
  });
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(endereco, () => res());
  });
  if (process.platform !== 'win32') fs.chmodSync(endereco, 0o600);
  return {
    fechar: () =>
      new Promise<void>((res) => {
        server.close(() => res());
        if (process.platform !== 'win32') fs.rmSync(endereco, { force: true });
      }),
  };
}

export function requisitar<T = unknown>(endereco: string, msg: unknown, timeoutMs = 0): Promise<T> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(endereco);
    let buf = '';
    const timer = timeoutMs ? setTimeout(() => { sock.destroy(); reject(new Error('IPC: tempo esgotado')); }, timeoutMs) : undefined;
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(JSON.stringify(msg) + '\n'));
    sock.on('data', (d: string) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      if (timer) clearTimeout(timer);
      sock.end();
      const r = JSON.parse(buf.slice(0, i)) as { ok: boolean; dados?: T; erro?: string };
      if (r.ok) resolve(r.dados as T);
      else reject(new Error(r.erro));
    });
    sock.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
  });
}
