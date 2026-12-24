import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, readFile, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { esComponenteProtegido, normalizarComponente } from './conectores/antigravity.js';

const execFileAsync = promisify(execFile);

export interface EntradaDisco {
  size?: number;
  mtimeMs?: number;
  kind: string;
  sha256?: string;
  /**
   * Archivo regular sin seguir en Git que Git ignora (`.gitignore`, `.git/info/exclude` o el global). Solo informativo:
   * `comparar` no lo mira; lo usa `clasificarCambios`.
   */
  ignorado?: boolean;
}
/** Mapa de ruta relativa a su huella; las claves `.git/*` fijan el estado de Git. */
export type Instantanea = Map<string, EntradaDisco>;

const digest = (valor: string | Uint8Array): string => createHash('sha256').update(valor).digest('hex');

async function git(raiz: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: raiz,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  return stdout;
}

function codigoError(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

/** Tope de entradas por carpeta de Git vigilada (`hooks`, `info`): si `core.hooksPath` apunta a algo enorme, se corta. */
const MAX_ENTRADAS_GIT = 2_000;

/** Huella de un archivo regular sin seguir enlaces (`O_NOFOLLOW`), o `undefined` si no es un archivo regular. */
async function huellaArchivo(ruta: string): Promise<string | undefined> {
  let info;
  try {
    info = await lstat(ruta);
  } catch (error) {
    if (codigoError(error) === 'ENOENT') return undefined;
    throw error;
  }
  if (!info.isFile()) return undefined;
  const hash = createHash('sha256');
  const archivo = await open(ruta, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    for await (const trozo of archivo.createReadStream({ autoClose: false })) hash.update(trozo as Buffer);
  } finally {
    await archivo.close();
  }
  return hash.digest('hex');
}

/**
 * Huella de un archivo de configuración de Git (`config`, `config.worktree`) con su tipo: ausente, archivo regular (su
 * contenido), enlace simbólico (su destino y el contenido del destino resuelto con `realpath`, de modo que editar el
 * destino se nota) u otra cosa. Nunca colapsa a «ausente» un enlace ni un tipo raro.
 */
async function huellaConfigGit(ruta: string, clave: string, entradas: Instantanea): Promise<void> {
  let info;
  try {
    info = await lstat(ruta);
  } catch (error) {
    if (codigoError(error) !== 'ENOENT') throw error;
    entradas.set(clave, { kind: 'git', sha256: digest('absent') });
    return;
  }
  if (info.isSymbolicLink()) {
    const destino = await readlink(ruta);
    let contenido = 'unresolved';
    try {
      // `realpath` ya no pasa por enlaces: el destino es el archivo de verdad (o algo que no es un archivo).
      contenido = (await huellaArchivo(await realpath(ruta))) ?? 'not-a-file';
    } catch (error) {
      if (codigoError(error) !== 'ENOENT') throw error;
    }
    entradas.set(clave, { kind: 'git-symlink', sha256: digest(`${destino}\0${contenido}`) });
    return;
  }
  if (!info.isFile()) {
    entradas.set(clave, { kind: 'git-other' });
    return;
  }
  entradas.set(clave, { kind: 'git', sha256: (await huellaArchivo(ruta)) ?? digest('absent') });
}

/**
 * Recorre una carpeta de metadatos de Git (`hooks`, `info`): cada archivo con su contenido y su modo (un hook que pasa
 * a ejecutable cuenta), cada enlace con su destino. Una carpeta ausente queda como `absent`. Si la propia carpeta es un
 * enlace se anota su destino y se recorre el destino resuelto con `realpath` (los enlaces de dentro no se siguen).
 */
async function recorrerCarpetaGit(carpeta: string, clave: string, entradas: Instantanea): Promise<void> {
  let raizInfo;
  try {
    raizInfo = await lstat(carpeta);
  } catch (error) {
    if (codigoError(error) !== 'ENOENT') throw error;
    entradas.set(clave, { kind: 'git', sha256: digest('absent') });
    return;
  }
  let directorio = carpeta;
  if (raizInfo.isSymbolicLink()) {
    entradas.set(clave, { kind: 'git-symlink', sha256: digest(await readlink(carpeta)) });
    try {
      directorio = await realpath(carpeta);
      raizInfo = await lstat(directorio);
    } catch (error) {
      if (codigoError(error) !== 'ENOENT') throw error;
      entradas.set(`${clave}/@destino`, { kind: 'git-unresolved' });
      return;
    }
  }
  if (!raizInfo.isDirectory()) {
    entradas.set(directorio === carpeta ? clave : `${clave}/@destino`, { kind: 'git-other' });
    return;
  }
  let contadas = 0;
  const pendientes: Array<[string, string]> = [[directorio, clave]];
  while (pendientes.length > 0) {
    const [dir, prefijo] = pendientes.shift() as [string, string];
    for (const nombre of (await readdir(dir)).sort()) {
      contadas += 1;
      if (contadas > MAX_ENTRADAS_GIT) {
        entradas.set(`${clave}/…`, { kind: 'git-truncated' });
        return;
      }
      const completa = path.join(dir, nombre);
      const relativa = `${prefijo}/${nombre}`;
      const info = await lstat(completa);
      if (info.isSymbolicLink()) {
        entradas.set(relativa, { kind: 'git-symlink', sha256: digest(await readlink(completa)) });
      } else if (info.isDirectory()) {
        entradas.set(relativa, { kind: 'git-directory' });
        pendientes.push([completa, relativa]);
      } else if (info.isFile()) {
        entradas.set(relativa, { size: info.size, kind: `git-file-${(info.mode & 0o777).toString(8)}`, sha256: await huellaArchivo(completa) });
      } else {
        entradas.set(relativa, { kind: 'git-other' });
      }
    }
  }
}

/**
 * Fija la configuración de Git que ejecuta código fuera de cualquier sandbox: `config` (y `config.worktree`), los hooks
 * (los de `core.hooksPath` y los de la carpeta común) y `info/` (`exclude`, `attributes`, `sparse-checkout`...).
 */
async function instantaneaConfigGit(raiz: string, entradas: Instantanea): Promise<void> {
  const rutaGit = async (nombre: string): Promise<string> =>
    path.resolve(raiz, (await git(raiz, ['rev-parse', '--git-path', nombre])).trim());
  const comun = path.resolve(raiz, (await git(raiz, ['rev-parse', '--git-common-dir'])).trim());
  for (const [clave, ruta] of [
    ['.git/config', path.join(comun, 'config')],
    ['.git/config.worktree', await rutaGit('config.worktree')],
  ] as const) {
    await huellaConfigGit(ruta, clave, entradas);
  }
  const hooks = await rutaGit('hooks');
  await recorrerCarpetaGit(hooks, '.git/hooks', entradas);
  const hooksComunes = path.join(comun, 'hooks');
  if (path.resolve(hooksComunes) !== path.resolve(hooks)) await recorrerCarpetaGit(hooksComunes, '.git/hooks-comunes', entradas);
  await recorrerCarpetaGit(await rutaGit('info'), '.git/info', entradas);
}

/**
 * Una entrada de `node_modules` (o de un `@scope`): tipo, tamaño y fecha (en una carpeta cambia al crear o borrar algo
 * dentro), la huella de su `package.json` si es un paquete, la del archivo si es un archivo (`.package-lock.json`...) o
 * el destino si es un enlace. No recorre las dependencias.
 */
async function entradaDependencia(completa: string): Promise<EntradaDisco> {
  const datos = await lstat(completa);
  if (datos.isSymbolicLink()) return { kind: 'dependency-symlink', sha256: digest(await readlink(completa)) };
  if (datos.isDirectory()) {
    const paquete = await huellaArchivo(path.join(completa, 'package.json'));
    return { size: datos.size, mtimeMs: datos.mtimeMs, kind: 'dependency-directory', ...(paquete === undefined ? {} : { sha256: paquete }) };
  }
  const contenido = datos.isFile() ? await huellaArchivo(completa) : undefined;
  return { size: datos.size, mtimeMs: datos.mtimeMs, kind: 'dependency-entry', ...(contenido === undefined ? {} : { sha256: contenido }) };
}

async function instantaneaGit(raiz: string, entradas: Instantanea): Promise<void> {
  let cima: string;
  try {
    cima = (await git(raiz, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    return;
  }
  if ((await realpath(cima)) !== (await realpath(raiz))) return;
  await instantaneaConfigGit(raiz, entradas);
  const poner = (nombre: string, contenido: string | Uint8Array): void => {
    entradas.set(`.git/${nombre}`, { kind: 'git', sha256: digest(contenido) });
  };
  let commit: string;
  try {
    commit = await git(raiz, ['rev-parse', '--verify', 'HEAD']);
  } catch {
    commit = 'unborn';
  }
  let simbolico: string;
  try {
    simbolico = await git(raiz, ['symbolic-ref', '-q', 'HEAD']);
  } catch {
    simbolico = 'detached';
  }
  poner('HEAD', simbolico + commit);
  // Sin `--ignored`: un archivo ignorado nuevo no debe mover esta huella; ya consta (con su marca `ignorado`) en el recorrido.
  poner('status', await git(raiz, ['status', '--porcelain=v1', '-z', '--untracked-files=all']));
  poner('refs', await git(raiz, ['for-each-ref', '--format=%(refname) %(objectname) %(symref)']));
  const indice = path.resolve(raiz, (await git(raiz, ['rev-parse', '--git-path', 'index'])).trim());
  try {
    poner('index', await readFile(indice));
  } catch (error) {
    if (codigoError(error) !== 'ENOENT') throw error;
    poner('index', 'absent');
  }
}

/** Calcula huellas de archivos, observa las entradas de dependencias y fija el estado de Git sin seguir enlaces. */
export async function instantanea(raiz: string): Promise<Instantanea> {
  const entradas: Instantanea = new Map();
  let ignorados: string[] = [];
  let seguidos = new Set<string>();
  let esRepositorio = false;
  try {
    esRepositorio =
      (await realpath((await git(raiz, ['rev-parse', '--show-toplevel'])).trim())) === (await realpath(raiz));
  } catch {
    esRepositorio = false;
  }
  if (esRepositorio) {
    ignorados = (
      await git(raiz, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
    )
      .split('\0')
      .filter(Boolean);
    seguidos = new Set((await git(raiz, ['ls-files', '--cached', '-z'])).split('\0').filter(Boolean));
  }
  const esIgnorado = (nombre: string): boolean =>
    !seguidos.has(nombre) && ignorados.some((item) => (item.endsWith('/') ? nombre.startsWith(item) : nombre === item));

  async function recorrer(directorio: string, prefijo = ''): Promise<void> {
    for (const nombre of (await readdir(directorio)).sort()) {
      if (nombre === '.git') continue;
      const completa = path.join(directorio, nombre);
      const relativa = prefijo ? `${prefijo}/${nombre}` : nombre;
      const info = await lstat(completa);
      if (info.isSymbolicLink()) {
        entradas.set(relativa, {
          size: info.size,
          mtimeMs: info.mtimeMs,
          kind: 'symlink',
          sha256: digest(await readlink(completa)),
        });
      } else if (info.isDirectory()) {
        if (nombre === 'node_modules') {
          for (const hijo of (await readdir(completa)).sort()) {
            const rutaHijo = path.join(completa, hijo);
            const entrada = await entradaDependencia(rutaHijo);
            entradas.set(`${relativa}/${hijo}`, entrada);
            // Los paquetes con ámbito (`@types/node`) están un nivel más abajo.
            if (hijo.startsWith('@') && entrada.kind === 'dependency-directory') {
              for (const nieto of (await readdir(rutaHijo)).sort()) {
                entradas.set(`${relativa}/${hijo}/${nieto}`, await entradaDependencia(path.join(rutaHijo, nieto)));
              }
            }
          }
        } else await recorrer(completa, relativa);
      } else {
        const valor: EntradaDisco = {
          size: info.size,
          mtimeMs: info.mtimeMs,
          kind: info.isFile() ? 'file' : 'other',
        };
        const ignorado = info.isFile() && esIgnorado(relativa);
        if (ignorado) valor.ignorado = true;
        // Los ignorados solo guardan tamaño y fecha; el resto se lee entero para huella.
        if (info.isFile() && !ignorado) {
          const hash = createHash('sha256');
          const archivo = await open(completa, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
          try {
            for await (const trozo of archivo.createReadStream({ autoClose: false })) hash.update(trozo as Buffer);
          } finally {
            await archivo.close();
          }
          valor.sha256 = hash.digest('hex');
        }
        entradas.set(relativa, valor);
      }
    }
  }
  await recorrer(raiz);
  await instantaneaGit(raiz, entradas);
  return entradas;
}

/** Rutas cuya entrada difiere entre dos instantáneas, ordenadas (incluye `.git/HEAD`, `.git/index`, `.git/refs`...). */
export function comparar(antes: Instantanea, despues: Instantanea): string[] {
  return [...new Set([...antes.keys(), ...despues.keys()])]
    .filter((nombre) => {
      const a = antes.get(nombre);
      const b = despues.get(nombre);
      return (
        !a || !b || a.size !== b.size || a.mtimeMs !== b.mtimeMs || a.kind !== b.kind || a.sha256 !== b.sha256
      );
    })
    .sort();
}

/** Una ruta con un componente que ejecuta código fuera de cualquier sandbox si se edita (`.claude`, `.husky`, `.github/workflows`...). */
function esRutaProtegida(ruta: string): boolean {
  const partes = ruta.split('/').map(normalizarComponente);
  return (
    ruta.split('/').some(esComponenteProtegido) || partes.some((parte, i) => parte === '.github' && partes[i + 1] === 'workflows')
  );
}

/** Componentes que, aunque Git los ignore, configuran o ejecutan cosas al usarse (entornos, secretos, registros, intérpretes). */
const COMPONENTES_SIEMPRE_INVALIDANTES = new Set(['.envrc', '.npmrc', '.venv', 'venv', '__pycache__', '.gitignore']);

/**
 * Rutas que invalidan siempre, aunque estén ignoradas: `.env*` (secretos y variables), `.envrc` (direnv), `.npmrc`,
 * entornos virtuales (`.venv/`, `venv/`), bytecode (`__pycache__/`, `*.pyc`) y cualquier `.gitignore` (también en
 * subcarpetas: cambiarlo cambia qué se considera ignorado).
 */
function esRutaSiempreInvalidante(ruta: string): boolean {
  const partes = ruta.split('/').map(normalizarComponente);
  return partes.some((parte) => parte.startsWith('.env') || COMPONENTES_SIEMPRE_INVALIDANTES.has(parte)) || (partes.at(-1) ?? '').endsWith('.pyc');
}

/**
 * Cachés que escriben herramientas ajenas (el hook de impeccable, Finder...) y que un encargo tolera aunque cambien.
 * Es una lista blanca corta y por nombre de componente: todo lo demás que Git ignore invalida un encargo, porque una IA
 * podría usar cualquier archivo ignorado (`dist/`, `scripts/local.sh`...) para escribir fuera de su copia sin que se note.
 */
export const CACHES_DE_HERRAMIENTAS: readonly string[] = ['.impeccable', '.ds_store'];

/** Registros y bases SQLite: los escribe la propia app si está en marcha mientras corre el encargo. */
const DATOS_VIVOS = /\.(?:log(?:\.\d{1,4})?|(?:sqlite3?|db)(?:-wal|-shm|-journal)?)$/u;
/** Los auxiliares de SQLite aparecen y desaparecen solos; borrar cualquier otro dato no es normal. */
const AUXILIAR_SQLITE = /-(?:wal|shm|journal)$/u;

/**
 * Datos ignorados por Git que cambian solos y no se ejecutan: los de una app en marcha (`data/x.sqlite3-wal`,
 * `logs/backend.log`) y las notas `.md` de `.superpowers/`, donde la sesión que encarga anota su avance. Un encargo los
 * tolera con aviso: anularlo tiraba trabajo bueno, y la frontera de la IA es su sandbox (Codex) o la validación de cada
 * ruta (Antigravity), no esta comprobación. Borrarlos sí anula, salvo los auxiliares de SQLite.
 */
function esDatoVivo(ruta: string, borrado: boolean): boolean {
  const partes = ruta.split('/').map(normalizarComponente);
  const nombre = partes.at(-1) ?? '';
  if (borrado) return DATOS_VIVOS.test(nombre) && AUXILIAR_SQLITE.test(nombre);
  return DATOS_VIVOS.test(nombre) || (partes[0] === '.superpowers' && partes.length > 1 && nombre.endsWith('.md'));
}

/** Cachés que Vite, Babel y compañía rehacen dentro de `node_modules` en cuanto alguien arranca la app o sus pruebas. */
const CACHES_EN_DEPENDENCIAS = new Set(['.vite', '.vite-temp', '.cache']);

/**
 * Bytecode que Python rehace en `__pycache__/` y las cachés de `node_modules`: cambian con solo ejecutar las pruebas de
 * la app. Una revisión los avisa en vez de fallar: anularla no deshace nada y tiraba el trabajo ya pagado. Son código que
 * se ejecuta, así que el aviso va aparte y en un encargo, donde la IA sí escribe, siguen invalidando.
 */
export function esCacheRegenerable(ruta: string): boolean {
  const partes = ruta.split('/').map(normalizarComponente);
  const padre = partes.at(-2);
  const nombre = partes.at(-1) ?? '';
  return (padre === '__pycache__' && nombre.endsWith('.pyc')) || (padre === 'node_modules' && CACHES_EN_DEPENDENCIAS.has(nombre));
}

/** Una caché regenerable de verdad: bytecode que Git ignora o una carpeta de caché, nunca un enlace ni un archivo seguido. */
function esCacheTolerable(ruta: string, marcas: readonly EntradaDisco[]): boolean {
  if (!esCacheRegenerable(ruta) || esRutaProtegida(ruta)) return false;
  if (ruta.split('/').map(normalizarComponente).some((parte) => parte === '.venv' || parte === 'venv')) return false;
  return marcas.every((entrada) => entrada.ignorado === true || entrada.kind === 'dependency-directory');
}

export interface OpcionesClasificar {
  /**
   * Solo se toleran archivos ignorados dentro de `CACHES_DE_HERRAMIENTAS` y los datos vivos (`esDatoVivo`); el resto de lo ignorado invalida. Es lo que
   * usan los encargos, donde la IA escribe en una copia y cualquier otra cosa es sospechosa.
   */
  soloCachesConocidas?: boolean;
}

export interface CambiosClasificados {
  /** Cambios que invalidan: archivos seguidos o sin ignorar, `.git/*`, enlaces, `node_modules`... */
  invalidantes: string[];
  /** Cambios en archivos que Git ya ignoraba; probablemente de otra herramienta (un hook, un editor...). */
  ignorados: string[];
  /**
   * Los de `invalidantes` que Git ignora (toda entrada suya lleva la marca `ignorado`): siguen invalidando, pero no son
   * código versionado ni metadatos de Git. Sirve para explicar mejor la invalidez (`.superpowers/`, `data/`, `.venv/`...).
   */
  invalidantesIgnorados: string[];
}

/**
 * Separa lo que cambió entre dos instantáneas en lo que invalida y lo que solo se avisa. Un archivo es «ignorado» si
 * toda entrada suya (la de antes, la de después o ambas) lleva la marca `ignorado` y su ruta no pasa por un componente
 * protegido ni es de las siempre invalidantes (`esRutaSiempreInvalidante`). Tocar `.gitignore` o `.git/info/exclude` no
 * se tolera: esos cambios salen como invalidantes.
 */
export function clasificarCambios(antes: Instantanea, despues: Instantanea, opciones: OpcionesClasificar = {}): CambiosClasificados {
  const resultado: CambiosClasificados = { invalidantes: [], ignorados: [], invalidantesIgnorados: [] };
  for (const ruta of comparar(antes, despues)) {
    const marcas = [antes.get(ruta), despues.get(ruta)].filter((entrada): entrada is EntradaDisco => entrada !== undefined);
    const tolerable =
      (opciones.soloCachesConocidas !== true && esCacheTolerable(ruta, marcas)) ||
      (marcas.every((entrada) => entrada.ignorado === true) &&
        !esRutaProtegida(ruta) &&
        !esRutaSiempreInvalidante(ruta) &&
        (opciones.soloCachesConocidas !== true ||
          ruta.split('/').some((parte) => CACHES_DE_HERRAMIENTAS.includes(normalizarComponente(parte))) ||
          esDatoVivo(ruta, !despues.has(ruta))));
    (tolerable ? resultado.ignorados : resultado.invalidantes).push(ruta);
    if (!tolerable && marcas.length > 0 && marcas.every((entrada) => entrada.ignorado === true)) resultado.invalidantesIgnorados.push(ruta);
  }
  return resultado;
}
