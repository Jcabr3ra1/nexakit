import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { git, RE_PRUEBAS, raizDelRepositorio, type ResultadoDiff } from './diff.js';

/** Hasta aquí un cambio es pequeño: líneas de código añadidas o quitadas, archivos y tamaño del diff entero. */
const MAX_LINEAS = 40;
const MAX_ARCHIVOS = 20;
const MAX_DIFF = 30 * 1024;
// Más larga que esto no es una línea escrita a mano: contarla como una engaña.
const MAX_LARGO = 500;

// Donde una sola línea puede hacer mucho daño: lo que se instala, se despliega o se ejecuta, la configuración, el
// esquema de la base de datos y los archivos y carpetas ocultos (CI, permisos de las IA, variables de entorno).
const RE_RUTA_DELICADA = new RegExp(
  [
    String.raw`(^|/)\.`,
    String.raw`\.(ya?ml|toml|ini|cfg|conf|config|properties|xml|plist|reg|env|lockb?|tf|tfvars|hcl|bicep|nix|service|sql|prisma|gradle|kts|sbt|gemspec|podspec|nuspec|(cs|vb|fs)proj|sln|props|targets|sh|bash|zsh|fish|ps1|psm1|bat|cmd|mq[45h]|pem|key|crt|pfx|p12)$`,
    String.raw`\.config\.[^/]+$`,
    String.raw`(^|/)(config/|([^/]*(config|settings)|appsettings[^/]*|tsconfig[^/]*)\.jsonc?$)`,
    String.raw`(^|/)(docker|container|jenkins|make|just|rake|vagrant|proc|gem|pip|pod|brew)file[^/]*$`,
    String.raw`(^|/)(package(-lock)?|npm-shrinkwrap|composer|deno|manifest|vercel|firebase|netlify|app|lerna|nx|turbo|renovate)\.jsonc?$`,
    String.raw`(^|/)(setup\.py|package\.(swift|resolved)|mix\.exs|go\.(mod|sum|work)|(requirements|constraints)[^/]*\.(txt|in))$`,
    String.raw`(^|/)(migrat(e|ions?)|migraciones|alembic|requirements|terraform|ansible|k8s|kubernetes|helm|infra|deploy)/`,
  ].join('|'),
  'iu',
);

// Acceso, secretos, cifrado, dinero, datos, borrados y órdenes del sistema. Se busca en el nombre del archivo, en las
// líneas cambiadas y en los bloques que las contienen, ya partidos en palabras. Una palabra de más solo hace que el
// cambio lleve la revisión completa.
const RE_DELICADO = new RegExp(
  [
    'contrasen|passw|pwd|secret|credencial|credential|token|jwt|cookie|csrf|cripto|crypt|cifra|sandbox|permis|autoriz|authori[sz]|autentic|authentic|oauth',
    String.raw`\bauth(?!ors?\b)|\blog ?(in|out)\b|\bsign ?(in|out|up)\b|\bses(s?ion|iones)|\badmin|\broles?\b|\bowner|\bapi ?key|\bprivate ?key|\bclaves? (privada|secreta|de acceso|api)|\bcors\b|access control|http ?only|\b(ssl|tls)\b|verify false|reject unauthorized`,
    String.raw`\b(sub|child )process|\bexec|\bspawn|\beval\b|\bshell|\bos system\b|\bpopen\b|\b(ba)?sh\b|\bpower ?shell|\bsudo\b|\bch(mod|own)|\bcurl\b|\bwget\b|\bpickle|\bunsafe`,
    String.raw`\brm\b|\brm(tree|dir|sync)|\bunlink|\bremove item|\bdelete|\bdrop\b|\btruncate|\bdestroy|\bpurge|\bborra|\belimina`,
    String.raw`\bselect\b.*\bfrom\b|\binsert into\b|\bupdate\b.*\bset\b|\balter table\b|\bcreate table\b|\bmigra(te|tion|cion)|\bwhere\b|\bhaving\b|\b(order|group) by\b`,
    String.raw`\b(db|database|base de datos|prisma|knex|sequelize|mongo(ose|db)?|supabase|firestore|repositor(y|io)|upsert)\b|\b(insert|update) (one|many|all)\b`,
    'inner ?html|outer ?html|dangerously|document write|sanitiz|escap[ae]',
    String.raw`\bpag(o|os|ar|ado)\b|payment|\bpay\b|\bcobr|\bcharge|\brefund|\breembols|\bpric(e|es|ing)\b|\bprecio|\bfactura|\binvoice|\bsaldo|\bbalance|\bimporte|\bamount|\bdescuento|\bdiscount|\bimpuesto|\btax(es)?\b|\bcheckout|\bstripe|\bdinero|\bmoney|\btrad(e|es|ing)\b|\border send\b|\b(buy|sell)\b|\bstop loss\b|\btake profit\b`,
  ].join('|'),
  'u',
);

