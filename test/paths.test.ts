import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appPaths, isInside, samePath } from '../src/infra/platform/paths.js';
import { custoDe } from '../src/app/custo.js';
import { parseConfig, defaultFile } from '../src/infra/config/load.js';
import fs from 'node:fs';

describe('caminhos por sistema', () => {
  it('Linux usa XDG', () => {
    const p = appPaths({}, 'linux', '/home/u');
    expect(p.data).toBe(path.join('/home/u', '.local', 'share', 'ybyra'));
    expect(p.config).toBe(path.join('/home/u', '.config', 'ybyra'));
    expect(p.state).toBe(path.join('/home/u', '.local', 'state', 'ybyra'));
    expect(appPaths({ XDG_CONFIG_HOME: '/x' }, 'linux', '/home/u').config).toBe(path.join('/x', 'ybyra'));
  });
  it('Windows usa LOCALAPPDATA e APPDATA', () => {
    const p = appPaths({ LOCALAPPDATA: 'C:\\L', APPDATA: 'C:\\R' }, 'win32', 'C:\\u');
    expect(p.data).toBe(path.join('C:\\L', 'ybyra'));
    expect(p.logs).toBe(path.join('C:\\L', 'ybyra', 'logs'));
    expect(p.config).toBe(path.join('C:\\R', 'ybyra'));
  });
  it('compara caminhos sem diferenciar maiúsculas no Windows', () => {
    expect(samePath('/a/B', '/a/b', 'win32')).toBe(true);
    expect(samePath('/a/B', '/a/b', 'linux')).toBe(false);
    expect(isInside('/a/b', '/a/b/c')).toBe(true);
    expect(isInside('/a/b', '/a/bc')).toBe(false);
    expect(isInside('/a/B', '/a/b/c', 'win32')).toBe(true);
  });
});

describe('config e custo', () => {
  it('config padrão é válida', () => {
    const c = parseConfig(fs.readFileSync(defaultFile('config.toml'), 'utf8'));
    expect(c.executor.padrao).toBe('claude-cli');
    expect(c.merge.auto).toBe(false);
    expect(c.execucao.max_paralelo).toBe(3);
  });
  it('rejeita config inválida', () => {
    expect(() => parseConfig('[executor]\npadrao = "xyz"')).toThrow(/executor.padrao/);
  });
  it('custo usa o informado ou a tabela', () => {
    const precos = { 'claude-sonnet-5-5': { entrada: 2, saida: 10 } };
    expect(custoDe({ modelo: 'claude-sonnet-5-5', tokensEntrada: 1_000_000, tokensSaida: 100_000 }, precos)).toBeCloseTo(3);
    expect(custoDe({ modelo: 'x', tokensEntrada: 1, tokensSaida: 1, custoUsd: 0.5 }, precos)).toBe(0.5);
    expect(custoDe({ modelo: 'x', tokensEntrada: 1, tokensSaida: 1 }, precos)).toBe(0);
  });
});
