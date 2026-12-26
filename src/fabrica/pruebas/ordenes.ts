import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** Órdenes que se ejecutan seguidas en `carpeta` (relativa al repo, con `/`) para pasar unas pruebas. */
export interface Tanda {
  carpeta: string;
  ordenes: string[];
  /** Las pruebas por las que se ejecuta, aunque la orden pase también otras. */
  pruebas: string[];
  /** No se supo acotar: es la orden entera del proyecto, y no consta que pase esas pruebas. */
  entera?: boolean;
}

const RE_PRUEBA_JS = /(?:^|\/)__tests__\/(?:(?!(?:helpers?|utils?|support|fixtures|__\w+__)\/)[^/]+\/)*[^/]+\.[cm]?[jt]sx?$|\.(?:test|spec)\.[cm]?[jt]sx?$/iu;
const RE_PRUEBA_PY = /(?:^|\/)(?:test_[^/]+|[^/]+_test|tests)\.py$/iu;
/** Datos y ayudas de las pruebas: ni se ejecutan solos ni son el código que se comprueba. */
const RE_APOYO = /(?:^|\/)(?:node_modules|\.venv|venv|test|tests|__tests__|test-support|fixtures|__mocks__|e2e)\/|(?:^|\/)conftest\.py$/iu;

const SOLO_TIPOS = /\.d\.[cm]?ts$/iu;

export const esPrueba = (ruta: string): boolean => (RE_PRUEBA_JS.test(ruta) && !SOLO_TIPOS.test(ruta)) || RE_PRUEBA_PY.test(ruta);
export const esCodigo = (ruta: string): boolean => /\.(?:[cm]?[jt]sx?|py)$/iu.test(ruta) && !SOLO_TIPOS.test(ruta) && !esPrueba(ruta) && !RE_APOYO.test(ruta);

/** Los nombres salen del repo y van a una consola: solo se usan los que no pueden ser otra cosa que un nombre. */
const RUTA_SEGURA = /^(?!-)[\p{L}\p{N}._/@+-]+$/u;

const leer = (ruta: string): Promise<string | null> => readFile(ruta, 'utf8').catch(() => null);

