import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { borrarCarpeta, limpio } from '../director/copia.js';
import { git, raizDelRepoGit } from '../encargo/worktree.js';
import { ErrorFabrica } from '../errores.js';
import { limpiar, mensajeDe } from '../sesion.js';
import { lineasDeMedida, medirPruebas, TIEMPO_MEDIDA_MS } from './medir.js';

const AYUDA = `Uso: nexakit pruebas [--base <rama o commit>] [--orden "<orden>"] [--tiempo <min>] [--json]

Comprueba si las pruebas de tu rama vigilan de verdad lo que cambia, en una copia desechable:
  1. Quita el cambio y pasa sus pruebas: deberían fallar.
  2. Estropea hasta 20 de las líneas cambiadas, de una en una: alguna prueba debería enterarse.
Solo informa: no cambia tu código ni bloquea nada. Sabe estropear JavaScript, TypeScript y Python.
Las órdenes del proyecto, y la de --orden, se ejecutan con tus permisos y con tus dependencias enlazadas: no lo uses si
tus pruebas tocan una base de datos o un servicio real.

--base es de dónde parte la rama (por defecto, la principal). --orden usa esa orden en vez de elegir las pruebas del cambio.
--tiempo es el máximo en minutos (3 por defecto).
Códigos de salida: 0 medido, haya huecos o no; 1 fallo; 2 argumentos inválidos.
`;

class ErrorUso extends Error {}

const commitDe = async (raiz: string, ref: string): Promise<string | null> => (await git(raiz, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).catch(() => '')).trim() || null;

async function partida(raiz: string, pedida: string | undefined): Promise<string> {
  const candidatas = pedida === undefined ? ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'] : [pedida];
  for (const ref of candidatas) {
    const commit = await commitDe(raiz, ref);
    if (commit !== null) return (await git(raiz, ['merge-base', commit, 'HEAD']).catch(() => commit)).trim();
  }
  throw new ErrorFabrica(pedida === undefined ? 'No encuentro la rama principal: indica de dónde parte el cambio con --base' : `No existe ${pedida} en este repo`);
}

export async function ejecutarCliPruebas(argv: readonly string[], io: { out: (t: string) => unknown; err: (t: string) => unknown }, opciones: { cwd?: string } = {}): Promise<number> {
  try {
    let v: { base?: string | undefined; orden?: string | undefined; tiempo?: string | undefined; json?: boolean | undefined; help?: boolean | undefined };
    try {
      v = parseArgs({ args: [...argv], strict: true, options: { base: { type: 'string' }, orden: { type: 'string' }, tiempo: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }).values;
    } catch (error) {
      throw new ErrorUso(`Argumentos no válidos: ${mensajeDe(error)}`);
    }
    if (v.help === true) {
      await io.out(AYUDA);
      return 0;
    }
    if (v.tiempo !== undefined && !/^[1-9]\d?$/u.test(v.tiempo)) throw new ErrorUso('--tiempo debe ser un entero de 1 a 99 (minutos)');
    if (v.orden?.trim() === '') throw new ErrorUso('--orden está vacía');
    const raiz = await raizDelRepoGit(opciones.cwd ?? process.cwd());
    const commit = await commitDe(raiz, 'HEAD');
    if (commit === null) throw new ErrorFabrica('El repo aún no tiene ningún commit');
    const base = await partida(raiz, v.base);
    const sucio = !(await limpio(raiz));
    const carpeta = await mkdtemp(path.join(os.tmpdir(), 'nexakit-pruebas-'));
    try {
      const m = await medirPruebas({ repo: raiz, base, commit, carpeta, tiempoMs: v.tiempo === undefined ? TIEMPO_MEDIDA_MS : Number(v.tiempo) * 60_000, ...(v.orden === undefined ? {} : { orden: v.orden }) });
      if (v.json === true) await io.out(`${JSON.stringify(m, null, 2)}\n`);
      else {
        const lineas = lineasDeMedida(m);
        const nada = base === commit ? 'La rama no tiene ningún commit nuevo.' : 'El cambio no toca código que sepa medir.';
        await io.out(`${[...(sucio ? ['Aviso: hay cambios sin commit y no se han medido.'] : []), ...(lineas.length === 0 ? [nada] : lineas)].join('\n')}\n`);
      }
      return 0;
    } finally {
      await borrarCarpeta(carpeta).catch(() => {});
    }
  } catch (error) {
    await io.err(error instanceof ErrorUso ? `${error.message}\nUsa «nexakit pruebas --help» para ver la ayuda.\n` : `${limpiar(mensajeDe(error))}\n`);
    return error instanceof ErrorUso ? 2 : 1;
  }
}
