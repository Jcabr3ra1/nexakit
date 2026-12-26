import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { clonar } from '../dist/fabrica/director/copia.js';

// Git para Windows a veces rechaza el enlace que acaba de crear («hardlink different from source») y la pieza se quedaba sin copia.
test('en Windows la copia de una pieza no enlaza los objetos del repo', { skip: process.platform !== 'win32' }, async (t) => {
  const raiz = mkdtempSync(path.join(os.tmpdir(), 'copia-'));
  t.after(() => rmSync(raiz, { recursive: true, force: true, maxRetries: 5 }));
  const origen = path.join(raiz, 'origen');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=p', '-c', 'user.email=p@example.com', '-c', 'commit.gpgsign=false', '-C', origen, ...a], { encoding: 'utf8', stdio: 'pipe' });
  execFileSync('git', ['init', '-q', origen]);
  writeFileSync(path.join(origen, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'x');
  const copia = path.join(raiz, 'copia');
  await clonar(origen, copia, git('rev-parse', 'HEAD').trim());

  const objetos = path.join(copia, '.git', 'objects');
  const archivos = readdirSync(objetos, { recursive: true, withFileTypes: true }).filter((a) => a.isFile());
  assert.ok(archivos.length >= 3);
  for (const a of archivos) assert.equal(statSync(path.join(a.parentPath, a.name)).nlink, 1, a.name);
});
