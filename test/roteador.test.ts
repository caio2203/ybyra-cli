import { describe, expect, it } from 'vitest';
import { rotear, resumirAbertas, extrairJson } from '../src/app/roteador.js';
import { ProviderMock } from './helpers/mocks.js';
import type { Tarefa } from '../src/domain/tipos.js';

const abertas = [{ id: 1, status: 'ativa', resumo: 'Cria endpoint de health check — GET /health retornando 200' }];
const r = (resp: string | string[], msg = 'qualquer', ab = abertas) => {
  const p = new ProviderMock(Array.isArray(resp) ? resp : [resp]);
  return { p, res: rotear(msg, ab, { provider: p, modelo: 'barato' }) };
};

describe('roteador (modelo mockado)', () => {
  it('nova_tarefa', async () => {
    const { res, p } = r('{"tipo":"nova_tarefa","titulo":"Cria endpoint de health check","brief":"Implementar GET /health","complexidade":"baixa"}', 'cria um endpoint de health check', []);
    expect(await res).toMatchObject({ tipo: 'nova_tarefa', complexidade: 'baixa' });
    expect(p.pedidos[0]!.modelo).toBe('barato');
    expect(p.pedidos[0]!.mensagem).toContain('cria um endpoint de health check');
  });

  it('continuar ("na verdade, adiciona também verificação do banco")', async () => {
    const { res, p } = r('{"tipo":"continuar","taskId":1,"complemento":"Incluir verificação de conexão com o banco no health check"}', 'na verdade, adiciona também verificação do banco');
    expect(await res).toMatchObject({ tipo: 'continuar', taskId: 1 });
    expect(p.pedidos[0]!.mensagem).toContain('health check');
  });

  it('status, cancelar e integrar', async () => {
    expect(await r('{"tipo":"status"}').res).toEqual({ tipo: 'status' });
    expect(await r('{"tipo":"status","taskId":"1"}').res).toEqual({ tipo: 'status', taskId: 1 });
    expect(await r('{"tipo":"cancelar","taskId":1}').res).toEqual({ tipo: 'cancelar', taskId: 1 });
    expect(await r('{"tipo":"integrar","taskIds":[1,2]}').res).toEqual({ tipo: 'integrar', taskIds: [1, 2] });
    expect(await r('{"tipo":"integrar"}').res).toEqual({ tipo: 'integrar' });
  });

  it('conversa ("quanto é 2^10?")', async () => {
    expect(await r('{"tipo":"conversa","resposta":"2^10 = 1024"}', 'quanto é 2^10?').res).toEqual({ tipo: 'conversa', resposta: '2^10 = 1024' });
  });

  it('esclarecer ("arruma aquilo")', async () => {
    expect(await r('{"tipo":"esclarecer","pergunta":"O que exatamente devo arrumar?"}', 'arruma aquilo').res).toMatchObject({ tipo: 'esclarecer' });
  });

  it('tolera cerca de código e campos nulos', async () => {
    expect(await r('```json\n{"tipo":"status","taskId":null}\n```').res).toEqual({ tipo: 'status' });
  });

  it('JSON inválido: tenta de novo uma vez', async () => {
    const { res, p } = r(['isso não é json', '{"tipo":"conversa","resposta":"oi"}']);
    expect(await res).toEqual({ tipo: 'conversa', resposta: 'oi' });
    expect(p.pedidos).toHaveLength(2);
    expect(p.pedidos[1]!.mensagem).toContain('inválida');
  });

  it('JSON inválido duas vezes vira esclarecer', async () => {
    const { res, p } = r(['nada', '{"tipo":"desconhecido"}']);
    expect((await res).tipo).toBe('esclarecer');
    expect(p.pedidos).toHaveLength(2);
  });

  it('referência a tarefa inexistente vira esclarecer', async () => {
    expect((await r('{"tipo":"continuar","taskId":9,"complemento":"x"}').res).tipo).toBe('esclarecer');
  });

  it('resume tarefas abertas pelo objetivo do brief, até 240 caracteres, com arquivos em uso', () => {
    const t = { id: 3, status: 'ativa', titulo: 'T', brief: 'x'.repeat(500) } as Tarefa;
    expect(resumirAbertas([t])[0]!.resumo.length).toBe(240);
    const b = { id: 4, status: 'ativa', titulo: 'Health', brief: '# Tarefa #4\n\n## Objetivo\nCriar /health\n\n## Contexto relevante\n- Repo' } as Tarefa;
    expect(resumirAbertas([b], new Map([[4, ['api/health.go']]]))[0]).toEqual({ id: 4, status: 'ativa', resumo: 'Health — Criar /health', arquivos: ['api/health.go'] });
  });

  it('extrairJson acha objeto no meio do texto', () => {
    expect(extrairJson('Claro! {"a":1} pronto')).toEqual({ a: 1 });
  });
});

describe('schemas para provedores', async () => {
  const { SCHEMA_JSON_RESUMO } = await import('../src/app/resumoAgente.js');
  it('schema do resumo é draft-07 sem $schema', () => {
    expect(SCHEMA_JSON_RESUMO['$schema']).toBeUndefined();
    expect(SCHEMA_JSON_RESUMO['type']).toBe('object');
  });
});
