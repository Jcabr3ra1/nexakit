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
  if (PROHIBIDO.test(guion)) return null;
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
const SECRETO = /^(?:\.env(?:\.(?!example$|sample$|template$).*)?|\.envrc|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|pfx|p12))$/iu;

function contiene(carpeta: string, ruta: string): boolean {
  const relativa = path.relative(carpeta, ruta);
  return relativa === '' || (relativa !== '..' && !relativa.startsWith(`..${path.sep}`) && !path.isAbsolute(relativa));
}

/** Ruta real; si aún no existe, la de su carpeta existente más cercana con lo que falta detrás. */
function real(ruta: string): string {
  try {
    return realpathSync(ruta);
  } catch {
    const padre = path.dirname(ruta);
    return padre === ruta ? ruta : path.join(real(padre), path.basename(ruta));
  }
}

function rutaPermitida(ruta: string, { raiz, cwd, carpetasSkills }: ContextoLectura): boolean {
  // Carpeta personal, red, otros proveedores de PowerShell (`env:`), flujos (`a:b`) y unidades sin raíz (`C:x`).
  if (ruta === '' || ruta.startsWith('~') || /^[\\/]{2}/u.test(ruta) || /:/u.test(ruta.replace(/^[A-Za-z]:(?=[\\/])/u, ''))) return false;
  const partes = ruta.split(/[\\/]/u);
  // Windows ignora los puntos y espacios finales: la ruta que se comprueba no sería la que se abre.
  // Un nombre corto (`GIT~1`) es otro nombre de la misma carpeta y no se reconocería.
  if (partes.some((parte) => parte !== '.' && parte !== '..' && /[. ]$|~\d/u.test(parte))) return false;
  const absoluta = path.resolve(raiz, cwd ?? '.', ruta);
  if (SECRETO.test(path.basename(absoluta))) return false;
  if (carpetasSkills.some((carpeta) => contiene(path.resolve(carpeta), absoluta))) return true;
  const enRepo = path.relative(real(raiz), real(absoluta));
  return contiene(real(raiz), real(absoluta)) && enRepo.split(path.sep)[0]?.toLowerCase() !== '.git' && !SECRETO.test(path.basename(enRepo));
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
      const opciones = cmdlet.opciones ?? {};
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
    // `--%` deja de interpretar el resto, y una opción corta con punto o dos puntos se parte en dos.
    if (!citada && (texto === '--%' || texto.startsWith('~') || /^-[^-].*[.:]/u.test(texto))) return null;
  }
  return palabras.map((p) => p.texto);
}

const RG_SUELTAS = /^(?:-[nNisSFwxlcovUHI]+|-[ABCm]\d+|-[tT][a-z]+|--(?:files|line-number|no-line-number|ignore-case|smart-case|case-sensitive|fixed-strings|word-regexp|line-regexp|files-with-matches|files-without-match|count|count-matches|only-matching|invert-match|multiline|multiline-dotall|heading|no-heading|with-filename|no-filename|column|trim|stats|no-messages|(?:glob|iglob|type|type-not|max-count|context|after-context|before-context|max-depth|max-columns|sort|color)=.+))$/u;
const RG_CON_VALOR = /^(?:-[gtTABCmdM]|--(?:glob|iglob|type|type-not|max-count|context|after-context|before-context|max-depth|max-columns|sort|color))$/u;

/** Nombres con los que se prueba si un filtro de `rg` alcanza archivos con claves, o la carpeta oculta de git. */
const MUESTRAS = ['.git', '.env', '.env.local', '.envrc', '.npmrc', '.pypirc', '.netrc', 'id_rsa', 'a.pem', 'a.key', 'a.pfx', 'a.p12'];

/** Un filtro que incluye (`-g '*'`, `-t dotenv`) hace que `rg` abra también los archivos ocultos e ignorados. */
function filtroAlcanzaSecretos(opcion: string, valor: string): boolean {
  if (opcion === 'type') return /env|all/iu.test(valor);
  if (valor.startsWith('!')) return false;
  // `\.env` también es `.env`.
  if (valor.includes('\\')) return true;
  // Las llaves y los corchetes valen por cualquier texto, y se quitan antes de partir: pueden llevar una barra dentro.
  const nombre = valor.replace(/\{.*\}|\[.*\]/gu, '*').split('/').at(-1) as string;
  const patron = nombre.replace(/[.+^$()|[\]{}]/gu, '\\$&').replaceAll('?', '.').replace(/\*+/gu, '.*');
  const expresion = new RegExp(`^${patron}$`, 'iu');
  return nombre === '' || MUESTRAS.some((muestra) => expresion.test(muestra));
}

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
  if (!soloNombres && filtros.some(([opcion, valor]) => filtroAlcanzaSecretos(opcion, valor))) return false;
  if (!conPatron && !soloNombres && posicionales.shift() === undefined) return false;
  return posicionales.every((ruta) => rutaPermitida(ruta, contexto));
}

const GIT_ORDENES = new Set(['status', 'diff', 'show', 'log', 'blame', 'rev-parse', 'ls-files', 'merge-base', 'grep']);
/** Ninguna escribe (`--output`), ejecuta (`--ext-diff`, `grep -O`) ni sale del repo (`--no-index`, `-C`). */
const GIT_OPCIONES = /^(?:--|-\d+|-[npswbzMilEFcoLSG]|-(?:sb|bs|nE|nF|nw|in|ni)|-[UM]\d+|--(?:short|branch|porcelain|stat|numstat|shortstat|name-only|name-status|summary|patch|no-patch|cached|staged|check|oneline|graph|decorate|no-decorate|all|follow|reverse|no-merges|merges|first-parent|no-color|no-ext-diff|no-textconv|no-renames|find-renames|find-copies|ignore-all-space|ignore-space-change|ignore-blank-lines|function-context|show-toplevel|show-prefix|show-current|abbrev-ref|verify|is-ancestor|others|modified|deleted|exclude-standard|line-number|untracked-files|merge-base)|--(?:porcelain|stat|unified|format|pretty|date|max-count|since|until|after|before|author|grep|diff-filter|find-renames|untracked-files|abbrev|word-diff|color)=.+)$/u;
const GIT_RAMAS = /^(?:--show-current|--list|-a|-r|-v|-vv)$/u;

function gitPermitido(args: readonly string[], contexto: ContextoLectura): boolean {
  const [orden, ...resto] = args[0] === '--no-pager' ? args.slice(1) : args;
  if (orden === 'branch') return resto.every((arg) => GIT_RAMAS.test(arg));
  if (orden === undefined || !GIT_ORDENES.has(orden)) return false;
  return resto.every((arg) => {
    if (arg.startsWith('-')) return GIT_OPCIONES.test(arg);
    // Con dos rutas de fuera del repo, `git diff` las compara como archivos sueltos. `HEAD:../x` se queda en git.
    const comoRuta = /^[\\/]|^[A-Za-z]:/u.test(arg) || arg.split(/[\\/]/u).includes('..');
    return !comoRuta || rutaPermitida(arg, contexto);
  });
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
  if (!contiene(real(contexto.raiz), real(path.resolve(contexto.raiz, contexto.cwd ?? '.')))) return false;
  const ordenes = partirGuion(guion);
  return ordenes !== null && ordenes.every((pasos) => pasosPermitidos(pasos, contexto));
}
