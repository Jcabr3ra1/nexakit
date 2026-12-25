import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { notaDeProyecto, reglasDelProyecto } from '../plugins/nexakit-lecciones/hooks/lecciones.js';

const tipo = (info) => (info.isFile() ? 'file' : info.isDirectory() ? 'dir' : 'other');

// El mismo `fs` que ven los mods de Claude Code, sobre Node: así las reglas de qué lección toca viven en un solo sitio.
const disco = {
  read: (ruta) => fs.readFile(ruta, 'utf8'),
  stat: async (ruta) => ({ kind: tipo(await fs.stat(ruta)) }),
  list: async (ruta) =>
    Promise.all((await fs.readdir(ruta)).map(async (name) => {
      const info = await fs.lstat(path.join(ruta, name));
      return { name, kind: tipo(info), size: info.size, isLink: info.isSymbolicLink() };
    })),
};

/** Nota con las lecciones vigentes del proyecto de `cwd`, o `null` si no hay. Nunca falla: sin lecciones se trabaja igual. */
export async function notaDeLeccionesDeProyecto(cwd, { homeDirectory = os.homedir(), sinAutomaticas = false } = {}) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  try {
    const reglas = await reglasDelProyecto(disco, homeDirectory, cwd, { sinAutomaticas });
    return reglas.length > 0 ? notaDeProyecto(reglas) : null;
  } catch {
    return null;
  }
}
