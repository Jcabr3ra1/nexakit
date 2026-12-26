// Lee el hilo que guarda el mod nexakit-sesion (~/.nexakit/hilo/<proyecto>/<sesión>.json) para enseñárselo a la persona, a
// Codex y a Antigravity. Solo lee; borrar es cosa de `nexakit sesion --borrar`.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  carpetasDelHilo, claveDeProyecto, leerHilo, MAX_BYTES_HILO, notaDeHilo, sirve, tocaEsteProyecto,
} from '../plugins/nexakit-sesion/hooks/hilo.js';
import { leerPreferencias } from './preferencias-globales.js';
import { within } from './safe-paths.js';

const ejecutar = promisify(execFile);
const NOMBRE = /^[\w-]{1,80}\.(?:json|tmp)$/u;

const baseDe = (home) => path.join(home, '.nexakit', 'hilo');

/** Carpetas que pueden ser este proyecto: el árbol principal si es un worktree, como lo ve el mod, y la ruta tal cual. */
async function raices(cwd) {
  let raiz = path.resolve(cwd);
  try {
    const { stdout } = await ejecutar('git', ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'], { cwd: raiz, timeout: 5000, windowsHide: true });
    const [comun, arriba] = stdout.trim().split(/\r?\n/u);
    raiz = path.basename(comun) === '.git' ? path.dirname(comun) : arriba;
  } catch {
    // Fuera de git el proyecto es la carpeta.
  }
  const real = await fs.realpath(raiz).catch(() => raiz);
  return [...new Set([path.normalize(raiz), real])];
}

async function esCarpeta(ruta) {
  const s = await fs.lstat(ruta).catch(() => null);
  return s?.isDirectory() === true && !s.isSymbolicLink();
}

/** Archivos de la carpeta de un proyecto, sin seguir enlaces. */
async function archivosDe(home, raiz) {
  const dir = path.join(baseDe(home), claveDeProyecto(raiz));
  for (const c of [path.join(home, '.nexakit'), baseDe(home), dir]) if (!(await esCarpeta(c))) return [];
  const salida = [];
  for (const nombre of await fs.readdir(dir)) {
    if (!NOMBRE.test(nombre)) continue;
    const ruta = path.join(dir, nombre);
    const s = await fs.lstat(ruta).catch(() => null);
    if (s?.isFile() && s.nlink === 1) salida.push({ ruta, fecha: s.mtimeMs });
  }
  return salida.sort((a, b) => b.fecha - a.fecha);
}

async function leer(ruta) {
  let f;
  try {
    f = await fs.open(ruta, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const s = await f.stat();
    return s.isFile() && s.size <= MAX_BYTES_HILO ? leerHilo(await f.readFile('utf8')) : null;
  } catch {
    return null;
  } finally {
    await f?.close();
  }
}

/** El último hilo de este proyecto, con la ruta de su archivo, o `null`. */
export async function ultimoHilo(cwd, { homeDirectory, now = Date.now() } = {}) {
  const home = path.resolve(homeDirectory ?? os.homedir());
  for (const raiz of await raices(cwd)) {
    for (const carpeta of carpetasDelHilo(raiz, home)) {
      for (const { ruta } of (await archivosDe(home, carpeta)).filter((a) => a.ruta.endsWith('.json')).slice(0, 5)) {
        const hilo = await leer(ruta);
        if (sirve(hilo, now, null) && tocaEsteProyecto(hilo, raiz)) return { hilo, ruta };
      }
    }
  }
  return null;
}

/** La nota con la que otra IA empieza sabiendo qué se hizo, o ''. Un encargo o una revisión trabajan solo con su texto. */
export async function notaParaOtraIa(cwd, options = {}) {
  if (typeof cwd !== 'string' || (options.environment ?? process.env).NEXAKIT_FABRICA_REVISION === '1') return '';
  const home = path.resolve(options.homeDirectory ?? os.homedir());
  if (within(path.join(home, '.nexakit'), path.resolve(cwd)) || leerPreferencias({ homeDirectory: home }).hilo === false) return '';
  const now = options.now ?? Date.now();
  const ultimo = await ultimoHilo(cwd, { homeDirectory: home, now });
  return ultimo ? notaDeHilo(ultimo.hilo, now, ultimo.ruta) : '';
}

/** Borra los hilos de este proyecto y devuelve cuántos eran. */
export async function borrarHilos(cwd, { homeDirectory } = {}) {
  const home = path.resolve(homeDirectory ?? os.homedir());
  let borrados = 0;
  for (const raiz of await raices(cwd)) {
    for (const { ruta } of await archivosDe(home, raiz)) {
      await fs.rm(ruta, { force: true });
      if (ruta.endsWith('.json')) borrados += 1;
    }
  }
  return borrados;
}
