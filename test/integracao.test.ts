import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { criarRepo, escrever, g } from './helpers/git.js';
import { ctxTeste, ExecutorMock, ProviderMock } from './helpers/mocks.js';
import { processarMensagem, executarTarefa } from '../src/app/tarefas.js';
import {
  prepararIntegracao, executarIntegracao, aprovarIntegracao, descartarIntegracao, lerAnalise,
  type ConflitoRegistrado, type AjusteRegistrado,
} from '../src/app/integracao/integrar.js';
import type { Contexto } from '../src/app/contexto.js';
import { dirWorktree } from '../src/infra/git/repo.js';
import { iniciarDaemon } from '../src/daemon/daemon.js';
import { conectarDaemon } from '../src/daemon/cliente.js';
import type { ExecucaoAgente } from '../src/ports/executor.js';
import type { ResumoAgente } from '../src/ports/executor.js';

/** Verificação real: falha se algum .txt contém QUEBRA, ou se PARTE1 e PARTE2 coexistem. */
const VERIFICA = `const fs = require('fs');
const txt = fs.readdirSync('.').filter((f) => f.endsWith('.txt')).map((f) => fs.readFileSync(f, 'utf8')).join('\\n');
if (txt.includes('QUEBRA')) { console.error('QUEBRA encontrada'); process.exit(1); }
if (txt.includes('PARTE1') && txt.includes('PARTE2')) { console.error('PARTE1 e PARTE2 são incompatíveis'); process.exit(1); }
console.log('ok');
`;

const nova = (t: string) => JSON.stringify({ tipo: 'nova_tarefa', titulo: t, brief: t, complexidade: 'baixa' });
const naoConfirma = async () => false;

type AcaoTarefa = (e: ExecucaoAgente) => void;
type AcaoIntegracao = (e: ExecucaoAgente) => Partial<ResumoAgente> | null;

/** Cria um repositório com N tarefas prontas (aguardando_merge), cada uma aplicando sua ação. */
async function cenario(acoes: AcaoTarefa[], integracao: AcaoIntegracao = () => ({}), config: Record<string, unknown> = {}, arquivos: Record<string, string> = {}) {
  const repo = criarRepo({
    'README.md': '# app\n',
    'verifica.js': VERIFICA,
    '.ybyra.toml': '[comandos]\ntest = "node verifica.js"\n',
    'app.txt': 'linha 1\nlinha 2\nlinha 3\n',
    ...arquivos,
  });
  const exec = new ExecutorMock((e) => {
    if (e.chave?.startsWith('integracao-')) return integracao(e);
    acoes[e.taskId - 1]!(e);
    return {};
  });
  const ctx = ctxTeste({ provider: new ProviderMock(acoes.map((_, i) => nova(`Tarefa ${i + 1}`))), executor: exec, config });
  for (let i = 0; i < acoes.length; i++) {
    await processarMensagem(ctx, `t${i}`, repo);
  }
  for (let i = 1; i <= acoes.length; i++) {
    const t = await executarTarefa(ctx, i, { confirmar: naoConfirma });
    expect(t.status).toBe('aguardando_merge');
  }
  const devolvidas: Array<{ taskId: number; texto: string }> = [];
  const integrar = async (taskIds?: number[]) => {
    const i = await prepararIntegracao(ctx, { cwd: repo, taskIds });
    return executarIntegracao(ctx, i.id, { confirmar: naoConfirma, devolver: (taskId, texto) => devolvidas.push({ taskId, texto }) });
  };
  return { repo, ctx, exec, integrar, devolvidas };
}

const status = (ctx: Contexto, id: number) => ctx.repos.tarefas.obter(id)!.status;
const conflitos = (s: string) => JSON.parse(s) as ConflitoRegistrado[];
const ajustes = (s: string) => JSON.parse(s) as AjusteRegistrado[];

