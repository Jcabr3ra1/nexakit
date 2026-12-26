import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { dividirNombres, git, RE_PRUEBAS, raizDelRepositorio, type ResultadoDiff } from './diff.js';

/** Hasta aquí un cambio es pequeño: líneas de código añadidas o quitadas, archivos y tamaño del diff entero. */
const MAX_LINEAS = 40;
const MAX_ARCHIVOS = 60;
const MAX_DIFF = 30 * 1024;

// Donde una sola línea puede hacer mucho daño: lo que se instala, se despliega o se ejecuta, la configuración, el
// esquema de la base de datos y los archivos y carpetas ocultos (CI, permisos de las IA, variables de entorno).
const RE_RUTA_DELICADA = new RegExp(
  [
    String.raw`(^|/)\.`,
    String.raw`\.(ya?ml|toml|ini|cfg|conf|config|properties|xml|plist|reg|env|lockb?|tf|tfvars|hcl|bicep|nix|service|sql|prisma|gradle|kts|(cs|vb|fs)proj|sln|props|targets|sh|bash|zsh|fish|ps1|psm1|bat|cmd|mq[45h]|pem|key|crt|pfx|p12)$`,
    String.raw`\.config\.[^/]+$`,
    String.raw`(^|/)(docker|container|jenkins|make|just|rake|vagrant|proc|gem|pip|pod|brew)file[^/]*$`,
    String.raw`(^|/)(package(-lock)?|npm-shrinkwrap|composer|deno|manifest|vercel|firebase|netlify|app|lerna|nx|turbo|renovate)\.jsonc?$`,
    String.raw`(^|/)(setup\.py|go\.(mod|sum|work)|(requirements|constraints)[^/]*\.(txt|in))$`,
    String.raw`(^|/)(migrat(e|ions?)|migraciones|alembic|requirements|terraform|ansible|k8s|kubernetes|helm|infra|deploy)/`,
  ].join('|'),
  'iu',
);

// Acceso, secretos, cifrado, dinero, datos, borrados y órdenes del sistema. Se busca en el nombre del archivo, en las
// líneas cambiadas y en la función que las contiene, ya partidos en palabras. Una palabra de más solo hace que el
// cambio lleve la revisión completa.
const RE_DELICADO = new RegExp(
  [
    'contrasen|passw|pwd|secret|credencial|credential|token|jwt|cookie|csrf|cripto|crypt|cifra|sandbox|permis|autoriz|authori[sz]|autentic|authentic|oauth',
    String.raw`\bauth(?!ors?\b)|\blog ?(in|out)\b|\bsign ?(in|out|up)\b|\bses(s?ion|iones)|\badmin|\broles?\b|\bowner|\bapi ?key|\bprivate ?key|\bclaves? (privada|secreta|de acceso|api)|\bcors\b|access control|http ?only|\b(ssl|tls)\b|verify false|reject unauthorized`,
    String.raw`\b(sub|child )process|\bexec|\bspawn|\beval\b|\bshell|\bos system\b|\bpopen\b|\b(ba)?sh\b|\bpower ?shell|\bsudo\b|\bch(mod|own)|\bcurl\b|\bwget\b|\bpickle|\bunsafe`,
    String.raw`\brm\b|\brm(tree|dir|sync)|\bunlink|\bremove item|\bdelete|\bdrop\b|\btruncate|\bdestroy|\bpurge|\bborra|\belimina`,
    String.raw`\bselect\b.*\bfrom\b|\binsert into\b|\bupdate\b.*\bset\b|\balter table\b|\bcreate table\b|\bmigra(te|tion|cion)`,
    'inner ?html|outer ?html|dangerously|document write|sanitiz|escap[ae]',
    String.raw`\bpag(o|os|ar|ado)\b|payment|\bpay\b|\bcobr|\bcharge|\brefund|\breembols|\bpric(e|es|ing)\b|\bprecio|\bfactura|\binvoice|\bsaldo|\bbalance|\bimporte|\bamount|\bdescuento|\bdiscount|\bimpuesto|\btax(es)?\b|\bcheckout|\bstripe|\bdinero|\bmoney|\btrad(e|es|ing)\b|\border send\b|\b(buy|sell)\b|\bstop loss\b|\btake profit\b`,
  ].join('|'),
  'u',
);

// Lo que un diff cuenta en la cabecera y no en sus líneas: binarios, enlaces, submódulos y permisos del archivo.
const RE_CABECERA_DELICADA = /^(Binary files |GIT binary patch|old mode |new mode |(new|deleted) file mode (?!100644$)|index \S+ (?!100644$)\d+$)/u;

// Solo un `.md` corriente es un documento: los que leen las IA como instrucciones cambian lo que hacen, como el código.
const RE_DOCUMENTO = /\.md$/iu;
const RE_INSTRUCCIONES = /(^|\/)((claude|agents|gemini|skill)[^/]*\.md$|(agents|commands|skills|rules|prompts)\/)/iu;

