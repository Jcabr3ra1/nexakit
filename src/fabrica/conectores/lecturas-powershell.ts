// Lecturas que la fábrica aprueba a Codex en Windows.
// En macOS y Linux Codex da por seguras `cat`, `rg` o `git status` y no pregunta; en Windows pide aprobación hasta para
// `Get-Content CLAUDE.md`, y con todo denegado revisaba solo el diff. Aquí se decide qué guion de PowerShell es, sin duda,
// una lectura: cada orden, cada opción y cada ruta tiene que estar en una lista; lo que no se entiende se deniega. No
// sustituye al sandbox (la orden aprobada corre igual en solo lectura y sin red): evita depender solo de él.
import { realpathSync } from 'node:fs';
import path from 'node:path';

export interface ContextoLectura {
  /** Raíz del repo revisado. */
  raiz: string;
  /** Carpeta en la que correrá la orden; null, la raíz. */
  cwd: string | null;
  /** Carpetas de skills de la persona, que Codex abre al empezar. */
  carpetasSkills: readonly string[];
}

/** Carpetas de skills que Codex carga: las comunes, las suyas y las de sus plugins. */
export function carpetasDeSkills(casa: string, entorno: NodeJS.ProcessEnv = process.env): string[] {
  const codex = entorno['CODEX_HOME'] || path.join(casa, '.codex');
  return [path.join(casa, '.agents', 'skills'), path.join(codex, 'skills'), path.join(codex, 'plugins', 'cache')];
}

