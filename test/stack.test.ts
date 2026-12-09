import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { carregarDetectores, detectarStack } from '../src/app/stack.js';

const fx = (n: string) => path.join(import.meta.dirname, 'fixtures', 'stacks', n);
const det = carregarDetectores();

describe('detecção de stack', () => {
  it.each([
    ['go', 'go', 'go test ./...', 'go build ./...'],
    ['rust', 'rust', 'cargo test', 'cargo build'],
    ['node-pnpm', 'node', 'pnpm test', 'pnpm run --if-present build'],
    ['java-maven', 'java-maven', './mvnw -q test', './mvnw -q -DskipTests package'],
    ['python-uv', 'python', 'uv run pytest', ''],
    ['dotnet', 'dotnet', 'dotnet test', 'dotnet build'],
    ['ruby', 'ruby', 'bundle exec rake test', ''],
  ])('%s', (fixture, stack, test, build) => {
    const s = detectarStack(fx(fixture), det, 'linux');
    expect(s.origem).toBe('deteccao');
    expect(s.stacks[0]).toBe(stack);
    expect(s.comandos.test).toBe(test);
    expect(s.comandos.build).toBe(build);
  });

  it('node: preparar instala dependências conforme o lockfile', () => {
    expect(detectarStack(fx('node-pnpm'), det, 'linux').comandos.preparar).toBe('pnpm install --frozen-lockfile');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ybyra-stack-'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    expect(detectarStack(dir, det, 'linux').comandos.preparar).toBe('npm install --no-package-lock --no-audit --no-fund');
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
    expect(detectarStack(dir, det, 'linux').comandos.preparar).toBe('npm ci --no-audit --no-fund');
    fs.writeFileSync(path.join(dir, '.ybyra.toml'), '[comandos]\npreparar = "make deps"\n');
    expect(detectarStack(dir, det, 'linux').comandos.preparar).toBe('make deps');
  });

  it('projeto sem manifesto não detecta nada', () => {
    const s = detectarStack(fx('sem-manifesto'), det, 'linux');
    expect(s.origem).toBe('nenhuma');
    expect(s.stacks).toEqual([]);
    expect(s.comandos).toEqual({ build: '', test: '', lint: '' });
  });

  it('.ybyra.toml sobrepõe comandos, com variante por sistema', () => {
    const linux = detectarStack(fx('override'), det, 'linux');
    expect(linux.origem).toBe('projeto');
    expect(linux.stacks[0]).toBe('go-custom');
    expect(linux.comandos.test).toBe('make test');
    expect(linux.comandos.build).toBe('go build ./...');
    expect(linux.comandos.lint).toBe('golangci-lint run');
    expect(linux.ignorar).toEqual(['tmp']);
    expect(linux.permitidos).toEqual(['make gen']);
    expect(detectarStack(fx('override'), det, 'windows').comandos.test).toBe('go test ./... -count=1');
  });
});
