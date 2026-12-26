// Reglas puras de nexakit-lecciones: reconocer correcciones y comparar comandos y errores.

const CORRECCION = new RegExp([
  String.raw`^\s*no[,.!]?\s+(eso|era|es\s+as[ií]|as[ií]|hagas|uses|me\s+(pidas|preguntes|hables|digas|hagas))\b`,
  // «otra vez» solo cuenta como queja («otra vez lo mismo», «¿otra vez?»), no como petición («córrelo otra vez»).
  String.raw`\botra\s+vez\s+(lo\s+mismo|con\s+eso|el\s+mismo|igual)\b|¿\s*otra\s+vez\s*\?|^\s*otra\s+vez\s*[!?.]*\s*$`,
  String.raw`\bte\s+(dije|he\s+dicho|hab[ií]a\s+dicho|ped[ií])(?!\p{L})`,
  String.raw`\bya\s+te\s+(dije|hab[ií]a)\b`,
  String.raw`\bh[aá]blame\s+en\b`,
  String.raw`\bdeja\s+de\s+(?!lado\b)\p{L}+(r|rme|rte|rlo|rla)\b`,
  String.raw`\b(est[aá]|eso\s+est[aá])\s+mal\b`,
  String.raw`^\s*nunca\b|^\s*siempre\s+que\s+(hagas|vayas|termines|abras|crees|uses)\b`,
  String.raw`\bte\s+equivocaste\b`,
  String.raw`\bvolviste\s+a\b`,
  String.raw`\bno\s+vuelvas\s+a\b`,
  String.raw`\bcu[aá]ntas\s+veces\b`,
  // Quejas con contexto: palabra de queja + referencia a lo que hizo el asistente. Sin «sigue» ni «no funciona» sueltos.
  String.raw`\bsigu(e|es|en)\s+(haciendo|preguntando|pidiendo)\s+(muchas|demasiadas|tantas)\b`,
  String.raw`\bsigues\s+(sin\b|(preguntando|pidiendo|insistiendo|ignorando|repitiendo|olvidando)\b|haciendo\s+lo\s+mismo\b)`,
  String.raw`\bno\s+me\s+(hiciste|haces|has\s+hecho)\s+caso\b`,
  String.raw`\bya\s+(me\s+)?cans(a|as|aste|[eé]|o)(?!\p{L})`,
  String.raw`\botra\s+vez\s+con\s+(las|los|tus|tantas|tantos|esas|esos)\b`,
  String.raw`\b(haces|hiciste|haciendo)\s+(muchas|demasiadas|tantas)\s+preguntas\b`,
  String.raw`\bno\s+(funciona|sirve|sirvi[oó]|funcion[oó])\s+(lo\s+que|eso\s+que)\s+(hiciste|hizo|arreglaste|cambiaste|me\s+diste)\b`,
  String.raw`\blo\s+que\s+(hiciste|arreglaste|cambiaste)\s+no\s+(funciona|sirve)\b`,
].join('|'), 'iu');

// La orden estable de nexakit (Windows: nexakit.cmd en esa carpeta) guarda la lección en el almacén común, que llega a
// Claude, Codex y Antigravity; la memoria propia de Claude solo la ve Claude.
const ORDEN_REGISTRAR = '`~/.nexakit/nexakit lecciones registrar --regla "<qué hacer>" --porque "<por qué>"` (añade `--proyecto <ruta>` si solo vale para este repo; en Windows, `nexakit.cmd` en esa carpeta)';

export const NOTA_CORRECCION = `[nexakit: este mensaje parece una corrección. Si de verdad corrige algo que hiciste y no está ya registrada, regístrala como lección común a Claude, Codex y Antigravity con ${ORDEN_REGISTRAR}, y aplícala en esta misma respuesta, no solo desde la siguiente; si no lo es, ignora esta nota.]`;

export const notaRepeticion = (veces, tipo) =>
  `[nexakit: el mismo tipo de error salió ${veces} veces en esta tarea («${tipo}»). Para, explica la causa raíz antes de otro intento y cambia de enfoque; si es una lección que vale para el futuro, regístrala con ${ORDEN_REGISTRAR}.]`;

