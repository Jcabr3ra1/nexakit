import { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitConfigGlobalVacio } from './git-aislado.js';
import { medirPruebas } from '../dist/fabrica/pruebas/medir.js';

process.env.GIT_CONFIG_GLOBAL = gitConfigGlobalVacio;
process.env.GIT_CONFIG_NOSYSTEM = '1';
export const temporales = [];
after(() => { for (const d of temporales) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
export const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

export const PAQUETE = JSON.stringify({ type: 'module', scripts: { test: 'node --test "test/*.test.js"' } });
export const prueba = (cuerpo, archivo = 'a') => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport * as m from '../src/${archivo}.js';\ntest('x', () => { ${cuerpo} });\n`;

/** Un repo con un commit de partida (`antes`) y otro con el cambio (`despues`; `null` borra). */
export function repo(antes, despues) {
  const raiz = mkdtempSync(path.join(tmpdir(), 'medir-'));
  const carpeta = mkdtempSync(path.join(tmpdir(), 'medir-copias-'));
  temporales.push(raiz, carpeta);
  git(raiz, 'init', '-q', '-b', 'main');
  git(raiz, 'config', 'user.name', 'Prueba');
  git(raiz, 'config', 'user.email', 'prueba@example.com');
  const poner = (archivos) => {
    for (const [nombre, texto] of Object.entries(archivos)) {
      const ruta = path.join(raiz, nombre);
      mkdirSync(path.dirname(ruta), { recursive: true });
      if (texto === null) rmSync(ruta); else writeFileSync(ruta, texto);
    }
    git(raiz, 'add', '-A');
    git(raiz, 'commit', '-q', '-m', 'x');
  };
  poner({ 'package.json': PAQUETE, ...antes });
  const base = git(raiz, 'rev-parse', 'HEAD');
  git(raiz, 'switch', '-q', '-c', 'cambio');
  poner(despues);
  const medir = (extra = {}) => medirPruebas({ repo: raiz, base, commit: git(raiz, 'rev-parse', 'HEAD'), carpeta, ...extra });
  return { raiz, base, carpeta, medir };
}
export const MAYOR = { antes: { 'src/a.js': 'export const mayor = (n) => n > 18;\n' }, codigo: 'export const mayor = (n) => n >= 18;\n' };
