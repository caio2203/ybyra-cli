import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

/**
 * RPC local por JSON em linhas, com autenticação por token.
 * Requisição: {id, metodo, params, token}. Resposta: {id, ok, dados|erro}. Evento: {evento, dados}.
 */
export interface Conexao {
  enviarEvento(nome: string, dados: unknown): void;
  aoFechar(fn: () => void): void;
}

export type Metodo = (params: Record<string, unknown>, c: Conexao) => Promise<unknown> | unknown;

export interface EnderecoRpc {
  tipo: 'socket' | 'pipe' | 'tcp';
  endereco: string;
  porta?: number | undefined;
}

export interface ServidorRpc {
  endereco: EnderecoRpc;
  fechar(): Promise<void>;
}

const LIMITE_SOCKET = process.platform === 'darwin' ? 100 : 104;

export async function servirRpc(preferido: string, token: string, metodos: Record<string, Metodo>): Promise<ServidorRpc> {
  const conexoes = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    conexoes.add(sock);
    const fechar: Array<() => void> = [];
    sock.on('close', () => {
      conexoes.delete(sock);
      fechar.forEach((f) => f());
    });
    sock.on('error', () => {});
    const conexao: Conexao = {
      enviarEvento: (evento, dados) => {
        if (!sock.destroyed) sock.write(JSON.stringify({ evento, dados }) + '\n');
      },
      aoFechar: (fn) => fechar.push(fn),
    };
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const linha = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (linha.trim()) void tratar(linha);
      }
    });
    const tratar = async (linha: string) => {
      let id: unknown = null;
      try {
        const req = JSON.parse(linha) as { id: unknown; metodo: string; params?: Record<string, unknown>; token?: string };
        id = req.id;
        if (req.token !== token) throw new Error('não autorizado');
        const m = metodos[req.metodo];
        if (!m) throw new Error(`método desconhecido: ${req.metodo}`);
        const dados = await m(req.params ?? {}, conexao);
        if (!sock.destroyed) sock.write(JSON.stringify({ id, ok: true, dados: dados ?? null }) + '\n');
      } catch (e) {
        if (!sock.destroyed) sock.write(JSON.stringify({ id, ok: false, erro: (e as Error).message }) + '\n');
      }
    };
  });

  const escutar = (alvo: string | { host: string; port: number }) =>
    new Promise<void>((res, rej) => {
      server.once('error', rej);
      if (typeof alvo === 'string') server.listen(alvo, () => res());
      else server.listen(alvo.port, alvo.host, () => res());
    });

  let endereco: EnderecoRpc;
  const ehPipe = preferido.startsWith('\\\\.\\pipe\\');
  try {
    if (!ehPipe && Buffer.byteLength(preferido) > LIMITE_SOCKET) throw new Error('caminho de socket longo demais');
    if (!ehPipe) {
      fs.mkdirSync(path.dirname(preferido), { recursive: true });
      fs.rmSync(preferido, { force: true });
    }
    await escutar(preferido);
    if (!ehPipe) fs.chmodSync(preferido, 0o600);
    endereco = { tipo: ehPipe ? 'pipe' : 'socket', endereco: preferido };
  } catch {
    // Fallback: somente loopback, nunca 0.0.0.0; protegido pelo token.
    await escutar({ host: '127.0.0.1', port: 0 });
    endereco = { tipo: 'tcp', endereco: '127.0.0.1', porta: (server.address() as net.AddressInfo).port };
  }

  return {
    endereco,
    fechar: () =>
      new Promise<void>((res) => {
        for (const s of conexoes) s.destroy();
        server.close(() => res());
        if (endereco.tipo === 'socket') fs.rmSync(endereco.endereco, { force: true });
      }),
  };
}

export class ClienteRpc {
  private sock!: net.Socket;
  private seq = 0;
  private readonly pendentes = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  private readonly ouvintes = new Set<(evento: string, dados: unknown) => void>();
  private fechadoCb: (() => void) | undefined;

  private constructor(private readonly token: string) {}

  static conectar(e: EnderecoRpc, token: string, timeoutMs = 3000): Promise<ClienteRpc> {
    const c = new ClienteRpc(token);
    return new Promise((resolve, reject) => {
      const sock = e.tipo === 'tcp' ? net.createConnection(e.porta!, '127.0.0.1') : net.createConnection(e.endereco);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error('tempo esgotado ao conectar no daemon'));
      }, timeoutMs);
      c.sock = sock;
      sock.setEncoding('utf8');
      let buf = '';
      sock.on('connect', () => {
        clearTimeout(timer);
        resolve(c);
      });
      sock.on('data', (d: string) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const msg = JSON.parse(buf.slice(0, i)) as { id?: number; ok?: boolean; dados?: unknown; erro?: string; evento?: string };
          buf = buf.slice(i + 1);
          if (msg.evento) for (const o of c.ouvintes) o(msg.evento, msg.dados);
          else if (typeof msg.id === 'number') {
            const p = c.pendentes.get(msg.id);
            c.pendentes.delete(msg.id);
            if (msg.ok) p?.res(msg.dados);
            else p?.rej(new Error(msg.erro ?? 'erro'));
          }
        }
      });
      sock.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
        for (const p of c.pendentes.values()) p.rej(err);
        c.pendentes.clear();
      });
      sock.on('close', () => {
        for (const p of c.pendentes.values()) p.rej(new Error('conexão com o daemon encerrada'));
        c.pendentes.clear();
        c.fechadoCb?.();
      });
    });
  }

  chamar<T = unknown>(metodo: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((res, rej) => {
      this.pendentes.set(id, { res: res as (v: unknown) => void, rej });
      this.sock.write(JSON.stringify({ id, metodo, params, token: this.token }) + '\n');
    });
  }

  aoEvento(fn: (evento: string, dados: unknown) => void): () => void {
    this.ouvintes.add(fn);
    return () => this.ouvintes.delete(fn);
  }

  aoFechar(fn: () => void): void {
    this.fechadoCb = fn;
  }

  fechar(): void {
    this.sock.end();
  }
}
