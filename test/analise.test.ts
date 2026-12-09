import { describe, expect, it } from 'vitest';
import { analisarConflitosLogicos, ordemIntegracao, parseDiff, rotas, simbolosDefinidos, dependencias } from '../src/app/integracao/analise.js';

/** Monta um diff unificado mínimo. */
function diff(arquivos: Array<{ caminho: string; novo?: boolean; mais?: string[]; menos?: string[]; contexto?: string }>): string {
  return arquivos
    .map((a) =>
      [
        `diff --git a/${a.caminho} b/${a.caminho}`,
        ...(a.novo ? ['new file mode 100644'] : []),
        `--- a/${a.caminho}`,
        `+++ b/${a.caminho}`,
        `@@ -1,1 +1,2 @@ ${a.contexto ?? ''}`,
        ...(a.menos ?? []).map((l) => `-${l}`),
        ...(a.mais ?? []).map((l) => `+${l}`),
      ].join('\n'),
    )
    .join('\n');
}

describe('análise de conflitos lógicos', () => {
  it('extrai símbolos de várias linguagens', () => {
    expect(simbolosDefinidos([
      'func (s *Srv) Health(w http.ResponseWriter) {', 'export async function carregar(x) {', 'const soma = (a, b) => a + b',
      'def validar(self):', 'pub fn conectar() -> Result<()> {', 'class Repositorio:', 'public ResponseEntity<String> status() {', 'if (x) {',
    ])).toEqual(['Health', 'carregar', 'soma', 'validar', 'conectar', 'Repositorio', 'status']);
  });

  it('extrai rotas de frameworks comuns', () => {
    expect(rotas([
      `r.HandleFunc("/health", h)`, `app.get('/users/:id', fn)`, `@GetMapping("/status")`, `@app.route("/ping")`, `mux.Handle("GET /api/v1/x", h)`, `x.get("nao-rota")`,
    ])).toEqual(['/health', '/users/:id', '/status', '/ping', '/api/v1/x']);
  });

  it('extrai dependências de manifestos', () => {
    expect([...dependencias('package.json', ['    "express": "^4.18.0",', '  "name": "app",'])]).toEqual([['express', '^4.18.0']]);
    expect([...dependencias('go.mod', ['\tgithub.com/lib/pq v1.10.9'])]).toEqual([['github.com/lib/pq', 'v1.10.9']]);
    expect([...dependencias('requirements.txt', ['requests==2.31.0'])]).toEqual([['requests', '==2.31.0']]);
  });

  it('mesma função alterada nas duas branches', () => {
    const a = diff([{ caminho: 'srv.go', contexto: 'func Health(w http.ResponseWriter) {', mais: ['\tlog.Println("a")'] }]);
    const b = diff([{ caminho: 'srv.go', contexto: 'func Health(w http.ResponseWriter) {', mais: ['\tdb.Ping()'] }]);
    expect(analisarConflitosLogicos([{ taskId: 1, diff: a }, { taskId: 2, diff: b }])).toContainEqual(
      expect.objectContaining({ tipo: 'funcao', severidade: 'conflito', detalhe: expect.stringContaining('Health') }),
    );
  });

  it('mesma rota em arquivos diferentes', () => {
    const a = diff([{ caminho: 'a.go', novo: true, mais: ['r.HandleFunc("/health", a)'] }]);
    const b = diff([{ caminho: 'b.go', novo: true, mais: ['r.HandleFunc("/health/", b)'] }]);
    expect(analisarConflitosLogicos([{ taskId: 1, diff: a }, { taskId: 2, diff: b }])).toContainEqual(
      expect.objectContaining({ tipo: 'rota', severidade: 'conflito', detalhe: 'rota /health registrada nas duas branches' }),
    );
  });

  it('dependência em versões incompatíveis e mesma chave de config', () => {
    const a = diff([{ caminho: 'package.json', mais: ['    "zod": "^3.0.0",'] }, { caminho: 'config/app.yaml', mais: ['porta: 8080'] }]);
    const b = diff([{ caminho: 'package.json', mais: ['    "zod": "^4.0.0",'] }, { caminho: 'config/app.yaml', mais: ['porta: 9090'] }]);
    const r = analisarConflitosLogicos([{ taskId: 1, diff: a }, { taskId: 2, diff: b }]);
    expect(r).toContainEqual(expect.objectContaining({ tipo: 'dependencia', severidade: 'conflito', detalhe: 'zod: ^3.0.0 × ^4.0.0 (package.json)' }));
    expect(r).toContainEqual(expect.objectContaining({ tipo: 'config', severidade: 'conflito' }));
  });

  it('migrações com a mesma numeração', () => {
    const a = diff([{ caminho: 'db/migrations/003_usuarios.sql', novo: true, mais: ['CREATE TABLE u ();'] }]);
    const b = diff([{ caminho: 'db/migrations/003_pedidos.sql', novo: true, mais: ['CREATE TABLE p ();'] }]);
    expect(analisarConflitosLogicos([{ taskId: 1, diff: a }, { taskId: 2, diff: b }])).toContainEqual(
      expect.objectContaining({ tipo: 'migracao', severidade: 'conflito', detalhe: expect.stringContaining('003') }),
    );
  });

  it('branches independentes não geram achados', () => {
    const a = diff([{ caminho: 'a.ts', novo: true, mais: ['export function a() {}'] }]);
    const b = diff([{ caminho: 'lib/b.ts', novo: true, mais: ['export function b() {}'] }]);
    expect(analisarConflitosLogicos([{ taskId: 1, diff: a }, { taskId: 2, diff: b }])).toEqual([]);
  });

  it('ordem: quem mexe em dependências/migrações primeiro', () => {
    const d = [
      { taskId: 1, diff: diff([{ caminho: 'a.ts', mais: ['x'] }]) },
      { taskId: 2, diff: diff([{ caminho: 'go.mod', mais: ['\tgithub.com/x/y v1.0.0'] }]) },
    ];
    expect(ordemIntegracao(d, [])).toEqual([2, 1]);
  });

  it('parseDiff marca arquivos novos e contextos', () => {
    const [f] = parseDiff(diff([{ caminho: 'x/y.go', novo: true, contexto: 'func A() {', mais: ['a'], menos: ['b'] }]));
    expect(f).toMatchObject({ caminho: 'x/y.go', novo: true, adicionadas: ['a'], removidas: ['b'], contextos: ['func A() {'] });
  });
});