async function scriptsDe(dir: string): Promise<Record<string, unknown> | null> {
  const texto = await leer(path.join(dir, 'package.json'));
  if (texto === null) return null;
  try {
    return (JSON.parse(texto.replace(/^\uFEFF/u, '')) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return null;
  }
}

/** Las carpetas de `archivo`, de la más cercana a la raíz del repo. */
function* haciaArriba(archivo: string): Generator<string> {
  let carpeta = path.posix.dirname(archivo);
  while (carpeta !== '.') {
    yield carpeta;
    carpeta = path.posix.dirname(carpeta);
  }
  yield '';
}

/** Instalar escribiría en las dependencias de la persona, que la copia solo enlaza. */
const INSTALA = new RegExp(
  [
    '\\b(?:npm|pnpm|yarn|bun)\\s+(?:-\\S+\\s+(?:[^\\s-]\\S*\\s+)?)*(?:ci|i|install|add|update|upgrade)\\b',
    '\\b(?:yarn|pnpm)(?:\\s+-\\S+)*\\s*(?:$|[&;|])',
    '\\bpip3?\\s+install\\b|\\b(?:poetry|pdm|pipenv)\\s+(?:install|sync)\\b|\\buv\\s+(?:sync|pip)\\b',
  ].join('|'),
  'u',
);
function instala(scripts: Record<string, unknown>): boolean {
  // Los scripts que llama, los que llaman esos y los que npm ejecuta antes y después de cada uno.
  const vistos = new Set<string>();
  const pendientes = ['test'];
  for (let nombre = pendientes.pop(); nombre !== undefined; nombre = pendientes.pop()) {
    if (vistos.has(nombre)) continue;
    vistos.add(nombre);
    for (const cual of [`pre${nombre}`, nombre, `post${nombre}`]) {
      const texto = scripts[cual];
      if (typeof texto !== 'string') continue;
      if (INSTALA.test(texto)) return true;
      // Con opciones delante (`npm --silent run x`) no se sabe cuál es el nombre: vale cualquier palabra que lo sea.
      for (const m of texto.matchAll(/\b(?:npm|pnpm|yarn|bun)\s([^&;|]*)/gu)) pendientes.push(...((m[1] as string).match(/[\w:.-]+/gu) ?? []).filter((p) => Object.hasOwn(scripts, p)));
    }
  }
  return false;
}

type Ejecutor = 'node' | 'vitest' | 'jest' | 'mocha';
/** Opciones que llevan su valor detrás, separado. */
const CON_VALOR = new Set(['--import', '--require', '--loader', '--experimental-loader', '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-concurrency', '--test-timeout', '--test-shard', '--env-file', '--env-file-if-exists', '--conditions', '--config', '--project', '--timeout', '--testTimeout', '--testNamePattern', '--testEnvironment', '--env', '--environment', '--maxWorkers', '--reporter', '--reporters', '--pool', '--root', '--rootDir', '--file', '--ui', '--slow', '--retries', '--grep', '--fgrep', '--setupFiles', '--setupFilesAfterEnv', '--spec', '--extension']);
const CORTAS_CON_VALOR: Readonly<Record<Ejecutor, readonly string[]>> = { node: ['-r', '-C'], vitest: ['-t', '-c', '-r'], jest: ['-t', '-c', '-w'], mocha: ['-t', '-r', '-R', '-g', '-f', '-s', '-u'] };
/** Opciones sin valor: lo que va detrás ya es otra cosa. */
const SIN_VALOR = /^--(?:test|test-only|test-force-exit|no-\S+|experimental-\S+|enable-\S+|trace-\S+|expose-gc|silent|verbose|runInBand|coverage|ci|bail|exit|recursive|colou?rs?|passWithNoTests|run|globals|forbid-only|update|updateSnapshot)$/u;
const CORTAS_SIN_VALOR: Readonly<Record<Ejecutor, readonly string[]>> = { node: [], vitest: ['-u'], jest: ['-u', '-i', '-b'], mocha: ['-c', '-b'] };
const extension = (ruta: string): string => /\.[cm]?[jt]sx?$/iu.exec(ruta)?.[0].toLowerCase() ?? '';

/** Cambia en un trozo de script los archivos de pruebas por los pedidos, o `null` si no sabe hacerlo. */
function acotar(trozo: string, archivos: readonly string[]): string | null {
  const partes: string[] = trozo.match(/"[^"]*"|'[^']*'|\S+/gu) ?? [];
  const herramienta = (/^(?:npx\s+)?(vitest|jest|mocha)\b/u.exec(trozo)?.[1] ?? (partes[0] === 'node' && partes.includes('--test') ? 'node' : null)) as Ejecutor | null;
  if (herramienta === null) return null;
  const quedan: string[] = [];
  const patrones: string[] = [];
  for (const [i, parte] of partes.entries()) {
    const previa = partes[i - 1] ?? '';
    const nombre = parte === 'npx' || parte === herramienta || (herramienta === 'vitest' && parte === 'run');
    if (nombre || parte.startsWith('-') || CON_VALOR.has(previa) || CORTAS_CON_VALOR[herramienta].includes(previa)) {
      // Con pocas pruebas, un mínimo de cobertura fallaría siempre.
      if (!/^--coverage/u.test(parte)) quedan.push(parte);
      continue;
    }
    // Tras una opción que no conocemos no se sabe si es su valor o un archivo de pruebas.
    if (previa.startsWith('-') && !previa.includes('=') && !SIN_VALOR.test(previa) && !CORTAS_SIN_VALOR[herramienta].includes(previa)) return null;
    patrones.push(parte.replace(/^["']|["']$/gu, '').replace(/^\.\//u, ''));
  }
  // Un patrón de otra carpeta o de otra extensión ejecuta las pruebas ya compiladas: con el archivo fuente no funcionaría.
  const cubre = (patron: string, archivo: string): boolean => {
    const fijo = patron.split(/[*?[{]/u)[0] as string;
    return archivo.startsWith(fijo) && (extension(patron) === '' || patron.includes('{') || extension(patron) === extension(archivo));
  };
  if (herramienta !== 'jest' && patrones.length > 0 && !archivos.every((a) => patrones.some((p) => cubre(p, a)))) return null;
  if (herramienta === 'vitest' && !quedan.includes('run')) quedan.splice(quedan.indexOf('vitest') + 1, 0, 'run');
  return [...quedan, ...archivos].join(' ');
}

async function tandaJs(raiz: string, archivo: string): Promise<{ carpeta: string; scripts: Record<string, unknown> } | null> {
  for (const carpeta of haciaArriba(archivo)) {
    const scripts = await scriptsDe(path.join(raiz, carpeta));
    if (typeof scripts?.['test'] === 'string') return instala(scripts) ? null : { carpeta, scripts };
  }
  return null;
}

function ordenesJs(scripts: Record<string, unknown>, archivos: readonly string[]): { ordenes: string[]; entera?: boolean } {
  const trozos = (scripts['test'] as string).split('&&').map((t) => t.trim());
  const entera = { ordenes: ['npm test'], entera: true };
  if (!archivos.every((a) => RUTA_SEGURA.test(a))) return entera;
  const cual = trozos.findIndex((t) => acotar(t, archivos) !== null);
  if (cual === -1 || trozos.some((t) => /[;|<>`$&\r\n]/u.test(t))) return entera;
  const antes = trozos.slice(0, cual);
  // Otras pruebas delante no son preparación: si fallaran, parecería que no compila.
  if (antes.some((t) => EJECUTOR.test(t))) return entera;
  // Tras entrar en otra carpeta, las rutas de las pruebas ya no parten de esta.
  if (antes.some((t) => /^(?:cd|pushd)\b/u.test(t) && !/^cd\s+\.\/?$/u.test(t))) return entera;
  const pruebas = acotar(trozos[cual] as string, archivos) as string;
  const pretest = typeof scripts['pretest'] === 'string' ? ['npm run pretest'] : [];
  // Lo que va detrás (el estilo, la cobertura) no son pruebas. Lo de delante prepara: aparte, salvo que cambie la consola.
  const juntas = antes.some((t) => /^(?:cd|set|export)\b|^\w+=/u.test(t));
  return { ordenes: [...pretest, ...(juntas ? [[...antes, pruebas].join(' && ')] : [...antes, pruebas])] };
}

const EJECUTOR = /\b(?:vitest|jest|mocha|pytest)\b|\bnode\b.*\s--test\b/u;

const RE_PYTEST = /\[tool\.pytest|\[tool:pytest\]|\[pytest\]/u;

/** Django sin pytest usa su propio ejecutor; lo demás, pytest, desde la carpeta que lo configura. */
async function proyectoPy(raiz: string, archivo: string): Promise<{ carpeta: string; django: boolean }> {
  let django: string | null = null;
  for (const carpeta of haciaArriba(archivo)) {
    const dir = path.join(raiz, carpeta);
    for (const nombre of ['pytest.ini', 'pyproject.toml', 'setup.cfg', 'tox.ini']) if (RE_PYTEST.test((await leer(path.join(dir, nombre))) ?? '')) return { carpeta, django: false };
    if (django === null && (await leer(path.join(dir, 'manage.py'))) !== null) django = carpeta;
  }
  return django === null ? { carpeta: '', django: false } : { carpeta: django, django: true };
}

export const PYTHON = process.platform === 'win32' ? 'python' : 'python3';

/** Cómo pasar solo esas pruebas, cada una en su proyecto. Si no se sabe acotar, la orden entera; las que no se sabe cómo pasar no salen. */
export async function ordenesPara(raiz: string, pruebas: readonly string[]): Promise<Tanda[]> {
  const js = new Map<string, { scripts: Record<string, unknown>; archivos: string[] }>();
  const py = new Map<string, { carpeta: string; django: boolean; archivos: string[] }>();
  for (const archivo of pruebas) {
    if (RE_PRUEBA_PY.test(archivo)) {
      const p = await proyectoPy(raiz, archivo);
      const clave = `${p.carpeta}\0${p.django}`;
      py.set(clave, { ...p, archivos: [...(py.get(clave)?.archivos ?? []), archivo] });
    } else {
      const t = await tandaJs(raiz, archivo);
      if (t !== null) js.set(t.carpeta, { scripts: t.scripts, archivos: [...(js.get(t.carpeta)?.archivos ?? []), archivo] });
    }
  }
  const desde = (carpeta: string, archivo: string): string => (carpeta === '' ? archivo : archivo.slice(carpeta.length + 1));
  const tandas: Tanda[] = [];
  for (const [carpeta, { scripts, archivos }] of js) {
    tandas.push({ carpeta, ...ordenesJs(scripts, archivos.map((a) => desde(carpeta, a))), pruebas: archivos });
  }
  for (const { carpeta, django, archivos } of py.values()) {
    const relativas = archivos.map((a) => desde(carpeta, a)).filter((a) => RUTA_SEGURA.test(a));
    if (relativas.length === 0) continue;
    const orden = django
      ? `${PYTHON} manage.py test ${relativas.map((a) => a.replace(/\.py$/u, '').replaceAll('/', '.')).join(' ')}`
      : `${PYTHON} -m pytest -q ${relativas.join(' ')}`;
    tandas.push({ carpeta, ordenes: [orden], pruebas: archivos });
  }
  return tandas;
}