// Bloques que Claude Code mete en un mensaje y no son palabras de la persona: lo pegado y lo que mandan agentes y avisos.
const BLOQUE_AJENO = /<(pasted_content|agent-message|cross-session-message|teammate-message|task-notification|system-reminder)\b([^<>]*)>/gu;

// El mensaje sin esos bloques. Uno con `id` solo lo cierra su mismo `id`. Una etiqueta sin cierre es texto normal: la
// persona la nombra. Con `cortado` (el registro guarda 200 caracteres), en cambio, el bloque llega hasta el final.
export function loQueEscribio(texto, { cortado = false } = {}) {
  const entero = String(texto ?? '');
  const sinCierre = new Set();
  let propio = '';
  let desde = 0;
  for (const m of entero.matchAll(BLOQUE_AJENO)) {
    if (m.index < desde) continue;
    const cierre = `</${m[1]}${/\sid="[^"]*"/u.exec(m[2])?.[0] ?? ''}>`;
    const fin = sinCierre.has(cierre) ? -1 : entero.indexOf(cierre, m.index + m[0].length);
    if (fin === -1) sinCierre.add(cierre);
    if (fin === -1 && !cortado) continue;
    propio += `${entero.slice(desde, m.index)}\n`;
    if (fin === -1) return propio;
    desde = fin + cierre.length;
  }
  return propio + entero.slice(desde);
}

export function esCorreccion(texto) {
  return CORRECCION.test(loQueEscribio(texto));
}

// Orígenes de un mensaje (`e.origin.kind` del motor) que no son la persona escribiendo. Uno desconocido cuenta como suyo.
const ORIGEN_AJENO = new Set([
  'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'projects-relay', 'channel', 'coordinator',
  'observer', 'observer-activity', 'auto-continuation', 'plugin',
]);
export const esDeLaPersona = (e) => !e.isMeta && !ORIGEN_AJENO.has(e.origin?.kind);

// Un comando que registra una lección en el almacén común: guarda las correcciones pendientes, como escribir en la
// memoria persistente.
export function esRegistroDeLeccion(comando) {
  const texto = String(comando ?? '');
  if (/(?:^|\s)(?:--help|-h)(?:\s|$)/u.test(texto)) return false;
  return /(?:^|[\s;&|(/\\])nexakit(?:\.cmd)?\s+lecciones\s+registrar(?:\s|$)/u.test(texto);
}

export function claveDeComando(comando) {
  return String(comando ?? '').replace(/(^|\s)NEXAKIT_REPETIR=1(?=\s)/gu, ' ').replace(/\s+/gu, ' ').trim();
}

// Claude Code no llegó a revisar el comando en modo automático: no se ejecutó, y su aviso pide repetirlo igual. Un
// rechazo («Permission … was denied») sí es una respuesta y se frena como cualquier fallo.
// Lo dice de tres maneras: la revisión no decidió, le faltaba saber en qué repo corre o está caída. Solo cuenta al
// principio: un comando que se ejecutó y falló empieza por su código de salida.
const SIN_REVISAR = /^(?:Error:\s*)?(?:The server-side auto mode classifier gave no verdict for |This is not a judge?ment against \S+ Repeat the identical |[\w.[\]-]+(?: \([^)\n]*\))? is (?:temporarily |currently )?unavailable, so auto mode cannot determine the safety of )/u;
export const quedoSinRevisar = (error) => SIN_REVISAR.test(String(error ?? '').trimStart());

