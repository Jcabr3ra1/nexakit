import { readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CARPETAS_DEPENDENCIAS, DIFF_APLICABLE, enlazarNodeModules, git, gitBytes } from '../encargo/worktree.js';
import { ErrorFabrica } from '../errores.js';
import { escribirReemplazando } from '../rastro.js';

const SIN_HOOKS = ['-c', `core.hooksPath=${os.devNull}`];

export const borrarCarpeta = (ruta: string): Promise<void> => rm(ruta, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/** Valor de git en el repo de la persona, o `null` si no lo tiene. */
const valor = async (raiz: string, args: string[]): Promise<string | null> => (await git(raiz, args).catch(() => '')).trim() || null;

/**
 * Identidad para los commits: la configurada en el repo; si no hay, una genérica (nunca la de otra persona del historial).
 */
async function identidad(raiz: string): Promise<{ nombre: string; correo: string }> {
  const nombre = await valor(raiz, ['config', 'user.name']);
  const correo = await valor(raiz, ['config', 'user.email']);
  return nombre !== null && correo !== null ? { nombre, correo } : { nombre: 'nexakit', correo: 'nexakit@localhost' };
}

/**
 * Clona `origen` en `dir`, en el commit `commit`. Es un clon y no un worktree para que sus commits y ramas no toquen el
 * repo de la persona: así puede seguir trabajando en él mientras corre el director. Sin `origin`, nadie puede subir ni
 * empujar nada desde aquí por error.
 */
export async function clonar(origen: string, dir: string, commit: string, rama?: string): Promise<void> {
  // En Windows, git a veces rechaza el enlace duro que él mismo crea («hardlink different from source»): se copia.
  const sinEnlaces = process.platform === 'win32' ? ['--no-hardlinks'] : [];
  await git(path.dirname(dir), [...SIN_HOOKS, 'clone', '--quiet', '--no-checkout', ...sinEnlaces, '--', origen, dir]);
  await git(dir, ['config', 'core.autocrlf', 'false']);
  if (process.platform === 'win32') await git(dir, ['config', 'core.longpaths', 'true']);
  const { nombre, correo } = await identidad(origen);
  await git(dir, ['config', 'user.name', nombre]);
  await git(dir, ['config', 'user.email', correo]);
  await git(dir, [...SIN_HOOKS, 'checkout', '--quiet', ...(rama === undefined ? ['--detach'] : ['-B', rama]), commit]);
  // Al final: Git LFS baja los archivos grandes de `origin` durante el checkout.
  await git(dir, ['remote', 'remove', 'origin']);
}

/** Enlaza en la copia las dependencias ya instaladas del repo real, para poder ejecutar sus pruebas. */
export const enlazarDependencias = (repo: string, copia: string): Promise<void> => enlazarNodeModules(repo, copia);

export const cabeza = async (dir: string): Promise<string> => (await git(dir, ['rev-parse', '--verify', 'HEAD'])).trim();

export const ramaActual = (dir: string): Promise<string | null> => valor(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);

// `--untracked-files`: con `status.showUntrackedFiles=no` en la configuración de la persona, un archivo nuevo no se vería.
const estadoDe = async (dir: string, ...mas: string[]): Promise<string[]> => (await git(dir, ['status', '--porcelain', '--untracked-files=normal', ...mas])).split('\n').filter((l) => l !== '');

export const limpio = async (dir: string): Promise<boolean> => (await estadoDe(dir)).length === 0;

/** Si no hay nada en la copia que no esté ya en `commit`: ni commits, ni cambios, ni otra rama, ni un `stash`. */
export async function sinRestos(dir: string, commit: string, conIgnorados: boolean): Promise<boolean> {
  if ((await cabeza(dir)) !== commit) return false;
  // `stas[h]`: sin comodín, git le añadiría `/*` y no encontraría el `stash`.
  if ((await git(dir, ['rev-list', '-n', '1', '--branches', '--glob=refs/stas[h]', '--not', commit])).trim() !== '') return false;
  const dependencias = new Set(CARPETAS_DEPENDENCIAS.map((c) => `!! ${c}`));
  return (await estadoDe(dir, ...(conIgnorados ? ['--ignored'] : []))).every((l) => dependencias.has(l.replace(/\/$/u, '')));
}

/** Guarda en `archivo` todo lo que hay en la copia desde `desde` y aún no se ha integrado, antes de tirarlo. */
export async function guardarDescartado(dir: string, desde: string, archivo: string): Promise<string | null> {
  await git(dir, ['add', '--all', '--', '.', ...CARPETAS_DEPENDENCIAS.map((c) => `:(exclude,top)${c}`)]);
  const diff = await gitBytes(dir, ['diff', '--cached', '--binary', '--no-renames', '--no-relative', ...DIFF_APLICABLE, desde]);
  if (diff.length === 0) return null;
  await escribirReemplazando(archivo, diff);
  return archivo;
}

/** Vuelve a `commit` (por defecto, el último): tira lo que haya sin integrar, nunca lo ignorado (las dependencias enlazadas). */
export async function descartarCambios(dir: string, commit = 'HEAD'): Promise<void> {
  await git(dir, ['reset', '--hard', '--quiet', commit]);
  await git(dir, ['clean', '-fdq', ...CARPETAS_DEPENDENCIAS.flatMap((c) => ['-e', `/${c}`])]);
}

/** Aplica el diff y lo deja preparado. Devuelve los archivos en conflicto (con sus marcas), si los hay. */
export async function aplicar(dir: string, diff: string): Promise<string[]> {
  try {
    await git(dir, ['apply', '--3way', '--whitespace=nowarn', '--', diff]);
    return [];
  } catch (error) {
    const conflictos = [...new Set((await git(dir, ['ls-files', '--unmerged', '-z'])).split('\0').filter(Boolean).map((l) => l.slice(l.indexOf('\t') + 1)))];
    if (conflictos.length === 0) throw error;
    return conflictos;
  }
}

/** Lanza si alguno de los archivos que chocaron conserva las marcas de conflicto. */
export async function sinMarcas(dir: string, conflictos: readonly string[]): Promise<void> {
  const pendientes: string[] = [];
  for (const archivo of conflictos) {
    const texto = await readFile(path.join(dir, archivo), 'utf8').catch(() => '');
    if (/^(?:<{7}|>{7}) /mu.test(texto)) pendientes.push(archivo);
  }
  if (pendientes.length > 0) throw new ErrorFabrica(`Quedan conflictos sin resolver en: ${pendientes.join(', ')}`);
}

/** Prepara todo lo que haya en la copia. Lanza si queda algún conflicto sin resolver o si no hay nada que integrar. */
export async function prepararTodo(dir: string, conflictos: readonly string[]): Promise<void> {
  await sinMarcas(dir, conflictos);
  await git(dir, ['add', '--all', '--', '.', ...CARPETAS_DEPENDENCIAS.map((c) => `:(exclude,top)${c}`)]);
  if ((await git(dir, ['diff', '--cached', '--name-only'])).trim() === '') throw new ErrorFabrica(`No hay cambios que integrar en ${dir}`);
}

/**
 * El commit de lo preparado, sin mover todavía la rama: primero se prueba y, si pasa, `avanzarHasta` lo integra. Así se integra
 * justo lo que se probó. Si no hay nada nuevo (otra pieza ya trajo lo mismo), es `padre`. No corre hooks ni pide firma.
 */
export async function preparar(dir: string, padre: string, mensaje: string): Promise<string> {
  const arbol = (await git(dir, ['write-tree'])).trim();
  if (arbol === (await git(dir, ['rev-parse', `${padre}^{tree}`])).trim()) return padre;
  return (await git(dir, ['commit-tree', arbol, '-p', padre, '-m', mensaje])).trim();
}

/** Lleva la rama de `de` a `a`; falla si alguien hizo un commit entre medias. No toca los archivos. */
export const avanzarHasta = async (dir: string, de: string, a: string): Promise<void> => {
  if (de !== a) await git(dir, [...SIN_HOOKS, 'update-ref', 'HEAD', a, de]);
};

export const archivosEntre = async (dir: string, desde: string, hasta: string): Promise<string[]> =>
  (await git(dir, ['diff', '--name-only', '--no-renames', '-z', desde, hasta])).split('\0').filter(Boolean);

const partesDeOrden = (orden: string): string[] =>
  orden.split(/[\s"'`=;&|()<>]+/u).map((p) => p.replace(/\\/gu, '/').replace(/^\.\//u, '')).filter((p) => p !== '' && !p.startsWith('-') && !/^(?:\/|[A-Za-z]:)|(?:^|\/)\.\.(?:\/|$)/u.test(p));

async function scriptsEn(dir: string, version: string): Promise<Record<string, unknown>> {
  try {
    const { scripts } = JSON.parse(await git(dir, ['show', `${version}:package.json`])) as { scripts?: Record<string, unknown> };
    return scripts ?? {};
  } catch {
    return {};
  }
}

/**
 * Si la orden usa algo que no existía en `antes` y en `ahora` sí (un archivo de pruebas nuevo, un script de package.json): allí
 * fallaría por no encontrarlo, y eso no quiere decir que ya estuviera roto.
 */
export async function usaAlgoNuevo(dir: string, orden: string, antes: string, ahora: string): Promise<boolean> {
  for (const parte of partesDeOrden(orden)) {
    const esta = async (commit: string): Promise<boolean> => (await valor(dir, ['--literal-pathspecs', 'ls-tree', '--name-only', commit, '--', parte])) !== null;
    if ((await esta(ahora)) && !(await esta(antes))) return true;
  }
  const nombres = [...orden.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/gu)].map((m) => m[1] as string);
  if (nombres.length === 0) return false;
  const [nuevos, viejos] = await Promise.all([scriptsEn(dir, ahora), scriptsEn(dir, antes)]);
  return nombres.some((n) => Object.hasOwn(nuevos, n) && !Object.hasOwn(viejos, n));
}

/**
 * Lleva los commits de la copia al repo de la persona como una rama nueva. No cambia su rama actual ni sus archivos, y no
 * pisa una rama que ya exista: si el nombre está cogido, prueba con un número. Devuelve el nombre final.
 */
export async function traerRama(repo: string, copia: string, rama: string): Promise<string> {
  // Con una rama llamada `director`, git no admite `director/algo`.
  const cogida = (await valor(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${rama.split('/')[0]}`])) !== null;
  const libre = cogida ? `nexakit-${rama.replace(/\//gu, '-')}` : rama;
  for (let i = 1; i <= 50; i += 1) {
    const nombre = i === 1 ? libre : `${libre}-${i}`;
    if ((await valor(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${nombre}`])) !== null) continue;
    await git(repo, [...SIN_HOOKS, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', copia, `HEAD:refs/heads/${nombre}`]);
    return nombre;
  }
  throw new ErrorFabrica(`No hay un nombre libre para la rama ${rama}`);
}

/** Commits que tiene ahora la rama de partida y no estaban al empezar. */
export async function avanceDesde(repo: string, base: string, rama: string | null): Promise<number> {
  const n = Number(await valor(repo, ['rev-list', '--count', `${base}..${rama === null ? 'HEAD' : `refs/heads/${rama}`}`]));
  return Number.isFinite(n) ? n : 0;
}