describe('integração (fase 3)', () => {
  it('duas tarefas paralelas sem conflito: integra, verifica e só altera a main após aprovação', async () => {
    const { repo, ctx, integrar } = await cenario([
      (e) => escrever(e.worktreeDir, { 'health.txt': 'health\n' }),
      (e) => escrever(e.worktreeDir, { 'banco.txt': 'banco\n' }),
    ]);
    const mainAntes = g(repo, 'rev-parse', 'main');
    const i = await integrar();
    expect(i.status).toBe('aguardando_aprovacao');
    expect(i.branch_integracao).toMatch(/^rt\/integracao-\d{8}-\d{6}/);
    expect(conflitos(i.conflitos)).toEqual([]);
    expect(JSON.parse(i.resultado_testes!).ok).toBe(true);
    expect(g(repo, 'rev-parse', 'main')).toBe(mainAntes);
    expect([1, 2].map((id) => status(ctx, id))).toEqual(['em_integracao', 'em_integracao']);
    expect(i.resumo).toContain('Branches integradas');

    const ap = await aprovarIntegracao(ctx, i.id);
    expect(ap.status).toBe('aprovada');
    expect(g(repo, 'rev-parse', 'main')).toBe(ap.commit_final);
    expect(fs.existsSync(path.join(repo, 'health.txt'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'banco.txt'))).toBe(true);
    expect([1, 2].map((id) => status(ctx, id))).toEqual(['concluida', 'concluida']);
    expect(g(repo, 'branch', '--list', 'rt/*')).toBe('');
    expect(g(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    // Commits de merge seguem a política e a identidade do usuário.
    const msgs = g(repo, 'log', '--format=%s', `${mainAntes}..main`);
    expect(msgs).toContain('chore(integracao): integra rt/1-tarefa-1');
  });

  it('conflito proposital no mesmo arquivo: a sessão de integração resolve', async () => {
    const { repo, ctx, integrar } = await cenario(
      [
        (e) => escrever(e.worktreeDir, { 'app.txt': 'linha 1\nlinha 2 com health\nlinha 3\n' }),
        (e) => escrever(e.worktreeDir, { 'app.txt': 'linha 1\nlinha 2 com banco\nlinha 3\n' }),
      ],
      (e) => {
        const arq = path.join(e.worktreeDir, 'app.txt');
        if (fs.readFileSync(arq, 'utf8').includes('<<<<<<<')) {
          fs.writeFileSync(arq, 'linha 1\nlinha 2 com health e banco\nlinha 3\n');
        }
        expect(e.prompt).toContain('**Objetivo pedido:** Tarefa 2');
        return { resumo: 'mantidas as duas mudanças na linha 2', aprendizados: ['app.txt concentra as linhas de configuração'] };
      },
    );
    const i = await integrar();
    const a = lerAnalise(i)!;
    expect(a.simulacao[1]!.conflitos).toEqual(['app.txt']);
    expect(i.status).toBe('aguardando_aprovacao');
    expect(conflitos(i.conflitos)).toMatchObject([{ taskId: 2, arquivos: ['app.txt'], resolucao: 'mantidas as duas mudanças na linha 2' }]);
    expect(i.resumo).toContain('app.txt');
    // O aprendizado da integração vai para a memória do repositório.
    expect(ctx.repos.memoria.listar({ tipos: ['aprendizado'] }).map((m) => m.conteudo)).toEqual([
      'app.txt concentra as linhas de configuração',
      `Integração #${i.id}: #2 conflitou em app.txt com tarefas anteriores; resolução: mantidas as duas mudanças na linha 2`,
    ]);
    await aprovarIntegracao(ctx, i.id);
    expect(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8')).toContain('health e banco');
  });

  it('conflito lógico sem conflito textual: detectado e ajustado num commit próprio', async () => {
    const { repo, ctx, integrar } = await cenario(
      [
        (e) => escrever(e.worktreeDir, { 'api/health.go': 'package api\n\nfunc Verificar() error {\n\treturn nil\n}\n' }),
        (e) => escrever(e.worktreeDir, { 'api/banco.go': 'package api\n\nfunc Verificar() error {\n\treturn ping()\n}\n' }),
      ],
      (e) => {
        const arq = path.join(e.worktreeDir, 'api', 'banco.go');
        fs.writeFileSync(arq, fs.readFileSync(arq, 'utf8').replace('func Verificar', 'func VerificarBanco'));
        return { resumo: 'renomeada a função duplicada', mensagem_commit: 'fix(integracao): renomeia Verificar duplicada em api/banco.go' };
      },
    );
    const i = await integrar();
    const a = lerAnalise(i)!;
    expect(a.simulacao.every((s) => s.conflitos.length === 0)).toBe(true);
    expect(a.achados).toContainEqual(expect.objectContaining({ tipo: 'nome_duplicado', severidade: 'conflito', tarefas: [1, 2] }));
    expect(i.status).toBe('aguardando_aprovacao');
    const aj = ajustes(i.ajustes);
    expect(aj).toHaveLength(1);
    expect(aj[0]!.mensagem).toBe('fix(integracao): renomeia Verificar duplicada em api/banco.go');
    await aprovarIntegracao(ctx, i.id);
    expect(fs.readFileSync(path.join(repo, 'api', 'banco.go'), 'utf8')).toContain('VerificarBanco');
  });

  it('branch base avançada: detecta e integra a partir da base atual', async () => {
    const { repo, ctx, integrar } = await cenario([(e) => escrever(e.worktreeDir, { 'novo.txt': 'novo\n' })]);
    escrever(repo, { 'hotfix.txt': 'hotfix\n' });
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'fix: hotfix direto na main');
    const i = await integrar();
    expect(lerAnalise(i)!.baseAvancou).toEqual([{ taskId: 1, commits: 1 }]);
    expect(i.resumo).toContain('a base avançou 1 commit(s)');
    await aprovarIntegracao(ctx, i.id);
    for (const f of ['hotfix.txt', 'novo.txt']) expect(fs.existsSync(path.join(repo, f))).toBe(true);
  });

  it('testes falhando por causa de uma tarefa: main intacta, causa apontada e tarefa devolvida', async () => {
    const { repo, ctx, integrar, devolvidas } = await cenario([
      (e) => escrever(e.worktreeDir, { 'ok.txt': 'tudo certo\n' }),
      (e) => escrever(e.worktreeDir, { 'ruim.txt': 'QUEBRA\n' }),
    ]);
    const mainAntes = g(repo, 'rev-parse', 'main');
    const i = await integrar();
    expect(i.status).toBe('falhou');
    expect(i.culpado).toBe('#2');
    expect(i.resumo).toContain('A branch main não foi alterada');
    expect(g(repo, 'rev-parse', 'main')).toBe(mainAntes);
    expect(devolvidas.map((d) => d.taskId)).toEqual([2]);
    expect(devolvidas[0]!.texto).toContain('QUEBRA encontrada');
    expect(status(ctx, 1)).toBe('aguardando_merge');
  });

  it('base já quebrada: não culpa nenhuma tarefa e mostra a saída da verificação', async () => {
    const { repo, ctx, integrar, devolvidas } = await cenario(
      [(e) => escrever(e.worktreeDir, { 'ok.txt': 'tudo certo\n' })], () => ({}), {}, { 'app.txt': 'QUEBRA\n' },
    );
    const mainAntes = g(repo, 'rev-parse', 'main');
    const i = await integrar();
    expect(i.status).toBe('falhou');
    expect(i.culpado).toBeNull();
    expect(i.resumo).toContain('falha também na main sem nenhuma tarefa');
    expect(i.resumo).toContain('QUEBRA encontrada');
    expect(devolvidas).toEqual([]);
    expect(g(repo, 'rev-parse', 'main')).toBe(mainAntes);
    expect(status(ctx, 1)).toBe('aguardando_merge');
  });

  it('falha só na combinação: tenta corrigir na integração e aponta a tarefa', async () => {
    const { repo, integrar } = await cenario(
      [(e) => escrever(e.worktreeDir, { 'a.txt': 'PARTE1\n' }), (e) => escrever(e.worktreeDir, { 'b.txt': 'PARTE2\n' })],
      () => ({ resumo: 'não consegui compatibilizar' }),
    );
    const mainAntes = g(repo, 'rev-parse', 'main');
    const i = await integrar();
    expect(i.status).toBe('falhou');
    expect(i.culpado).toBe('#2');
    expect(i.resumo).toContain('combinada com as tarefas anteriores');
    expect(JSON.parse(i.resultado_testes!).passos[0].saida).toContain('incompatíveis');
    expect(g(repo, 'rev-parse', 'main')).toBe(mainAntes);
  });

  it('não aprova se a main mudou depois do início da integração; descartar devolve as tarefas', async () => {
    const { repo, ctx, integrar } = await cenario([(e) => escrever(e.worktreeDir, { 'x.txt': 'x\n' })]);
    const i = await integrar();
    escrever(repo, { 'outro.txt': 'outro\n' });
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'chore: outro');
    await expect(aprovarIntegracao(ctx, i.id)).rejects.toThrow(/avançou/);
    expect(ctx.repos.integracoes.obter(i.id)!.status).toBe('aguardando_aprovacao');
    const d = await descartarIntegracao(ctx, i.id);
    expect(d.status).toBe('descartada');
    expect(status(ctx, 1)).toBe('aguardando_merge');
    expect(g(repo, 'branch', '--list', 'rt/integracao-*')).toBe('');
  });

  it('não aprova com alterações locais na main em checkout', async () => {
    const { repo, ctx, integrar } = await cenario([(e) => escrever(e.worktreeDir, { 'x.txt': 'x\n' })]);
    const i = await integrar();
    fs.appendFileSync(path.join(repo, 'README.md'), 'edição local\n');
    await expect(aprovarIntegracao(ctx, i.id)).rejects.toThrow(/alterações não commitadas/);
  });

  it('merge.auto aprova sozinho quando não há conflitos nem ajustes', async () => {
    const { repo, integrar } = await cenario([(e) => escrever(e.worktreeDir, { 'x.txt': 'x\n' })], () => ({}), { merge: { auto: true } });
    const antes = g(repo, 'rev-parse', 'main');
    const i = await integrar();
    expect(i.status).toBe('aprovada');
    expect(g(repo, 'rev-parse', 'main')).not.toBe(antes);
  });

  it('impede duas integrações abertas no mesmo repositório', async () => {
    const { ctx, repo, integrar } = await cenario([(e) => escrever(e.worktreeDir, { 'x.txt': 'x\n' })]);
    await integrar();
    await expect(prepararIntegracao(ctx, { cwd: repo })).rejects.toThrow(/Nenhuma tarefa pronta|Já existe/);
  });

  it('falha na preparação não deixa o repositório bloqueado', async () => {
    const { repo, ctx, integrar } = await cenario([(e) => escrever(e.worktreeDir, { 'x.txt': 'x\n' })]);
    const raiz = ctx.repos.tarefas.obter(1)!.repo_dir;
    escrever(path.join(path.dirname(dirWorktree(ctx.paths.worktrees, raiz, 0)), 'int-1'), { 'lixo.txt': 'sobrou de outra execução' });
    await expect(integrar()).rejects.toThrow();
    expect(ctx.repos.integracoes.obter(1)).toMatchObject({ status: 'falhou' });
    expect(status(ctx, 1)).toBe('aguardando_merge');
    expect(g(repo, 'branch', '--list', 'rt/integracao-*')).toBe('');
    expect((await integrar()).status).toBe('aguardando_aprovacao');
  });

  it('dois pedidos de integração ao mesmo tempo: um passa, o outro é recusado sem travar nada', async () => {
    const { repo, ctx } = await cenario([(e) => escrever(e.worktreeDir, { 'x.txt': 'x\n' })]);
    const d = await iniciarDaemon(ctx);
    try {
      const c = (await conectarDaemon(ctx.paths))!;
      const r = await Promise.allSettled([c.chamar('integrar', { cwd: repo }), c.chamar('integrar', { cwd: repo })]);
      expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
      await d.integracoesOciosas();
      expect(ctx.repos.integracoes.listar().map((i) => i.status)).toEqual(['aguardando_aprovacao']);
      c.fechar();
    } finally {
      await d.parar();
    }
  });
});
