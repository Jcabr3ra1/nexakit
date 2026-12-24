import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import { constants, closeSync, lstatSync, openSync, readdirSync, readFileSync, type Stats } from 'node:fs';
import path from 'node:path';
import type { Encargo, ResultadoEstacion } from './conectores/tipos.js';
import type { Recorrido } from './enrutador.js';
import { ErrorFabrica } from './errores.js';
import { claveEstacion, IAExterna, NOMBRES_ESTACION, type EstadoEstacionEjecucion, type IA, type NombreEstacion } from './esquemas.js';

/** Días que se conserva un rastro antes de que `podar` lo borre. */
export const DIAS_RASTRO = 90;

const PATRON_ID = /^fab-\d{8}-\d{4}-[0-9a-f]{4}$/u;
const PATRON_REPO = /^[A-Za-z0-9._-]+$/u;
const DIA_MS = 24 * 60 * 60 * 1000;

/** Encargo tal como queda en el rastro: sin el texto del diff, solo su huella. */
export type EncargoRastro = Encargo & { diffSha256: string };

export function codigoError(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

export async function lstatSiExiste(ruta: string): Promise<Stats | null> {
  try {
    return await lstat(ruta);
  } catch (error) {
    if (codigoError(error) === 'ENOENT') return null;
    throw error;
  }
}

const dos = (n: number): string => String(n).padStart(2, '0');

/** Id del recorrido: `fab-AAAAMMDD-HHMM-<4 hex>`, con la hora local. */
export function nuevoId(fecha: Date = new Date()): string {
  const dia = `${fecha.getFullYear()}${dos(fecha.getMonth() + 1)}${dos(fecha.getDate())}`;
  const hora = `${dos(fecha.getHours())}${dos(fecha.getMinutes())}`;
  return `fab-${dia}-${hora}-${randomBytes(2).toString('hex')}`;
}

/** Nombre seguro de la carpeta del repo: su nombre saneado más 8 hex del SHA-256 de la ruta real. */
export async function nombreRepo(raiz: string): Promise<string> {
  const real = await realpath(raiz);
  const saneado = path
    .basename(real)
    .replace(/[^A-Za-z0-9._-]+/gu, '_')
    .replace(/^\.+/u, '')
    .slice(0, 48);
  const huella = createHash('sha256').update(real, 'utf8').digest('hex').slice(0, 8);
  return `${saneado || 'repo'}-${huella}`;
}

/** Crea la carpeta con `0o700` o comprueba que la que hay es una carpeta real, no un enlace. */
export async function carpetaPropia(ruta: string, quien = 'El rastro'): Promise<void> {
  let info = await lstatSiExiste(ruta);
  if (info === null) {
    try {
      await mkdir(ruta, { mode: 0o700 });
    } catch (error) {
      if (codigoError(error) !== 'EEXIST') throw error;
    }
    info = await lstat(ruta);
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new ErrorFabrica(`${quien} no sigue enlaces: ${ruta} no es una carpeta real`);
  }
  await chmod(ruta, 0o700);
}

/** Escribe un archivo nuevo con `0o600`; `wx` falla si ya existe algo ahí, también un enlace. */
async function escribirNuevo(ruta: string, contenido: string | Uint8Array): Promise<void> {
  const archivo = await open(ruta, 'wx', 0o600);
  try {
    await archivo.chmod(0o600);
    // Un texto se guarda en UTF-8; los bytes (por ejemplo, un diff) tal cual.
    await archivo.writeFile(contenido);
  } finally {
    await archivo.close();
  }
}

const TOPE_RENOMBRAR_MS = 3000;

/**
 * `rename`, con paciencia en Windows: allí falla mientras otro proceso (quien consulta el estado, el antivirus) tiene abierto
 * el archivo, casi siempre un instante. Sin reintentar, una lectura a destiempo tumbaba una pieza del director.
 */
export async function renombrar(origen: string, destino: string, hacer: typeof rename = rename, plataforma: string = process.platform, topeMs = TOPE_RENOMBRAR_MS): Promise<void> {
  const limite = Date.now() + topeMs;
  for (;;) {
    try {
      return await hacer(origen, destino);
    } catch (error) {
      if (plataforma !== 'win32' || Date.now() >= limite || !['EPERM', 'EACCES', 'EBUSY'].includes(String(codigoError(error)))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20));
    }
  }
}