const RE_PRUEBA_APAGADA = /\.(skip|only|todo)\b|\bx(it|test|describe)\b|\bf(it|describe)\s*\(|\bskip(if)?\s*\(|@(disabled|ignore)\b|\b(skip|todo|only)\s*:\s*true/iu;

/** `requireAuth`, `GITHUB_TOKEN` y `drop-column` como palabras sueltas, en minúsculas y sin tildes. */
const enPalabras = (texto: string): string =>
  texto
    .replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\d]+/gu, ' ');
const esDelicado = (texto: string): boolean => RE_DELICADO.test(enPalabras(texto));
const conTexto = (linea: string): boolean => linea.trim() !== '';

type Clase = 'codigo' | 'prueba' | 'documento';
function claseDe(ruta: string): Clase {
  if (RE_DOCUMENTO.test(ruta) && !RE_INSTRUCCIONES.test(ruta)) return 'documento';
  return RE_PRUEBAS.test(ruta) ? 'prueba' : 'codigo';
}

interface Cambio {
  puestas: string[];
  quitadas: string[];
  /** Función o sección que contiene cada trozo, según git. */
  contexto: string[];
}

/** Las líneas que cambian en unas rutas; `null` si hay algo que las líneas no cuentan o falta alguna ruta. */
async function leerCambio(cwd: string, base: string, rutas: readonly string[]): Promise<Cambio | null> {
  const cambio: Cambio = { puestas: [], quitadas: [], contexto: [] };
  if (rutas.length === 0) return cambio;
  const opciones = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--submodule=short', '--ignore-submodules=none'];
  const diff = async (...mas: string[]): Promise<string> => (await git(['--literal-pathspecs', 'diff', ...opciones, ...mas, base, '--', ...rutas], cwd)).stdout;
  const vistas = new Set(dividirNombres(await diff('--name-only', '-z')));

  let enCabecera = true;
  // Sin contexto (-U0), toda línea de un trozo empieza por +, - o \.
  for (const linea of (await diff('-U0')).split('\n')) {
    if (linea.startsWith('diff --git ')) enCabecera = true;
    else if (linea.startsWith('@@')) {
      enCabecera = false;
      cambio.contexto.push(linea.replace(/^@@.*?@@/u, ''));
    } else if (enCabecera) {
      if (RE_CABECERA_DELICADA.test(linea)) return null;
    } else if (linea.startsWith('+')) cambio.puestas.push(linea.slice(1));
    else if (linea.startsWith('-')) cambio.quitadas.push(linea.slice(1));
  }

  const nuevas = (await git(['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', ...rutas], cwd)).stdout;
  for (const nombre of dividirNombres(nuevas)) {
    vistas.add(nombre);
    const archivo = path.join(cwd, nombre);
    if (!(await lstat(archivo)).isFile()) return null;
    const contenido = await readFile(archivo);
    if (contenido.includes(0)) return null;
    cambio.puestas.push(...contenido.toString('utf8').split('\n'));
  }
  return rutas.every((ruta) => vistas.has(ruta)) ? cambio : null;
}

/**
 * Líneas de código que cambian si el cambio es pequeño y sin nada delicado; `null` si pide la revisión completa.
 * Las pruebas y los documentos no cuentan como código. Ante la duda devuelve `null`.
 */
export async function lineasSiEsPequeno(raiz: string, diff: ResultadoDiff): Promise<number | null> {
  if (diff.texto.length > MAX_DIFF || diff.archivos.length > MAX_ARCHIVOS) return null;
  const hay = (tipo: string): boolean => diff.archivos.some((a) => a.tipo === tipo);
  // De un archivo movido solo se conoce el destino, y git no ve el movimiento si no se le dijo. Borrar pruebas deja
  // código sin vigilar.
  if (hay('R') || (hay('A') && hay('D')) || diff.archivos.some((a) => a.tipo === 'D' && RE_PRUEBAS.test(a.ruta))) return null;
  const rutas: Record<Clase, string[]> = { codigo: [], prueba: [], documento: [] };
  for (const { ruta } of diff.archivos) {
    if (RE_RUTA_DELICADA.test(ruta)) return null;
    rutas[claseDe(ruta)].push(ruta);
  }
  if (rutas.codigo.some(esDelicado)) return null;

  try {
    const cwd = await raizDelRepositorio(raiz);
    const [codigo, pruebas, documentos] = await Promise.all([rutas.codigo, rutas.prueba, rutas.documento].map((r) => leerCambio(cwd, diff.base, r)));
    if (!codigo || !pruebas || !documentos) return null;
    if (pruebas.quitadas.filter(conTexto).length > pruebas.puestas.filter(conTexto).length || pruebas.puestas.some((l) => RE_PRUEBA_APAGADA.test(l))) return null;
    const lineas = [...codigo.puestas, ...codigo.quitadas].filter(conTexto);
    if (lineas.length > MAX_LINEAS || [...lineas, ...codigo.contexto].some(esDelicado)) return null;
    return lineas.length;
  } catch {
    return null;
  }
}
