// Preferencias globales de nexakit en ~/.nexakit/preferencias.json. Las tres primeras están apagadas salvo que la persona las pida:
// - `ahorro`: los hooks recortan la salida larga de los comandos (mod nexakit-ahorro, hooks de Codex y Antigravity).
// - `actualizar`: nexakit se actualiza solo al abrir una sesión (src/actualizar.js).
// - `subir`: proyectos en los que la persona dio permiso para subir y fusionar (src/subir.js). Se guarda aquí y nunca
//   en el repo: un repo no puede darse permiso a sí mismo.
// - `hilo`, `aviso` y `freno`: las partes del mod nexakit-sesion, encendidas salvo que valgan `false` (src/sesion-command.js).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_BYTES = 128 * 1024;
const MAX_PROYECTOS = 50;
export const PREFERENCIAS_POR_DEFECTO = Object.freeze({ ahorro: false });

const carpeta = (homeDirectory) => path.join(path.resolve(homeDirectory ?? os.homedir()), '.nexakit');
export const rutaPreferencias = (homeDirectory) => path.join(carpeta(homeDirectory), 'preferencias.json');

function normalizar(valor) {
  const base = { ...PREFERENCIAS_POR_DEFECTO };
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return base;
  if (typeof valor.ahorro === 'boolean') base.ahorro = valor.ahorro;
  if (valor.actualizar === true) base.actualizar = true;
  for (const parte of ['hilo', 'aviso', 'freno']) if (valor[parte] === false) base[parte] = false;
  if (Array.isArray(valor.subir)) {
    const texto = (t) => typeof t === 'string' && t !== '' && t.length <= 1024;
    const proyectos = valor.subir
      .filter((p) => p && texto(p.repo) && texto(p.destino))
      .map(({ repo, destino }) => ({ repo, destino }))
      .slice(-MAX_PROYECTOS);
    if (proyectos.length) base.subir = proyectos;
  }
  return base;
}

// Lectura síncrona y acotada: los hooks de Codex y Antigravity la necesitan sin await. Un enlace simbólico, un
// archivo enorme, con varios enlaces duros o con JSON roto cuentan como «sin preferencias» (todo por defecto).
export function leerPreferencias({ homeDirectory } = {}) {
  let fd;
  try {
    const dir = fs.lstatSync(carpeta(homeDirectory));
    if (!dir.isDirectory() || dir.isSymbolicLink()) return normalizar(null);
    const ruta = rutaPreferencias(homeDirectory);
    const antes = fs.lstatSync(ruta);
    if (!antes.isFile() || antes.isSymbolicLink() || antes.nlink !== 1 || antes.size > MAX_BYTES) return normalizar(null);
    fd = fs.openSync(ruta, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const abierto = fs.fstatSync(fd);
    if (!abierto.isFile() || abierto.size > MAX_BYTES || abierto.ino !== antes.ino || abierto.dev !== antes.dev) return normalizar(null);
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const leidos = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (leidos > MAX_BYTES) return normalizar(null);
    return normalizar(JSON.parse(buffer.subarray(0, leidos).toString('utf8')));
  } catch {
    return normalizar(null);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* nada que hacer */ }
    }
  }
}

// `options.ahorro` (booleano) manda sobre el archivo: lo usan las pruebas y quien ya leyó la preferencia.
export function ahorroActivo(options = {}) {
  if (typeof options?.ahorro === 'boolean') return options.ahorro;
  return leerPreferencias(options).ahorro === true;
}

// Escritura atómica: carpeta privada sin enlaces, archivo temporal exclusivo y rename.
export function guardarPreferencias(cambios, { homeDirectory } = {}) {
  const dir = carpeta(homeDirectory);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${dir} no es una carpeta segura.`);
  const ruta = rutaPreferencias(homeDirectory);
  try {
    const actual = fs.lstatSync(ruta);
    if (!actual.isFile() || actual.isSymbolicLink() || actual.nlink !== 1) throw new Error(`${ruta} no es un archivo seguro; no se toca.`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const nuevas = normalizar({ ...leerPreferencias({ homeDirectory }), ...cambios });
  const temporal = path.join(dir, `.preferencias-${process.pid}-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporal, `${JSON.stringify(nuevas, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporal, ruta);
  } finally {
    try { fs.rmSync(temporal, { force: true }); } catch { /* ya se movió */ }
  }
  return nuevas;
}