/** Reemplaza un archivo de forma atómica: temporal nuevo y `rename`, que no sigue enlaces. */
export async function escribirReemplazando(ruta: string, texto: string | Uint8Array, antesDeRenombrar?: () => void | Promise<void>): Promise<void> {
  const temporal = path.join(path.dirname(ruta), `.${path.basename(ruta)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await escribirNuevo(temporal, texto);
    const preparacion = antesDeRenombrar?.();
    if (preparacion !== undefined) await preparacion;
    await renombrar(temporal, ruta);
  } catch (error) {
    await unlink(temporal).catch(() => {});
    throw error;
  }
}

const json = (valor: unknown): string => `${JSON.stringify(valor, null, 2)}\n`;

/** Deja lista `~/.nexakit/fabrica/` y devuelve su ruta. */
export async function prepararBase(home: string): Promise<string> {
  const nexakit = path.join(home, '.nexakit');
  await carpetaPropia(nexakit);
  const base = path.join(nexakit, 'fabrica');
  await carpetaPropia(base);
  return base;
}

/** Valida el nombre del repo y deja listas `~/.nexakit/fabrica/` y `~/.nexakit/fabrica/<repo>/`. */
async function prepararCarpetaRepo(home: string, repo: string): Promise<string> {
  if (!PATRON_REPO.test(repo) || repo === '.' || repo === '..') {
    throw new ErrorFabrica(`Nombre de repo no válido para el rastro: ${repo}`);
  }
  const base = await prepararBase(home);
  const dirRepo = path.join(base, repo);
  await carpetaPropia(dirRepo);
  return dirRepo;
}

/** Crea `~/.nexakit/fabrica/<repo>/<id>/` con `recorrido.json`. */
export async function crear(home: string, repo: string, r: Recorrido): Promise<{ id: string; dir: string }> {
  const dirRepo = await prepararCarpetaRepo(home, repo);

  for (let intento = 0; intento < 16; intento += 1) {
    const id = nuevoId();
    const dir = path.join(dirRepo, id);
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (error) {
      if (codigoError(error) === 'EEXIST') continue;
      throw error;
    }
    await chmod(dir, 0o700);
    await escribirNuevo(path.join(dir, 'recorrido.json'), json(r));
    return { id, dir };
  }
  throw new ErrorFabrica('No se pudo reservar un id libre para el rastro');
}

/** Guarda la última propuesta del repo en `~/.nexakit/fabrica/<repo>/propuesta.json`. Devuelve la ruta. */
export async function guardarPropuesta(home: string, repo: string, r: Recorrido): Promise<string> {
  const ruta = path.join(await prepararCarpetaRepo(home, repo), 'propuesta.json');
  await escribirReemplazando(ruta, json(r));
  return ruta;
}

/**
 * Lee `propuesta.json` del repo, sin seguir enlaces. `null` si no existe o no es un archivo normal;
 * si el JSON no se puede leer, lanza.
 */
export function leerPropuesta(home: string, repo: string): unknown {
  if (!PATRON_REPO.test(repo) || repo === '.' || repo === '..') return null;
  const base = path.join(home, '.nexakit', 'fabrica');
  for (const carpeta of [base, path.join(base, repo)]) {
    const info = lstatSync(carpeta, { throwIfNoEntry: false });
    if (info === undefined || !info.isDirectory() || info.isSymbolicLink()) return null;
  }
  const archivo = path.join(base, repo, 'propuesta.json');
  const info = lstatSync(archivo, { throwIfNoEntry: false });
  if (info === undefined || !info.isFile()) return null;
  const fd = openSync(archivo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return JSON.parse(readFileSync(fd, 'utf8')) as unknown;
  } finally {
    closeSync(fd);
  }
}

const NOMBRE_PLAN_BANCO = 'banco-plan.json';

/** Guarda el plan del banco en `~/.nexakit/fabrica/banco-plan.json` (0o600, atómico, sin seguir enlaces). */
export async function guardarPlanBanco(home: string, plan: unknown): Promise<string> {
  const ruta = path.join(await prepararBase(home), NOMBRE_PLAN_BANCO);
  await escribirReemplazando(ruta, json(plan));
  return ruta;
}

/**
 * Consume el plan guardado del banco: lo mueve con un `rename` a un nombre propio (solo uno de dos procesos
 * simultáneos lo consigue; el otro recibe `null`), lo lee sin seguir enlaces y borra la copia. `null` si no hay plan,
 * no es un archivo normal o no se puede leer. Una aprobación vale para una sola ejecución.
 */
export async function consumirPlanBanco(home: string): Promise<unknown> {
  const base = path.join(home, '.nexakit', 'fabrica');
  const carpeta = await lstatSiExiste(base);
  if (carpeta === null || !carpeta.isDirectory() || carpeta.isSymbolicLink()) return null;
  const origen = path.join(base, NOMBRE_PLAN_BANCO);
  const propio = path.join(base, `.${NOMBRE_PLAN_BANCO}.${randomBytes(6).toString('hex')}.consumido`);
  try {
    await rename(origen, propio);
  } catch {
    return null;
  }
  try {
    const info = await lstat(propio);
    if (!info.isFile() || info.size > 1024 * 1024) return null;
    const fd = await open(propio, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      return JSON.parse(await fd.readFile('utf8')) as unknown;
    } finally {
      await fd.close();
    }
  } catch {
    return null;
  } finally {
    await unlink(propio).catch(() => {});
  }
}

/** Estado vivo de una estación del recorrido en curso, tal como lo muestra la barra. */
export interface EstacionActiva {
  /** Una estación de la fábrica o `encargo` (programar con otra IA en un worktree). */
  estacion: NombreEstacion | 'encargo';
  ia: IA | null;
  modelo: string | null;
  esfuerzo: string | null;
  estado: EstadoEstacionEjecucion;
  tokens: number;
}

/** Contenido de `~/.nexakit/fabrica/activo.json`: el recorrido que corre ahora en ese proceso. */
export interface Activo {
  pid: number;
  id: string;
  repo: string;
  /** Carpeta en la que se trabaja: la barra solo lo enseña en las sesiones de ese proyecto. */
  raiz: string;
  /** Repo del que cuelga, si `raiz` es una copia (un worktree o la del director). */
  proyecto?: string;
  /** Hora de la escritura, en ISO 8601. */
  actualizado: string;
  estaciones: EstacionActiva[];
}

/**
 * Lee `activo.json` sin seguir enlaces. `null` si no existe, no es un archivo normal o no se entiende:
 * es un dato de cortesía para la barra, nunca debe hacer fallar a nadie.
 */
export function leerActivo(home: string): Activo | null {
  try {
    const base = path.join(home, '.nexakit', 'fabrica');
    const carpeta = lstatSync(base, { throwIfNoEntry: false });
    if (carpeta === undefined || !carpeta.isDirectory() || carpeta.isSymbolicLink()) return null;
    const archivo = path.join(base, 'activo.json');
    const info = lstatSync(archivo, { throwIfNoEntry: false });
    if (info === undefined || !info.isFile()) return null;
    const fd = openSync(archivo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const valor: unknown = JSON.parse(readFileSync(fd, 'utf8'));
      if (typeof valor !== 'object' || valor === null || typeof (valor as { pid?: unknown }).pid !== 'number') return null;
      return valor as Activo;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Publica el estado vivo en `~/.nexakit/fabrica/activo.json` (escritura atómica, `0o600`, sin seguir enlaces).
 * Con `null` lo borra, pero solo si es de este proceso: el de otro `pid` no se toca.
 */
export async function guardarActivo(home: string, activo: Activo | null): Promise<void> {
  if (activo !== null) {
    await escribirReemplazando(path.join(await prepararBase(home), 'activo.json'), json(activo));
    return;
  }
  const actual = leerActivo(home);
  if (actual === null || actual.pid !== process.pid) return;
  try {
    // `unlink` quita el archivo o el enlace mismo, nunca su destino.
    await unlink(path.join(home, '.nexakit', 'fabrica', 'activo.json'));
  } catch (error) {
    if (codigoError(error) !== 'ENOENT') throw error;
  }
}

/** Guarda el encargo (sin el diff) y el resultado en el archivo de esa ejecución. */
export async function guardarEstacion(
  dir: string,
  estacion: NombreEstacion,
  encargo: EncargoRastro,
  resultado: ResultadoEstacion,
  revisionDe?: IAExterna,
): Promise<void> {
  if (!estacionValida(estacion, revisionDe)) {
    throw new ErrorFabrica(`Estación desconocida en el rastro: ${estacion}`);
  }
  await escribirNuevo(path.join(dir, `${claveEstacion(estacion, revisionDe)}.json`), json({ estacion, encargo, resultado }));
}

function estacionValida(estacion: NombreEstacion, revisionDe?: IAExterna): boolean {
  return (NOMBRES_ESTACION as readonly string[]).includes(estacion)
    && (revisionDe === undefined || (estacion === 'codigo' && IAExterna.safeParse(revisionDe).success));
}

/** Reescribe `estado.json` con el estado actual del recorrido. */
export async function guardarEstado(dir: string, estado: unknown): Promise<void> {
  await escribirReemplazando(path.join(dir, 'estado.json'), json(estado));
}

/** Lee el informe de una ejecución sin seguir enlaces. `null` si no existe o no es un archivo normal. */
export function leerEstacion(dir: string, estacion: NombreEstacion, revisionDe?: IAExterna): { encargo?: EncargoRastro; resultado?: ResultadoEstacion } | null {
  if (!estacionValida(estacion, revisionDe)) return null;
  const archivo = path.join(dir, `${claveEstacion(estacion, revisionDe)}.json`);
  const info = lstatSync(archivo, { throwIfNoEntry: false });
  if (info === undefined || !info.isFile()) return null;
  const fd = openSync(archivo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const dato = JSON.parse(readFileSync(fd, 'utf8')) as unknown;
    return typeof dato === 'object' && dato !== null ? (dato as { encargo?: EncargoRastro; resultado?: ResultadoEstacion }) : null;
  } finally {
    closeSync(fd);
  }
}

/** JSON de un archivo del recorrido, sin seguir enlaces. `null` si no existe o no es un archivo normal; lanza si no es JSON. */
function leerJsonDelRecorrido(dir: string, nombre: string): unknown {
  const archivo = path.join(dir, nombre);
  const info = lstatSync(archivo, { throwIfNoEntry: false });
  if (info === undefined || !info.isFile()) return null;
  const fd = openSync(archivo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return JSON.parse(readFileSync(fd, 'utf8')) as unknown;
  } finally {
    closeSync(fd);
  }
}

/** Lee `recorrido.json` de un recorrido, sin seguir enlaces. `null` si no existe. */
export function leerRecorrido(dir: string): unknown {
  return leerJsonDelRecorrido(dir, 'recorrido.json');
}

/** Guarda en `claude.json` los hallazgos que la sesión de Claude aportó al recorrido (`0o600`, sin seguir enlaces). */
export async function guardarHallazgosClaude(dir: string, hallazgos: unknown): Promise<void> {
  const ruta = path.join(dir, 'claude.json');
  if (lstatSync(ruta, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new ErrorFabrica('El rastro no sigue enlaces: claude.json es un enlace');
  }
  await escribirReemplazando(ruta, json(hallazgos));
}

/** Lee `claude.json`, sin seguir enlaces. `null` si no existe; lanza si no es JSON. */
export function leerHallazgosClaude(dir: string): unknown {
  return leerJsonDelRecorrido(dir, 'claude.json');
}

/** Lee `veredictos.json` (los veredictos ya aplicados a la evidencia), sin seguir enlaces. `null` si no existe; lanza si no es JSON. */
export function leerVeredictos(dir: string): unknown {
  return leerJsonDelRecorrido(dir, 'veredictos.json');
}

/** Guarda `veredictos.json` con `0o600`, con un temporal y `rename` para no seguir enlaces. */
export async function guardarVeredictos(dir: string, datos: unknown): Promise<void> {
  const ruta = path.join(dir, 'veredictos.json');
  if (lstatSync(ruta, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new ErrorFabrica('El rastro no sigue enlaces: veredictos.json es un enlace');
  }
  await escribirReemplazando(ruta, json(datos));
}

/** Guarda `archivos.json`: las rutas del diff que se envió a los revisores (`0o600`, sin seguir enlaces). */
export async function guardarArchivosDiff(dir: string, archivos: readonly string[]): Promise<void> {
  const ruta = path.join(dir, 'archivos.json');
  if (lstatSync(ruta, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new ErrorFabrica('El rastro no sigue enlaces: archivos.json es un enlace');
  }
  await escribirReemplazando(ruta, json(archivos));
}

/** Lee `archivos.json`. `null` si no consta, no es legible o no es una lista de textos: nada se da por revisado. */
export function leerArchivosDiff(dir: string): string[] | null {
  let dato: unknown;
  try {
    dato = leerJsonDelRecorrido(dir, 'archivos.json');
  } catch {
    return null;
  }
  return Array.isArray(dato) && dato.every((x) => typeof x === 'string') ? (dato as string[]) : null;
}

/** Guarda `consolidado.md` con `0o600`, con un temporal y `rename` para no seguir enlaces. Devuelve la ruta. */
export async function guardarConsolidado(dir: string, texto: string): Promise<string> {
  const ruta = path.join(dir, 'consolidado.md');
  if (lstatSync(ruta, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new ErrorFabrica('El rastro no sigue enlaces: consolidado.md es un enlace');
  }
  await escribirReemplazando(ruta, texto);
  return ruta;
}

/**
 * Lee `estado.json` del recorrido `id` en cualquier repo del rastro, sin seguir enlaces.
 * Devuelve `null` si el id no tiene la forma esperada o no hay estado guardado.
 */
export function leerEstado(home: string, id: string): unknown {
  if (!PATRON_ID.test(id)) return null;
  const base = path.join(home, '.nexakit', 'fabrica');
  const carpetaReal = (ruta: string): boolean => {
    const info = lstatSync(ruta, { throwIfNoEntry: false });
    return info !== undefined && info.isDirectory() && !info.isSymbolicLink();
  };
  if (!carpetaReal(base)) return null;
  for (const repo of readdirSync(base).sort()) {
    const dir = path.join(base, repo, id);
    if (!carpetaReal(path.join(base, repo)) || !carpetaReal(dir)) continue;
    const archivo = path.join(dir, 'estado.json');
    const info = lstatSync(archivo, { throwIfNoEntry: false });
    if (info === undefined || !info.isFile()) continue;
    const fd = openSync(archivo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      return JSON.parse(readFileSync(fd, 'utf8')) as unknown;
    } finally {
      closeSync(fd);
    }
  }
  return null;
}

/**
 * Carpetas de los recorridos de un repo, de la más antigua a la más reciente. Solo carpetas reales con un id válido:
 * un enlace o un nombre ajeno se deja fuera. Vacío si el repo no tiene rastro.
 */
export function carpetasDeRecorridos(home: string, repo: string): string[] {
  if (!PATRON_REPO.test(repo) || repo === '.' || repo === '..') return [];
  const carpetaReal = (ruta: string): boolean => {
    const info = lstatSync(ruta, { throwIfNoEntry: false });
    return info !== undefined && info.isDirectory() && !info.isSymbolicLink();
  };
  const dirRepo = path.join(home, '.nexakit', 'fabrica', repo);
  if (!carpetaReal(path.join(home, '.nexakit', 'fabrica')) || !carpetaReal(dirRepo)) return [];
  return readdirSync(dirRepo)
    .filter((id) => PATRON_ID.test(id))
    .sort()
    .map((id) => path.join(dirRepo, id))
    .filter(carpetaReal);
}

const PATRON_ID_ENCARGO = /^[a-z0-9-]+-[0-9a-f]{6}$/u;

/**
 * Borra las carpetas de `~/.nexakit/encargos/` sin actividad en los últimos `dias` (el informe y el diff de un encargo
 * caducan como el rastro). Nunca sigue enlaces. Si una carpeta aún tiene su worktree `repo/`, primero se quita con la
 * misma lógica que el barrido de huérfanos (`git worktree prune` solo si el repo del candado lo tiene registrado) y se
 * respeta si su proceso sigue vivo. Devuelve los ids borrados.
 */
export async function podarEncargos(home: string, dias: number = DIAS_RASTRO): Promise<string[]> {
  if (!Number.isFinite(dias) || dias <= 0) throw new ErrorFabrica('Los días de poda deben ser un número positivo');
  const base = path.join(home, '.nexakit', 'encargos');
  const infoBase = await lstatSiExiste(base);
  if (infoBase === null || infoBase.isSymbolicLink() || !infoBase.isDirectory()) return [];
  const limite = Date.now() - dias * DIA_MS;
  const borrados: string[] = [];
  for (const id of (await readdir(base)).sort()) {
    if (!PATRON_ID_ENCARGO.test(id)) continue;
    const dir = path.join(base, id);
    const info = await lstatSiExiste(dir);
    if (info === null || info.isSymbolicLink() || !info.isDirectory() || info.mtimeMs >= limite) continue;
    // Import dinámico: `worktree.ts` ya importa de este módulo.
    const { quitarWorktreeDeCarpeta } = await import('./encargo/worktree.js');
    try {
      await quitarWorktreeDeCarpeta(dir, id);
    } catch {
      // Su proceso sigue vivo: no se toca.
      continue;
    }
    await rm(dir, { recursive: true, force: true });
    borrados.push(id);
  }
  return borrados;
}

/**
 * Borra los rastros sin actividad en los últimos `dias` (y, con ellos, los encargos de `~/.nexakit/encargos/`). Nunca
 * sigue enlaces: una carpeta de repo o de recorrido que sea un enlace se deja tal cual. Devuelve los ids de los
 * recorridos borrados.
 */
export async function podar(home: string, dias: number = DIAS_RASTRO): Promise<string[]> {
  if (!Number.isFinite(dias) || dias <= 0) throw new ErrorFabrica('Los días de poda deben ser un número positivo');
  // Los encargos (`~/.nexakit/encargos/`) caducan con la misma limpieza; un fallo ahí no impide podar los rastros.
  const encargos = podarEncargos(home, dias).catch(() => []);
  try {
    return await podarRastros(home, dias);
  } finally {
    await encargos;
  }
}

async function podarRastros(home: string, dias: number): Promise<string[]> {
  const base = path.join(home, '.nexakit', 'fabrica');
  const infoBase = await lstatSiExiste(base);
  if (infoBase === null || infoBase.isSymbolicLink() || !infoBase.isDirectory()) return [];
  const limite = Date.now() - dias * DIA_MS;
  const borrados: string[] = [];
  for (const repo of (await readdir(base)).sort()) {
    const dirRepo = path.join(base, repo);
    const infoRepo = await lstatSiExiste(dirRepo);
    if (infoRepo === null || infoRepo.isSymbolicLink() || !infoRepo.isDirectory()) continue;
    for (const id of (await readdir(dirRepo)).sort()) {
      if (!PATRON_ID.test(id)) continue;
      const dir = path.join(dirRepo, id);
      const info = await lstatSiExiste(dir);
      if (info === null || info.isSymbolicLink() || !info.isDirectory()) continue;
      if (info.mtimeMs >= limite) continue;
      // `rm` borra los enlaces de dentro sin seguirlos.
      await rm(dir, { recursive: true, force: true });
      borrados.push(id);
    }
  }
  return borrados;
}