/** El guion de `<PowerShell del sistema> [-NoProfile] -Command <guion>`; null si la orden tiene otra forma. */
export function guionPowerShell(argv: readonly string[], plataforma: NodeJS.Platform = process.platform, entorno: NodeJS.ProcessEnv = process.env): string | null {
  if (plataforma !== 'win32') return null;
  const [programa, ...resto] = argv;
  if (resto[0]?.toLowerCase() === '-noprofile') resto.shift();
  const [opcion, guion] = resto;
  if (programa === undefined || guion === undefined || resto.length !== 2 || opcion?.toLowerCase() !== '-command') return null;
  const conocidos = [
    [entorno['SystemRoot'], 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'],
    [entorno['ProgramFiles'], 'PowerShell', '7', 'pwsh.exe'],
  ].flatMap(([base, ...partes]) => (base && path.win32.isAbsolute(base) ? [path.win32.join(base, ...(partes as string[])).toLowerCase()] : []));
  return conocidos.includes(programa.toLowerCase()) ? guion : null;
}

/** Codex usa PowerShell, y Windows suele bloquear ahí `npm` (un script .ps1); `npm.cmd` es lo mismo y funciona. */
export function ordenParaCodex(orden: string, plataforma: NodeJS.Platform = process.platform): string {
  return plataforma === 'win32' ? orden.replace(/^(npm|npx|pnpm|yarn)(?=\s|$)/u, '$1.cmd') : orden;
}

// ---------------------------------------------------------------------------------------------
// Partir el guion

interface Palabra {
  texto: string;
  citada: boolean;
  /** La separa una coma de la anterior: en PowerShell, las dos forman una lista. */
  trasComa: boolean;
}

/** Control, acento grave (escape) y comillas y guiones tipográficos, que PowerShell trata como los normales. */
const PROHIBIDO = /[\u0000-\u0008\u000a-\u001f\u007f`\u2010-\u2015\u2018-\u201f]/u;
const SUELTO = /[\p{L}\p{N}_.\-/\\:*?=+%^~!]/u;

/** Órdenes separadas por `;`, cada una con sus pasos separados por `|`; null si trae algo más que palabras y textos. */
function partirGuion(guion: string): Palabra[][][] | null {
  // `--%`, también entre comillas, hace que PowerShell deje de interpretar el resto y expanda `%VAR%`.
  if (PROHIBIDO.test(guion) || guion.includes('--%')) return null;
  const ordenes: Palabra[][][] = [[[]]];
  let coma = false;
  let i = 0;
  const paso = (): Palabra[] => ordenes.at(-1)!.at(-1)!;
  while (i < guion.length) {
    const c = guion[i] as string;
    if (c === ' ' || c === '\t') {
      i++;
    } else if (c === ';' || c === '|') {
      if (coma || paso().length === 0) return null;
      if (c === ';') ordenes.push([[]]);
      else ordenes.at(-1)!.push([]);
      i++;
    } else if (c === ',') {
      if (coma || paso().length < 2) return null;
      coma = true;
      i++;
    } else {
      let texto = '';
      const citada = c === "'" || c === '"';
      if (citada) {
        for (i++; ; i++) {
          const d = guion[i];
          if (d === undefined || (c === '"' && d === '$')) return null;
          if (d !== c) texto += d;
          else if (guion[i + 1] === c) texto += guion[++i];
          else break;
        }
        i++;
      } else {
        while (i < guion.length && SUELTO.test(guion[i] as string)) texto += guion[i++];
      }
      // Un texto pegado a otra palabra (`'a'b`, `a'b'`) lo parte PowerShell de formas que no se ven a simple vista.
      if (i < guion.length && !' \t;|,'.includes(guion[i] as string)) return null;
      paso().push({ texto, citada, trasComa: coma });
      coma = false;
    }
  }
  if (coma) return null;
  // Un `;` final no añade ninguna orden.
  if (ordenes.length > 1 && ordenes.at(-1)!.length === 1 && paso().length === 0) ordenes.pop();
  return ordenes.every((pasos) => pasos.every((p) => p.length > 0)) ? ordenes : null;
}

// ---------------------------------------------------------------------------------------------
// Rutas

/** Archivos que una revisión no necesita leer y pueden llevar claves. */
const SECRETO = /^(?:\.env(?!\.(?:example|sample|template)$).*|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|pfx|p12)(?:~|\.(?:bak|old|orig|copy))?)$/iu;

function contiene(carpeta: string, ruta: string): boolean {
  const relativa = path.relative(carpeta, ruta);
  return relativa === '' || (relativa !== '..' && !relativa.startsWith(`..${path.sep}`) && !path.isAbsolute(relativa));
}

/** Ruta real, con los nombres cortos de Windows (`GIT~1`) ya convertidos; si aún no existe, la de su carpeta existente más cercana con lo que falta detrás. */
function real(ruta: string): string {
  try {
    return realpathSync.native(ruta);
  } catch {
    const padre = path.dirname(ruta);
    return padre === ruta ? ruta : path.join(real(padre), path.basename(ruta));
  }
}

/** La carpeta de git, a cualquier profundidad: su configuración puede llevar credenciales. */
const enGit = (relativa: string): boolean => relativa.split(/[\\/]/u).some((parte) => parte.toLowerCase() === '.git');

function rutaPermitida(ruta: string, { raiz, cwd, carpetasSkills }: ContextoLectura): boolean {
  // Carpeta personal, red, otros proveedores de PowerShell (`env:`), flujos (`a:b`) y unidades sin raíz (`C:x`).
  if (ruta === '' || ruta.startsWith('~') || /^[\\/]{2}/u.test(ruta) || /:/u.test(ruta.replace(/^[A-Za-z]:(?=[\\/])/u, ''))) return false;
  const partes = ruta.split(/[\\/]/u);
  // Windows ignora los puntos y espacios finales: la ruta que se comprueba no sería la que se abre.
  if (partes.some((parte) => parte !== '.' && parte !== '..' && /[. ]$/u.test(parte))) return false;
  const absoluta = path.resolve(raiz, cwd ?? '.', ruta);
  const destino = real(absoluta);
  if (SECRETO.test(path.basename(absoluta)) || SECRETO.test(path.basename(destino))) return false;
  // Una skill entera puede ser un enlace (así las instalan algunas herramientas); dentro de ella, un enlace no lleva fuera.
  const bases = carpetasSkills.map((c) => path.resolve(c)).filter((c) => contiene(c, absoluta))
    .map((c) => real(path.join(c, path.relative(c, absoluta).split(path.sep)[0] as string)));
  return [real(raiz), ...bases].some((base) => {
    const relativa = path.relative(base, destino);
    // Un nombre corto que sigue ahí no se pudo convertir: no se sabe qué archivo es.
    return contiene(base, destino) && !enGit(relativa) && !/~\d/u.test(relativa);
  });
}

// ---------------------------------------------------------------------------------------------
// Órdenes de PowerShell

/** Qué se comprueba de un valor: `ruta` admite comodines solo como texto literal (`-LiteralPath`). */
type Valor = 'ruta' | 'literal' | 'numero' | 'filtro' | 'texto';
interface Cmdlet {
  opciones?: Readonly<Record<string, Valor | null>>;
  posiciones?: readonly Valor[];
  /** Sin esto PowerShell pediría el dato o leería otra cosa. */
  exige?: readonly string[];
}

const LEER: Cmdlet = {
  opciones: { path: 'ruta', literalpath: 'literal', totalcount: 'numero', first: 'numero', head: 'numero', tail: 'numero', last: 'numero', readcount: 'numero', encoding: 'texto', raw: null },
  posiciones: ['ruta'],
  exige: ['ruta', 'literal'],
};
const LISTAR: Cmdlet = {
  opciones: { path: 'ruta', literalpath: 'literal', filter: 'filtro', include: 'filtro', exclude: 'filtro', depth: 'numero', recurse: null, file: null, directory: null, name: null, force: null },
  posiciones: ['ruta', 'filtro'],
};
const BUSCAR: Readonly<Record<string, Valor | null>> = { pattern: 'texto', context: 'numero', casesensitive: null, simplematch: null, allmatches: null, list: null, quiet: null };
const PRIMERAS: Readonly<Record<string, Cmdlet>> = {
  'get-content': LEER, gc: LEER, cat: LEER, type: LEER,
  'get-childitem': LISTAR, gci: LISTAR, ls: LISTAR, dir: LISTAR,
  'select-string': { opciones: { ...BUSCAR, path: 'ruta', literalpath: 'literal' }, posiciones: ['texto', 'ruta'], exige: ['ruta', 'literal'] },
  'get-item': { opciones: { path: 'ruta', literalpath: 'literal' }, posiciones: ['ruta'], exige: ['ruta', 'literal'] },
  'test-path': { opciones: { path: 'ruta', literalpath: 'literal' }, posiciones: ['ruta'], exige: ['ruta', 'literal'] },
  'get-location': {}, pwd: {},
  'write-output': { posiciones: ['texto'] }, echo: { posiciones: ['texto'] },
};
/** Pasos que solo recortan o filtran el texto que reciben. */
const SIGUIENTES: Readonly<Record<string, Cmdlet>> = {
  'select-object': { opciones: { first: 'numero', last: 'numero', skip: 'numero', index: 'numero', property: 'texto', expandproperty: 'texto', unique: null }, posiciones: ['texto'] },
  'select-string': { opciones: BUSCAR, posiciones: ['texto'] },
  'measure-object': { opciones: { line: null, word: null, character: null } },
  'out-string': { opciones: { width: 'numero' } },
};

function valorPermitido(tipo: Valor, texto: string, contexto: ContextoLectura): boolean {
  if (tipo === 'numero') return /^\d{1,9}$/u.test(texto);
  if (tipo === 'filtro') return !/[\\/:]|\.\./u.test(texto);
  // Un comodín podría pasar por un enlace que aquí no se ve.
  if (tipo === 'ruta') return !/[*?[\]]/u.test(texto) && rutaPermitida(texto, contexto);
  return tipo === 'texto' || (!/[*?]/u.test(texto) && rutaPermitida(texto, contexto));
}

function cmdletPermitido(cmdlet: Cmdlet, palabras: readonly Palabra[], contexto: ContextoLectura): boolean {
  const vistos = new Set<string>();
  let posicion = 0;
  let tipo: Valor | undefined;
  for (let i = 0; i < palabras.length; i++) {
    let palabra = palabras[i] as Palabra;
    if (palabra.trasComa) {
      // Otro elemento de la lista anterior: se comprueba igual que el primero.
      if (tipo === undefined) return false;
    } else if (!palabra.citada && palabra.texto.startsWith('-')) {
      const nombre = palabra.texto.slice(1).toLowerCase();
      const opciones: Readonly<Record<string, Valor | null>> = { ...cmdlet.opciones, erroraction: 'texto' };
      if (!Object.hasOwn(opciones, nombre)) return false;
      const pide = opciones[nombre];
      tipo = undefined;
      if (pide === null || pide === undefined) continue;
      const siguiente = palabras[++i];
      if (siguiente === undefined || siguiente.trasComa || (!siguiente.citada && siguiente.texto.startsWith('-'))) return false;
      palabra = siguiente;
      tipo = pide;
    } else {
      tipo = cmdlet.posiciones?.[posicion++];
      if (tipo === undefined) return false;
    }
    if (!valorPermitido(tipo, palabra.texto, contexto)) return false;
    vistos.add(tipo);
  }
  return cmdlet.exige === undefined || cmdlet.exige.some((pedido) => vistos.has(pedido));
}

// ---------------------------------------------------------------------------------------------
// Programas: rg y git

/** Los argumentos tal como le llegarán al programa; null si PowerShell podría cambiarlos por el camino. */
function argumentos(palabras: readonly Palabra[]): string[] | null {
  for (const { texto, citada, trasComa } of palabras) {
    // Windows PowerShell no protege las comillas dobles ni la barra final: colarían opciones que aquí no se ven.
    if (trasComa || texto === '' || texto.includes('"') || texto.endsWith('\\')) return null;
    // La carpeta personal, y una opción corta con punto o dos puntos, que se parte en dos.
    if (!citada && (texto.startsWith('~') || /^-[^-].*[.:]/u.test(texto))) return null;
  }
  return palabras.map((p) => p.texto);
}

const RG_SUELTAS = /^(?:-[nNisSFwxlcovUHIP]+|-[nNisSFwxlcovUHIP]*[ABCm]\d+|-[tT][a-z]+|--(?:files|line-number|no-line-number|ignore-case|smart-case|case-sensitive|fixed-strings|word-regexp|line-regexp|files-with-matches|files-without-match|count|count-matches|only-matching|invert-match|multiline|multiline-dotall|heading|no-heading|with-filename|no-filename|column|trim|stats|no-messages|(?:glob|iglob|type|type-not|max-count|context|after-context|before-context|max-depth|max-columns|sort|color)=.+))$/u;
const RG_CON_VALOR = /^(?:-[gtTABCmdM]|--(?:glob|iglob|type|type-not|max-count|context|after-context|before-context|max-depth|max-columns|sort|color))$/u;

/**
 * Un filtro que incluye (`-g '*'`, `-t sh`) hace que `rg` abra también los archivos ocultos e ignorados que coincidan. Por
 * eso solo valen los que acaban en una extensión de código o de texto, y los tipos hechos solo de ellas.
 */
const EXTENSION = '(?:[cm]?[jt]sx?|pyi?|rs|go|java|kts?|swift|c|cc|cpp|h|hpp|cs|php|rb|vue|svelte|astro|html?|s?css|less|sql|sh|ps1|jsonc?|ya?ml|toml|mdx?|txt|xml|svg|csv|lock)';
const FILTRO = new RegExp(`^(?!\\.)[\\p{L}\\p{N}_*?.-]*\\.(?:${EXTENSION}|\\{${EXTENSION}(?:,${EXTENSION})*\\})$`, 'iu');
const TIPOS = new Set(['js', 'ts', 'py', 'rust', 'go', 'java', 'kotlin', 'swift', 'c', 'cpp', 'cs', 'php', 'ruby', 'vue', 'svelte', 'html', 'css', 'sql', 'json', 'yaml', 'toml', 'md', 'markdown', 'txt', 'xml']);

const filtroSeguro = (filtro: string): boolean => FILTRO.test(filtro.split('/').at(-1) as string);

function rgPermitido(args: readonly string[], contexto: ContextoLectura): boolean {
  const posicionales: string[] = [];
  const filtros: Array<[string, string]> = [];
  let conPatron = false;
  let soloNombres = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--') {
      posicionales.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-')) {
      posicionales.push(arg);
      continue;
    }
    let opcion = arg;
    let valor: string | undefined;
    if (arg === '-e' || arg === '--regexp' || RG_CON_VALOR.test(arg)) {
      valor = args[++i];
      if (valor === undefined) return false;
    } else if (arg.startsWith('--regexp=') || RG_SUELTAS.test(arg)) {
      const partes = /^(--[a-z-]+)=(.*)$|^(-[tT])(.+)$/u.exec(arg);
      opcion = partes?.[1] ?? partes?.[3] ?? arg;
      valor = partes?.[2] ?? partes?.[4];
    } else return false;
    if (opcion === '-e' || opcion === '--regexp') conPatron = true;
    else if (opcion === '--files') soloNombres = true;
    else if (opcion === '-t' || opcion === '--type') filtros.push(['type', valor ?? '']);
    else if (opcion === '-g' || opcion === '--glob' || opcion === '--iglob') filtros.push(['glob', valor ?? '']);
  }
  // Con `--files` solo salen nombres.
  if (!soloNombres && filtros.some(([opcion, valor]) => (opcion === 'type' ? !TIPOS.has(valor) : !valor.startsWith('!') && !filtroSeguro(valor)))) return false;
  if (!conPatron && !soloNombres && posicionales.shift() === undefined) return false;
  return posicionales.every((ruta) => rutaPermitida(ruta, contexto));
}

const GIT_ORDENES = new Set(['status', 'diff', 'show', 'log', 'blame', 'rev-parse', 'ls-files', 'merge-base', 'grep']);
/** Ninguna escribe (`--output`), ejecuta (`--ext-diff`, `grep -O`) ni sale del repo (`--no-index`, `-C`). */
const GIT_OPCIONES = /^(?:--|-\d+|-[npswbzMilEFcoLSG]|-(?:sb|bs|nE|nF|nw|in|ni)|-[UM]\d+|--(?:short|branch|porcelain|stat|numstat|shortstat|name-only|name-status|summary|patch|no-patch|cached|staged|check|oneline|graph|decorate|no-decorate|all|follow|reverse|no-merges|merges|first-parent|no-color|no-ext-diff|no-textconv|no-renames|find-renames|find-copies|ignore-all-space|ignore-space-change|ignore-blank-lines|function-context|show-toplevel|show-prefix|show-current|abbrev-ref|verify|is-ancestor|others|modified|deleted|exclude-standard|line-number|untracked-files|merge-base)|--(?:porcelain|stat|unified|format|pretty|date|max-count|since|until|after|before|author|grep|diff-filter|find-renames|untracked-files|abbrev|word-diff|color)=.+)$/u;
const GIT_RAMAS = /^(?:--show-current|--list|-a|-r|-v|-vv)$/u;

/** Una revisión, una ruta o `revisión:ruta`. Lo que se lee del historial lo limita git; de lo demás, solo el repo. */
function argumentoDeGit(arg: string, contexto: ContextoLectura): boolean {
  let ruta = arg;
  const conUnidad = /^[A-Za-z]:/u.test(arg);
  if (!conUnidad && arg.includes(':')) {
    // Cualquier otra forma con dos puntos (`:/../x`, `:(top)x`, `x::y`) es una sintaxis especial, y alguna sale del repo.
    const partes = /^[\w./~^-]{2,}:([^:(]+)$/u.exec(arg);
    if (partes === null || (partes[1] as string).split(/[\\/]/u).includes('..')) return false;
    ruta = partes[1] as string;
  }
  const segmentos = ruta.split(/[\\/]/u);
  if (enGit(ruta) || SECRETO.test(segmentos.at(-1) as string)) return false;
  if (/[*?[\]]/u.test(ruta) && !filtroSeguro(ruta)) return false;
  // Con una ruta de fuera, `git diff` pasa a comparar archivos sueltos, también los que git no sigue.
  return !(conUnidad || /^[\\/]/u.test(arg) || segmentos.includes('..')) || rutaPermitida(arg, { ...contexto, carpetasSkills: [] });
}

function gitPermitido(args: readonly string[], contexto: ContextoLectura): boolean {
  // Desde una subcarpeta, git podría tomarla por un repo con su propia configuración, que ejecuta programas.
  if (real(path.resolve(contexto.raiz, contexto.cwd ?? '.')) !== real(contexto.raiz)) return false;
  const [orden, ...resto] = args[0] === '--no-pager' ? args.slice(1) : args;
  if (orden === 'branch') return resto.every((arg) => GIT_RAMAS.test(arg));
  if (orden === undefined || !GIT_ORDENES.has(orden)) return false;
  let faltaPatron = orden === 'grep';
  for (let i = 0; i < resto.length; i++) {
    const arg = resto[i] as string;
    if (orden === 'grep' && arg === '-e') {
      if (++i >= resto.length) return false;
      faltaPatron = false;
    } else if (arg.startsWith('-')) {
      // `%G…` lanza el programa que comprueba las firmas.
      if (!GIT_OPCIONES.test(arg) || /%[-+ ]?G/u.test(arg)) return false;
    } else if (faltaPatron) faltaPatron = false;
    else if (!argumentoDeGit(arg, contexto)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------

function pasosPermitidos(pasos: readonly Palabra[][], contexto: ContextoLectura): boolean {
  const [primero, ...siguientes] = pasos;
  const [programa, ...palabras] = primero as Palabra[];
  if (programa === undefined || programa.citada) return false;
  const nombre = programa.texto.toLowerCase();
  // `Select-String` abriría los archivos que le pase una lista, y ahí puede haber enlaces hacia fuera.
  const lista = PRIMERAS[nombre] === LISTAR;
  for (const [orden, ...args] of siguientes) {
    const filtro = orden === undefined || orden.citada ? '' : orden.texto.toLowerCase();
    if (!Object.hasOwn(SIGUIENTES, filtro) || (lista && filtro === 'select-string')) return false;
    if (!cmdletPermitido(SIGUIENTES[filtro] as Cmdlet, args, contexto)) return false;
  }
  if (Object.hasOwn(PRIMERAS, nombre)) return cmdletPermitido(PRIMERAS[nombre] as Cmdlet, palabras, contexto);
  if (nombre !== 'rg' && nombre !== 'git') return false;
  const args = argumentos(palabras);
  return args !== null && (nombre === 'rg' ? rgPermitido(args, contexto) : gitPermitido(args, contexto));
}

/** Si el guion de PowerShell solo lee, y solo el repo revisado y las carpetas de skills. Ante la duda, false. */
export function soloLee(guion: string, contexto: ContextoLectura): boolean {
  if (!rutaPermitida('.', { ...contexto, carpetasSkills: [] })) return false;
  const ordenes = partirGuion(guion);
  return ordenes !== null && ordenes.every((pasos) => pasosPermitidos(pasos, contexto));
}