// «Exit code 1» o «Traceback…» encabezan errores muy distintos: no dicen de qué tipo es ninguno.
// Las de npm (`> app@1.0.0 test`, `npm error code 1`, `npm error path …`) solo repiten qué script falló.
const SIN_INFORMACION = /^(?:(?:error:\s*)?(?:command failed with\s+)?exit code:?\s+-?\d+\.?|traceback \(most recent call last\):|npm (?:err!|error) (?:(?:code|errno) (?:\d+|ELIFECYCLE)|path\b.*|command\b.*|lifecycle script\b.*|workspace\b.*|location\b.*|a complete log\b.*|test failed\..*)|> .*)$/iu;
// Líneas que nombran el fallo. La primera forma (`TypeError: …`, `error TS2322: …`, `fatal: …`) pesa más que una mención suelta.
const NOMBRA_ERROR = /^(?:[\w.]*(?:error|exception)\b[^:]{0,40}:|fatal:|npm err(?:!|or)|error\[)/iu;
const MENCIONA_ERROR = /\b(?:error|exception|fatal|failed|cannot|can't|not found|no such|denied|refused|not recognized|falló|fallido|no se (?:pudo|puede|encuentra))\b/iu;

// La línea que dice qué falló, sin textos entre comillas, números ni rutas: lo que tienen en común dos errores del
// mismo tipo. `null` si la salida solo trae el código de salida: contarlo juntaba fallos que no tenían nada que ver.
export function claveDeError(texto) {
  const lineas = String(texto ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !SIN_INFORMACION.test(l));
  const linea = lineas.find((l) => NOMBRA_ERROR.test(l)) ?? lineas.find((l) => MENCIONA_ERROR.test(l)) ?? lineas[0];
  if (!linea) return null;
  return linea
    .replace(/'[^']*'|"[^"]*"|`[^`]*`/gu, '<…>')
    .replace(/\b[A-Za-z]:[\\/][^\s'"]*/gu, '<ruta>')
    .replace(/(?:\/[^\s'"]+)+/gu, '<ruta>')
    .replace(/\d+/gu, '#')
    .slice(0, 160);
}

// --- Lecciones de un proyecto (~/.nexakit/lecciones/<id>.json, ámbito { proyecto }) ---
// Las globales llegan por el bloque de instrucciones de cada IA. Las de un proyecto solo valen dentro de él, así que se
// enseñan al empezar la sesión. `fs` es el de los mods de Claude Code (`list`, `read`, `stat`); fuera de ellos,
// src/lecciones-proyecto.js pone uno igual sobre Node.

const MAX_ARCHIVOS = 500;
const MAX_BYTES_LECCION = 16 * 1024;
const MAX_REGLA = 300;
export const MAX_LECCIONES_PROYECTO = 10;
const MAX_AUTOMATICAS = 3;
const RARO = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

const barras = (ruta) => String(ruta).replaceAll('\\', '/').replace(/(?<=[^/:])\/+$/u, '');
// Windows no distingue mayúsculas en las rutas.
const comparable = (ruta) => (/^(?:[A-Za-z]:|\/\/)/u.test(barras(ruta)) ? barras(ruta).toLowerCase() : barras(ruta));

// La carpeta y todas las que la contienen, sin la raíz del disco.
function ancestros(ruta) {
  const partes = barras(ruta).split('/');
  const salida = [];
  for (let n = partes.length; n > 1; n -= 1) salida.push(partes.slice(0, n).join('/'));
  return salida;
}

// Une una ruta de git a su carpeta: con `worktree.useRelativePaths`, git las escribe relativas.
function resolver(base, ruta) {
  const escrita = barras(ruta);
  const completa = /^(?:[A-Za-z]:)?\//u.test(escrita) ? escrita : `${barras(base)}/${escrita}`;
  const raiz = /^(?:[A-Za-z]:\/|\/\/|\/)/u.exec(completa)?.[0] ?? '';
  const partes = [];
  for (const p of completa.slice(raiz.length).split('/')) {
    if (p === '..') partes.pop();
    else if (p !== '' && p !== '.') partes.push(p);
  }
  return raiz + partes.join('/');
}

// Repo del que cuelga una copia de `git worktree`: su `.git` es un archivo que apunta a `<repo>/.git/worktrees/<n>`, y
// esa carpeta apunta de vuelta. Sin la vuelta, un `.git` escrito a mano se haría pasar por otro proyecto.
async function repoDeCopia(fs, carpeta) {
  try {
    const git = `${carpeta}/.git`;
    if ((await fs.stat(git)).kind !== 'file') return null;
    const escrito = /^gitdir:\s*(.+?)\s*$/mu.exec(await fs.read(git))?.[1];
    if (!escrito) return null;
    const destino = resolver(carpeta, escrito);
    const repo = /^(.+)\/\.git\/worktrees\/[^/]+$/u.exec(destino)?.[1];
    if (!repo) return null;
    const vuelta = resolver(destino, (await fs.read(`${destino}/gitdir`)).trim());
    return comparable(vuelta) === comparable(git) ? repo : null;
  } catch {
    return null;
  }
}

// Las que nexakit activa solo a partir de fallos repetidos (src/fabrica/aprendizaje.ts).
const esAutomatica = (l) => l.origen === 'fabrica' && String(l.claveError ?? '').startsWith('fallo:');

/** Reglas vigentes de los proyectos que contienen `cwd`: primero las de la persona, y de la más reciente a la más antigua. */
export async function reglasDelProyecto(fs, home, cwd, { sinAutomaticas = false } = {}) {
  const carpetas = ancestros(cwd);
  const propias = new Set(carpetas.map(comparable));
  for (const carpeta of carpetas) {
    const repo = await repoDeCopia(fs, carpeta);
    if (repo) propias.add(comparable(repo));
  }
  const dir = `${barras(home)}/.nexakit/lecciones`;
  const lecciones = [];
  const archivos = (await fs.list(dir)).filter((a) => a.kind === 'file' && !a.isLink && a.size <= MAX_BYTES_LECCION && /^[0-9a-f]{8}\.json$/u.test(a.name));
  for (const { name } of archivos.slice(0, MAX_ARCHIVOS)) {
    try {
      const l = JSON.parse(await fs.read(`${dir}/${name}`));
      // Las de una estación de la fábrica van en el encargo de esa estación, no aquí.
      if (l?.estado !== 'vigente' || typeof l.ambito?.proyecto !== 'string' || l.ambito.estacion !== undefined) continue;
      if (typeof l.regla !== 'string' || !l.regla.trim() || l.regla.length > MAX_REGLA || RARO.test(l.regla)) continue;
      if (propias.has(comparable(l.ambito.proyecto))) lecciones.push(l);
    } catch {
      // Un archivo roto no quita las demás.
    }
  }
  lecciones.sort((a, b) => (b.fecha ?? 0) - (a.fecha ?? 0));
  const suyas = lecciones.filter((l) => !esAutomatica(l)).slice(0, MAX_LECCIONES_PROYECTO);
  // Con tope aparte: si no cupieran, se mediría una lección que nadie ha visto.
  const solas = sinAutomaticas ? [] : lecciones.filter(esAutomatica).slice(0, MAX_AUTOMATICAS);
  return [...suyas, ...solas].map((l) => l.regla);
}

export const notaDeProyecto = (reglas) =>
  `[nexakit: lecciones de este proyecto, escritas o aceptadas por la persona o sacadas de fallos que se repiten en él. Aplícalas en toda la sesión:\n${reglas.map((r) => `- ${r}`).join('\n')}]`;

// --- Registro propio (~/.nexakit/lecciones.jsonl): una línea JSON por evento, en orden cronológico. ---
// correccion: el usuario corrigió a Claude (con su texto). guardada: Claude registró la lección con
// `nexakit lecciones registrar` o escribió una nota en su memoria persistente. descartada: la persona dio por resueltas todas las pendientes (`nexakit lecciones --descartar`).
// avisada: se recordaron al empezar una sesión las correcciones sin guardar. freno / repeticion: ver register.js.

const TIPOS = new Set(['correccion', 'guardada', 'descartada', 'avisada', 'freno', 'repeticion']);
const DIA_MS = 24 * 60 * 60 * 1000;
export const DIAS_DE_REGISTRO = 90;
export const MAX_EVENTOS = 500;
const MAX_TEXTO = 200;

export function leerEventos(texto) {
  const eventos = [];
  for (const linea of String(texto ?? '').split('\n')) {
    if (!linea.trim()) continue;
    try {
      const e = JSON.parse(linea);
      if (Number.isFinite(e?.fecha) && TIPOS.has(e?.tipo)) eventos.push(e);
    } catch {
      // Las líneas ilegibles se descartan.
    }
  }
  return eventos;
}

// El registro no crece sin límite: solo los últimos 90 días y como máximo 500 eventos.
export function podarEventos(eventos, ahora) {
  return eventos.filter((e) => e.fecha >= ahora - DIAS_DE_REGISTRO * DIA_MS).slice(-MAX_EVENTOS);
}

// Hasta la 0.15.6 se apuntaban también informes de subagentes y textos pegados: siguen en el registro, pero no cuentan.
export const sinRuido = (eventos) =>
  eventos.filter((e) => e.tipo !== 'correccion' || typeof e.texto !== 'string' || loQueEscribio(e.texto, { cortado: true }).trim() !== '');

// Correcciones que ninguna lección guardada ha resuelto. Cada nota escrita en la memoria resuelve UNA: la más
// reciente sin resolver (lo habitual es corregir y guardar acto seguido). Se recorre por orden en el registro,
// no por hora: dos eventos pueden caer en el mismo milisegundo. Cada elemento lleva `recordada` si ya se avisó.
function recorrer(eventos) {
  const abiertas = [];
  for (const e of sinRuido(eventos)) {
    if (e.tipo === 'correccion') abiertas.push({ evento: e, recordada: false });
    else if (e.tipo === 'guardada') abiertas.pop();
    else if (e.tipo === 'descartada') abiertas.length = 0;
    else if (e.tipo === 'avisada') for (const a of abiertas) a.recordada = true;
  }
  return abiertas;
}

export const sinGuardar = (eventos) => recorrer(eventos).map((a) => a.evento);

// Las que además no se han recordado ya: lo que toca avisar al empezar una sesión.
export const pendientes = (eventos) => recorrer(eventos).filter((a) => !a.recordada).map((a) => a.evento);

const SENSIBLE = new RegExp([
  String.raw`\b(?:sk-[\w-]{10,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{12,}|xox[abprs]-[\w-]{10,})`,
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY`,
  String.raw`\b(?:password|passwd|contraseña|token|secret|api[_-]?key|clave)\s*[=:]\s*\S{6,}`,
].join('|'), 'iu');

// Lo que se guarda de lo que escribió la persona: una frase corta, y nada si parece llevar un secreto.
export function textoSeguro(texto) {
  const limpio = String(texto ?? '').replace(/\s+/gu, ' ').trim();
  if (SENSIBLE.test(limpio)) return '(texto omitido: parecía contener un dato sensible)';
  return limpio.slice(0, MAX_TEXTO);
}

// Una nota de la memoria persistente de Claude Code: ~/.claude/projects/<proyecto>/memory/<nota>.md. El índice
// MEMORY.md se toca junto con cada nota y no es una lección: contarlo resolvería dos correcciones por nota.
export function esRutaDeMemoria(ruta) {
  const normal = String(ruta ?? '').replaceAll('\\', '/');
  return /\/\.claude\/projects\/[^/]+\/memory\/[^/]+\.md$/u.test(normal) && !/\/MEMORY\.md$/u.test(normal);
}

export function avisoPendientes(correcciones) {
  const ultimas = correcciones.slice(-3).map((c) => `«${c.texto ?? '(sin texto)'}»`).join(', ');
  const n = correcciones.length;
  const cuantas = n === 1 ? '1 corrección tuya' : `${n} correcciones tuyas`;
  return `[nexakit: quedaron ${cuantas} sin guardar de sesiones anteriores: ${ultimas}. Si siguen valiendo, regístralas con ${ORDEN_REGISTRAR} y aplícalas desde ahora.]`;
}
