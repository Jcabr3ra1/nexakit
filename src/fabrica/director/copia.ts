import { readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CARPETAS_DEPENDENCIAS, enlazarNodeModules, git } from '../encargo/worktree.js';
import { ErrorFabrica } from '../errores.js';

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
  await git(path.dirname(dir), [...SIN_HOOKS, 'clone', '--quiet', '--no-checkout', '--', origen, dir]);
  await git(dir, ['remote', 'remove', 'origin']);
  await git(dir, ['config', 'core.autocrlf', 'false']);
  if (process.platform === 'win32') await git(dir, ['config', 'core.longpaths', 'true']);
  const { nombre, correo } = await identidad(origen);
  await git(dir, ['config', 'user.name', nombre]);
  await git(dir, ['config', 'user.email', correo]);
  await git(dir, [...SIN_HOOKS, 'checkout', '--quiet', ...(rama === undefined ? ['--detach'] : ['-B', rama]), commit]);
}

/** Enlaza en la copia las dependencias ya instaladas del repo real, para poder ejecutar sus pruebas. */
export const enlazarDependencias = (repo: string, copia: string): Promise<void> => enlazarNodeModules(repo, copia);

export const cabeza = async (dir: string): Promise<string> => (await git(dir, ['rev-parse', '--verify', 'HEAD'])).trim();

export const ramaActual = (dir: string): Promise<string | null> => valor(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);

export const limpio = async (dir: string): Promise<boolean> => (await git(dir, ['status', '--porcelain'])).trim() === '';

/** Vuelve al último commit: tira lo que haya sin integrar (nunca lo ignorado, donde están las dependencias enlazadas). */
export async function descartarCambios(dir: string): Promise<void> {
  await git(dir, ['reset', '--hard', '--quiet']);
  await git(dir, ['clean', '-fdq', ...CARPETAS_DEPENDENCIAS.flatMap((c) => ['-e', `/${c}`])]);
}

/** Deja la copia como el área de preparación: quita lo que las comprobaciones hayan generado o tocado. */
export async function dejarComoPreparado(dir: string): Promise<void> {
  await git(dir, ['checkout', '--quiet', '--', '.']);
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

/** Prepara todo lo que haya en la copia. Lanza si queda algún conflicto sin resolver o si no hay nada que integrar. */
export async function prepararTodo(dir: string, conflictos: readonly string[]): Promise<void> {
  const pendientes: string[] = [];
  for (const archivo of conflictos) {
    const texto = await readFile(path.join(dir, archivo), 'utf8').catch(() => '');
    if (/^(?:<{7}|>{7}) /mu.test(texto)) pendientes.push(archivo);
  }
  if (pendientes.length > 0) throw new ErrorFabrica(`Quedan conflictos sin resolver en: ${pendientes.join(', ')}`);
  await git(dir, ['add', '--all', '--', '.', ...CARPETAS_DEPENDENCIAS.map((c) => `:(exclude,top)${c}`)]);
  if ((await git(dir, ['diff', '--cached', '--name-only'])).trim() === '') throw new ErrorFabrica(`No hay cambios que integrar en ${dir}`);
}

/** Hace el commit de lo preparado. Si no queda nada (otra pieza ya trajo lo mismo, o un corte tras el commit), devuelve HEAD. */
export async function confirmar(dir: string, mensaje: string): Promise<string> {
  if ((await git(dir, ['diff', '--cached', '--name-only'])).trim() !== '') await git(dir, ['commit', '--quiet', '-m', mensaje]);
  return cabeza(dir);
}

export const archivosEntre = async (dir: string, desde: string, hasta: string): Promise<string[]> =>
  (await git(dir, ['diff', '--name-only', '-z', desde, hasta])).split('\0').filter(Boolean);

/**
 * Lleva los commits de la copia al repo de la persona como una rama nueva. No cambia su rama actual ni sus archivos, y no
 * pisa una rama que ya exista: si el nombre está cogido, prueba con un número. Devuelve el nombre final.
 */
export async function traerRama(repo: string, copia: string, rama: string): Promise<string> {
  for (let i = 1; i <= 50; i += 1) {
    const nombre = i === 1 ? rama : `${rama}-${i}`;
    if ((await valor(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${nombre}`])) !== null) continue;
    await git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', copia, `HEAD:refs/heads/${nombre}`]);
    return nombre;
  }
  throw new ErrorFabrica(`No hay un nombre libre para la rama ${rama}`);
}

/** Commits que tiene ahora la rama de partida y no estaban al empezar. */
export async function avanceDesde(repo: string, base: string, rama: string | null): Promise<number> {
  const n = Number(await valor(repo, ['rev-list', '--count', `${base}..${rama === null ? 'HEAD' : `refs/heads/${rama}`}`]));
  return Number.isFinite(n) ? n : 0;
}