// Una consulta que empieza unas líneas más arriba de lo que cambia.
const RE_CONSULTA = /\bselect\b.*\bfrom\b|\bupdate\b.*\bset\b|\bdelete from\b|\bwhere\b/u;
const LINEAS_DE_CONSULTA = 10;

// Lo que un diff cuenta en la cabecera y no en sus líneas: binarios, enlaces, submódulos y permisos del archivo.
const RE_CABECERA_DELICADA = /^(Binary files |GIT binary patch|old mode |new mode |(new|deleted) file mode (?!100644$)|index \S+ (?!100644$)\d+$)/u;

// Solo un `.md` corriente es un documento: los que leen las IA como instrucciones cambian lo que hacen, como el código.
const RE_DOCUMENTO = /\.md$/iu;
const RE_INSTRUCCIONES = /(^|\/)((claude|agents|gemini|skill)[^/]*\.md$|(agents|commands|skills|rules|prompts)\/)/iu;

// Pruebas que se guardan junto al código (Go, Python, Ruby, Java, C#), además de las que reconoce el enrutador.
const RE_PRUEBA_JUNTO = /(^|\/)(spec\/|test_[^/]+\.py$|[^/]+[_-](test|spec)\.[^/]+$|[^/]*Tests?\.(java|kt|cs|swift|php|scala)$)/u;
const esPrueba = (ruta: string): boolean => RE_PRUEBAS.test(ruta) || RE_PRUEBA_JUNTO.test(ruta);
// Lo que está en una carpeta de pruebas sin ser una: ayudas que pueden ejecutar órdenes.
const esAuxiliar = (ruta: string): boolean => esPrueba(ruta) && !RE_PRUEBA_JUNTO.test(ruta) && !/\.(test|spec)\.[^/]+$/u.test(ruta);
const RE_PRUEBA_APAGADA = /\.(skip|only|todo)\b|\bx(it|test|describe)\b|\bf(it|describe)\s*\(|\bskip(if)?\s*\(|@(disabled|ignore)\b|\b(skip|todo|only)\s*:\s*true/iu;
const RE_COMENTARIO = /^\s*(\/\/|\/\*|\*|#|--|<!--)/u;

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
  return esPrueba(ruta) ? 'prueba' : 'codigo';
}

/** Un trozo del diff. */
interface Trozo {
  puestas: string[];
  quitadas: string[];
  /** Línea del archivo nuevo desde la que se buscan hacia arriba los bloques que lo contienen. */
  desde: number;
}

const enLineas = (texto: string): string[] => texto.split(/\r\n?|\n/u);

/** Los trozos que cambian en un archivo; `null` si hay algo que las líneas no cuentan. */
async function leerTrozos(cwd: string, base: string, ruta: string): Promise<Trozo[] | null> {
  const opciones = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--submodule=short', '--ignore-submodules=none', '-U0'];
  const parche = (await git(['--literal-pathspecs', 'diff', ...opciones, base, '--', ruta], cwd)).stdout;
  if (parche === '') {
    // Git no lo sigue todavía: todo él es nuevo.
    const archivo = path.join(cwd, ruta);
    const estado = await lstat(archivo);
    if (!estado.isFile() || (process.platform !== 'win32' && (estado.mode & 0o111) !== 0)) return null;
    const contenido = await readFile(archivo);
    return contenido.includes(0) ? null : [{ puestas: enLineas(contenido.toString('utf8')), quitadas: [], desde: 0 }];
  }
  const trozos: Trozo[] = [];
  // Sin contexto (-U0), toda línea de un trozo empieza por +, - o \.
  for (const linea of parche.split('\n')) {
    const cabecera = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/u.exec(linea);
    const trozo = trozos.at(-1);
    // Si solo se quita, la línea que da git es la anterior a lo quitado.
    if (cabecera) trozos.push({ puestas: [], quitadas: [], desde: Number(cabecera[1]) - (cabecera[2] === '0' ? 0 : 1) });
    else if (trozo === undefined) {
      if (RE_CABECERA_DELICADA.test(linea)) return null;
    } else if (linea.startsWith('+')) trozo.puestas.push(...enLineas(linea.slice(1)));
    else if (linea.startsWith('-')) trozo.quitadas.push(...enLineas(linea.slice(1)));
  }
  return trozos;
}

const sangria = (linea: string): number => (/^\s*/u.exec(linea)?.[0] ?? '').replaceAll('\t', '    ').length;

/** Las líneas que abren los bloques donde está un trozo (función, método, clase), por su sangría. */
function bloquesDe(trozo: Trozo, archivo: readonly string[]): string[] {
  const bloques: string[] = [];
  let tope = Math.min(...[...trozo.puestas, ...trozo.quitadas].filter(conTexto).map(sangria));
  for (let i = Math.min(trozo.desde, archivo.length) - 1; i >= 0 && tope > 0; i -= 1) {
    const linea = archivo[i] as string;
    if (!conTexto(linea) || sangria(linea) >= tope) continue;
    tope = sangria(linea);
    bloques.push(linea);
  }
  return bloques;
}

/** Líneas que cambian en un archivo de código, o `null` si alguna es delicada. */
async function lineasDeCodigo(cwd: string, ruta: string, trozos: readonly Trozo[]): Promise<number | null> {
  const archivo = enLineas(await readFile(path.join(cwd, ruta), 'utf8').catch(() => ''));
  let total = 0;
  for (const trozo of trozos) {
    // Juntas, para ver también lo que ocupa varias líneas, como una consulta.
    if ([trozo.puestas, trozo.quitadas, bloquesDe(trozo, archivo)].some((lineas) => esDelicado(lineas.join('\n')))) return null;
    if (RE_CONSULTA.test(enPalabras(archivo.slice(Math.max(0, trozo.desde - LINEAS_DE_CONSULTA), trozo.desde).join('\n')))) return null;
    const lineas = [...trozo.puestas, ...trozo.quitadas].filter(conTexto);
    if (lineas.some((linea) => linea.length > MAX_LARGO)) return null;
    total += lineas.length;
  }
  return total;
}

/** `true` si un archivo de pruebas pierde líneas o apaga alguna prueba. */
function debilita(trozos: readonly Trozo[]): boolean {
  const cuenta = (lineas: string[]): number => lineas.filter((l) => conTexto(l) && !RE_COMENTARIO.test(l)).length;
  const suma = (cual: 'puestas' | 'quitadas'): number => trozos.reduce((n, t) => n + cuenta(t[cual]), 0);
  return suma('quitadas') > suma('puestas') || trozos.some((t) => t.puestas.some((l) => RE_PRUEBA_APAGADA.test(l)));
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
  if (hay('R') || (hay('A') && hay('D')) || diff.archivos.some((a) => a.tipo === 'D' && esPrueba(a.ruta))) return null;
  if (diff.archivos.some(({ ruta }) => RE_RUTA_DELICADA.test(ruta) || (claseDe(ruta) === 'codigo' && esDelicado(ruta)))) return null;

  try {
    const cwd = await raizDelRepositorio(raiz);
    const porArchivo = await Promise.all(diff.archivos.map(async ({ ruta }) => {
      const trozos = await leerTrozos(cwd, diff.base, ruta);
      if (trozos === null) return null;
      const clase = claseDe(ruta);
      if (clase === 'codigo') return lineasDeCodigo(cwd, ruta, trozos);
      if (clase === 'prueba' && (debilita(trozos) || (esAuxiliar(ruta) && (await lineasDeCodigo(cwd, ruta, trozos)) === null))) return null;
      return 0;
    }));
    let total = 0;
    for (const lineas of porArchivo) {
      if (lineas === null) return null;
      total += lineas;
    }
    return total > MAX_LINEAS ? null : total;
  } catch {
    return null;
  }
}
