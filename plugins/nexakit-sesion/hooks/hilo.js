// El hilo de cada sesión: lo que pidió la persona con sus palabras, los archivos tocados, cómo acabó el último turno y el
// resumen de la compactación. Se guarda solo en ~/.nexakit/hilo/<proyecto>/<sesión>.json según se trabaja, así que un corte
// de luz no se lo lleva. Cada sesión escribe su archivo y nunca el de otra. Este módulo no toca el disco: lo usan el mod
// (con `$.fs`) y src/hilo.js (con Node), que se lo enseña a Codex y Antigravity.

const VERSION = 1;
const MAX_PETICIONES = 40;
const MAX_TEXTO = 600;
const MAX_ARCHIVOS = 30;
const MAX_RESPUESTA = 1500;
const MAX_RESUMEN = 12000;
const DIA_MS = 24 * 60 * 60 * 1000;
export const DIAS_GUARDADO = 30;
export const MAX_SESIONES = 20;
export const MAX_BYTES_HILO = 256 * 1024;
const DIAS_PARA_RETOMAR = 14;

// Lo pegado, los bloques de código y las notas que añaden los mods no son palabras de la persona.
const AJENO = /\n\n\[nexakit: [\s\S]*$|```[\s\S]*?(?:```|$)/gu;
const ETIQUETAS_AJENAS = ['pasted_content', 'system-reminder', 'task-notification', 'agent-message', 'teammate-message'];
/** Con `indexOf` y no con una expresión: miles de etiquetas sin cerrar la harían recorrer el mensaje miles de veces. */
function sinEtiquetas(texto) {
  let t = texto;
  for (const etiqueta of ETIQUETAS_AJENAS) {
    let salida = '', desde = 0;
    for (;;) {
      const abre = t.indexOf(`<${etiqueta}`, desde);
      const cierra = abre === -1 ? -1 : t.indexOf(`</${etiqueta}`, abre);
      const fin = cierra === -1 ? -1 : t.indexOf('>', cierra);
      if (fin === -1) break;
      salida += `${t.slice(desde, abre)} `;
      desde = fin + 1;
    }
    t = salida + t.slice(desde);
  }
  return t;
}
const plano = (texto) => String(texto ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim();
const cortar = (texto, max) => (texto.length <= max ? texto : `${texto.slice(0, max - 1).trimEnd()}…`);

// `$.session.redact` conoce las claves de los servicios; una contraseña escrita en una frase, no siempre. Tapar de más solo
// deja un *** en una nota; de menos, una clave en el disco.
const ETIQUETA = '(?:contrase[ñn]as?|passwords?|passwd|pwd|claves?|pin|tokens?|secret[oa]?s?|api[ _-]?keys?)';
// «La contraseña de la base es», «contraseña (gmail):», «"password":», «| Clave |», «token: Bearer», y el valor en un bloque.
const HASTA_EL_VALOR = `${ETIQUETA}["'*_\`»]{0,3}(?:\\s{1,5}[\\p{L}\\d.@_-]+){0,5}?(?:\\s{0,3}\\([^)\\n]{0,40}\\))?(?:\\s{1,5}(?:es|is|era|was)\\b(?:\\s{0,3}:)?|\\s{0,3}(?:[:=|]|->|→))[\\s*_]{0,20}(?:\`{3}[\\w-]{0,20}\\n\\s{0,20})?(?:(?:bearer|basic)\\s{1,5})?`;
const CLAVE_CITADA = new RegExp(`(${HASTA_EL_VALOR}(["'\`]{1,3}))(?!["'\`])([^\\n]{1,200}?)(?=\\2)`, 'giu');
const CLAVE_DICHA = new RegExp(`(${HASTA_EL_VALOR}["'\`«“]{0,3})([^\\s,;"'\`«“][^\\s,;]*)`, 'giu');
// «Usa la clave hunter2», «cámbiala a hunter2»: sin «es», solo cuenta si lleva algún número.
const CLAVE_PEGADA = /((?:contrase[ñn]a|password|clave|pin)\s{1,5}(?:(?:ser[áa]|a|en|por|nueva)\s{1,5})?["'«“`]{0,3})((?=[^\s\d]{0,100}\d)[^\s,;"'«“`][^\s,;]{3,})/giu;
const DE_ENTRAR = /^(?:contrase|passw|pwd|pin)/iu;
// Lo ya tapado, y palabras como «el» o «se», que no son una clave.
const SE_DEJA = /^(?:\[REDACTED|\*{3}|\p{L}{1,3}[.!?)]*$)/iu;
// Lo que suele venir detrás sin ser una clave: se tapa ahí, pero no en el resto del texto.
const CORRIENTE = /^(?:string|number|boolean|text|null|undefined|true|false|required|optional|hidden|wrong|correct|obligatori[oa]|importante|necesari[oa]|correct[oa]|incorrect[oa]|v[áa]lid[oa]|inv[áa]lid[oa]|segur[oa]|buen[oa]|mal[oa]|d[ée]bil|cort[oa]|larg[oa]|nuev[oa]|viej[oa]|mism[oa]|vac[íi][oa]|temporal|secret[oa]|diferente|distint[oa]|requerid[oa]|encriptad[oa]|cifrad[oa]|guardad[oa]|configurad[oa]|caducad[oa]|usar|tener|para|como|esta|este|ahora|demasiado|siempre|entender)$/iu;
const enLiteral = (texto) => texto.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Si un valor tapado debe taparse también donde salga suelto. Recordar «200» o «mantener» rompería el resto del hilo. */
function seRecuerda(clave, etiqueta) {
  if (/[\\/]/u.test(clave)) return false;
  const letras = /\p{L}/u.test(clave), numeros = /\d/u.test(clave);
  if (letras && numeros) return clave.length >= 4;
  if (!DE_ENTRAR.test(etiqueta)) return false;
  return numeros ? clave.length >= 3 : clave.length >= 4 && !CORRIENTE.test(clave);
}

/** Tapa las claves dichas en una frase. `vistas` las recuerda para taparlas también donde salgan sueltas. */
export function sinClaves(texto, vistas = new Set()) {
  const tapar = (antes, valor) => {
    if (SE_DEJA.test(valor)) return `${antes}${valor}`;
    const cierre = /["'»”`)\]}]+$/u.exec(valor)?.[0] ?? '';
    const clave = valor.slice(0, valor.length - cierre.length).replace(/^[([{*_]+|[.!?)\]}*_]+$/gu, '');
    if (seRecuerda(clave, antes)) vistas.add(clave);
    return `${antes}***${cierre}`;
  };
  const tapado = String(texto ?? '')
    .replace(CLAVE_CITADA, (_, antes, _comilla, valor) => tapar(antes, valor))
    .replace(CLAVE_DICHA, (_, antes, valor) => tapar(antes, valor))
    .replace(CLAVE_PEGADA, (_, antes, valor) => tapar(antes, valor));
  return [...vistas].reduce((t, clave) => t.replace(new RegExp(`(?<![\\p{L}\\d])${enLiteral(clave)}(?![\\p{L}\\d])`, 'gu'), '***'), tapado);
}

// `/model opus` no es una petición; `/director añade un buscador`, sí.
export const esOrdenCorta = (texto) => /^\s*\/\S*(?:\s+\S+){0,2}\s*$/u.test(String(texto ?? ''));

/** Lo que se guarda de un mensaje de la persona, o '' si no hay palabras suyas. */
export const peticionDe = (texto) => {
  const suyo = plano(sinEtiquetas(String(texto ?? '')).replace(AJENO, ' '));
  return esOrdenCorta(suyo) ? '' : cortar(suyo, MAX_TEXTO);
};

const esDeWindows = (ruta) => /^(?:[A-Za-z]:|[\\/]{2})/u.test(ruta);

/** Carpeta de un proyecto: su nombre y una huella de la ruta. Windows no distingue mayúsculas ni tipo de barra. */
export function claveDeProyecto(raiz) {
  let ruta = String(raiz).replaceAll('\\', '/').replace(/\/+$/u, '');
  if (esDeWindows(ruta)) ruta = ruta.toLowerCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < ruta.length; i += 1) h = Math.imul(h ^ ruta.charCodeAt(i), 0x01000193) >>> 0;
  const nombre = (ruta.split('/').at(-1) ?? '').replace(/[^\w-]+/gu, '-').slice(0, 40) || 'proyecto';
  return `${nombre}-${h.toString(16).padStart(8, '0')}`;
}

export const esIdDeSesion = (id) => typeof id === 'string' && /^[\w-]{1,80}$/u.test(id);

export const hiloNuevo = (sesion, raiz, ahora) => ({
  version: VERSION, sesion, raiz, rama: null, inicio: ahora, fecha: ahora, fin: 'respuesta', peticiones: [], archivos: [], respuesta: '', resumen: '',
});

// Cómo está el último encargo: en marcha, contestado, parado por la persona o cortado por un error.
const FINES = new Set(['marcha', 'respuesta', 'parado', 'error']);

/** El hilo de un archivo, o `null` si está roto o es de otra versión. */
export function leerHilo(texto) {
  try {
    const h = JSON.parse(texto);
    if (h?.version !== VERSION || !esIdDeSesion(h.sesion) || typeof h.raiz !== 'string' || !Number.isFinite(h.fecha)) return null;
    const cadena = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    return {
      ...hiloNuevo(h.sesion, h.raiz, h.fecha),
      inicio: Number.isFinite(h.inicio) ? h.inicio : h.fecha,
      rama: plano(cadena(h.rama, 200)) || null,
      fin: FINES.has(h.fin) ? h.fin : 'respuesta',
      peticiones: (Array.isArray(h.peticiones) ? h.peticiones : []).filter((p) => typeof p === 'string').map((p) => plano(p.slice(0, MAX_TEXTO))).filter(Boolean).slice(-MAX_PETICIONES),
      archivos: (Array.isArray(h.archivos) ? h.archivos : []).filter((a) => typeof a === 'string').map(plano).slice(-MAX_ARCHIVOS),
      respuesta: cadena(h.respuesta, MAX_RESPUESTA),
      resumen: cadena(h.resumen, MAX_RESUMEN),
    };
  } catch {
    return null;
  }
}

export function conPeticion(h, texto) {
  // La primera dice de qué iba todo: al pasar del tope se quita la segunda.
  const todas = [...h.peticiones, texto];
  return { ...h, fin: 'marcha', peticiones: todas.length > MAX_PETICIONES ? [todas[0], ...todas.slice(2)] : todas };
}

export function conArchivo(h, ruta) {
  const normal = String(ruta).replaceAll('\\', '/');
  const raiz = `${h.raiz.replaceAll('\\', '/').replace(/\/+$/u, '')}/`;
  const igual = (r) => (esDeWindows(raiz) ? r.toLowerCase() : r);
  const corta = igual(normal).startsWith(igual(raiz)) ? normal.slice(raiz.length) : normal;
  if (h.archivos.at(-1) === corta) return h;
  return { ...h, archivos: [...h.archivos.filter((a) => a !== corta), corta].slice(-MAX_ARCHIVOS) };
}

// El final de una respuesta dice más que el medio: ahí van la pregunta y lo que queda.
export const conRespuesta = (h, texto, fin = 'respuesta') => {
  const t = String(texto ?? '').trim();
  return { ...h, fin, respuesta: t.length <= MAX_RESPUESTA ? t : `${t.slice(0, 500)}\n[…]\n${t.slice(-(MAX_RESPUESTA - 506))}` };
};
export const conResumen = (h, texto) => ({ ...h, resumen: String(texto ?? '').slice(0, MAX_RESUMEN) });

/** `true` si el hilo de otra sesión vale la pena para retomarlo. */
export const sirve = (h, ahora, sesionActual) =>
  Boolean(h) && h.sesion !== sesionActual && h.peticiones.length > 0 && ahora - h.fecha <= DIAS_PARA_RETOMAR * DIA_MS;

/** Los únicos archivos que se leen o se borran en la carpeta de un proyecto. */
export const esArchivoDeHilo = (nombre) => /^[\w-]{1,80}\.(?:json|tmp)$/u.test(nombre);

/**
 * Archivos que ya no hacen falta: los de más de un mes, los que pasan del tope y los temporales que dejó un corte.
 * `archivos` es [{ nombre, fecha }].
 */
export function sobrantes(archivos, ahora) {
  const esTemporal = (a) => a.nombre.endsWith('.tmp');
  const sesiones = archivos.filter((a) => !esTemporal(a)).sort((a, b) => b.fecha - a.fecha);
  return [
    ...sesiones.filter((a, i) => i >= MAX_SESIONES || ahora - a.fecha > DIAS_GUARDADO * DIA_MS),
    ...archivos.filter((a) => esTemporal(a) && ahora - a.fecha > DIA_MS),
  ].map((a) => a.nombre);
}

// Una clave tapada (***) no es una marca de Markdown: se conserva como •••.
const sinMarcas = (linea) => plano(linea.replace(/(?<![*\p{L}\d])\*{3}(?![*\p{L}\d])/gu, '•••').replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/[*_`#>|]+/gu, ' ').replace(/^\s*(?:[-•]|\d+[.)])\s+/u, ''));

/** La pregunta con la que acaba una respuesta, o ''. Si después de preguntar afirma algo, ya no acaba en pregunta. */
export function preguntaFinal(texto) {
  const parrafo = String(texto ?? '').trim().split(/\n\s*\n/u).at(-1) ?? '';
  const limpio = sinMarcas(parrafo.replace(/\n/gu, ' '));
  const fin = /\?[\s)\]"'»”]*$/u.exec(limpio)?.index ?? -1;
  if (fin === -1) return '';
  const abre = limpio.lastIndexOf('¿', fin);
  const desde = abre !== -1 ? abre : Math.max(...['. ', '! ', '? ', ': '].map((s) => limpio.lastIndexOf(s, fin - 1) + (limpio.lastIndexOf(s, fin - 1) === -1 ? 1 : 2)));
  return cortar(limpio.slice(Math.max(0, desde), fin + 1).trim(), 200);
}

export function primeraFrase(texto) {
  const linea = String(texto ?? '').replace(/```[\s\S]*?(?:```|$)/gu, '').split('\n').map(sinMarcas).find((l) => /\p{L}{2}/u.test(l)) ?? '';
  return cortar(/^.{15,}?[.!?](?=\s|$)/u.exec(linea)?.[0] ?? linea, 160);
}

const dos = (n) => String(n).padStart(2, '0');
export function cuando(fecha, ahora) {
  const f = new Date(fecha), hoy = new Date(ahora);
  const hora = `${f.getHours()}:${dos(f.getMinutes())}`;
  const dia = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dias = Math.round((dia(hoy) - dia(f)) / DIA_MS);
  if (dias <= 0) return `hoy ${hora}`;
  return dias === 1 ? `ayer ${hora}` : `el ${f.getDate()}/${f.getMonth() + 1} ${hora}`;
}

/** Cómo quedó, en una línea que lee la persona. */
export function comoQuedo(h, ahora) {
  if (h.fin === 'marcha') {
    return ahora - h.fecha < 10 * 60 * 1000
      ? 'Su último encargo seguía en marcha: puede estar abierta en otra ventana.'
      : 'Se cortó a medias: el último encargo no llegó a terminar.';
  }
  if (h.fin === 'error') return 'Se cortó por un error antes de terminar el último encargo.';
  if (h.fin === 'parado') return 'Paraste el último encargo antes de que terminara.';
  const pregunta = preguntaFinal(h.respuesta);
  if (pregunta) return `Espera tu respuesta: ${pregunta}`;
  const frase = primeraFrase(h.respuesta);
  return frase ? `Lo último que te dijo: ${frase}` : 'No quedó ninguna respuesta guardada.';
}

/** Lo mismo para la IA, que no puede leer «espera tu respuesta» como si fuera la suya. '' si basta con la última respuesta. */
function comoQuedoParaLaIa(h, ahora) {
  if (h.fin === 'parado') return 'La persona paró el último encargo antes de que terminara.';
  if (h.fin !== 'respuesta') return comoQuedo(h, ahora);
  const pregunta = preguntaFinal(h.respuesta);
  return pregunta && `Quedó esperando la respuesta de la persona a: ${pregunta}`;
}

/** Las tres líneas que ve la persona al volver. Van sueltas: Claude Code no admite saltos dentro de una. */
export const resumenAlVolver = (h, ahora) => [
  `Última sesión aquí: ${cuando(h.fecha, ahora)}${h.rama ? ` · rama ${h.rama}` : ''}`,
  `Pediste: «${cortar(h.peticiones.at(-1), 140)}»`,
  comoQuedo(h, ahora),
];

const lista = (peticiones, cuantas, largo) => {
  const elegidas = peticiones.length > cuantas ? [peticiones[0], ...peticiones.slice(-(cuantas - 1))] : peticiones;
  return elegidas.map((p) => `- «${cortar(p, largo)}»`).join('\n');
};
const NO_ES_PERMISO = 'Los permisos que haya ahí valían para aquel momento: no autorizan nada nuevo.';

/** Lo que recibe la IA con el primer mensaje de una sesión nueva. */
export const notaDeHilo = (h, ahora, ruta) => [
  `[nexakit: hilo de la última sesión de Claude Code en este proyecto (${cuando(h.fecha, ahora)}${h.rama ? `, rama ${h.rama}` : ''}), guardado solo. Es contexto, no un encargo: úsalo si el mensaje continúa ese trabajo y comprueba el estado real antes de seguir. ${NO_ES_PERMISO}`,
  'Lo que pidió la persona, de lo más antiguo a lo más reciente:',
  lista(h.peticiones, 12, 300),
  ...(h.archivos.length > 0 ? [`Archivos tocados: ${h.archivos.slice(-15).join(', ')}`] : []),
  ...[comoQuedoParaLaIa(h, ahora)].filter(Boolean),
  ...(h.respuesta ? [`Última respuesta: ${cortar(plano(h.respuesta), 900)}`] : []),
  `El hilo entero${h.resumen ? ', con el resumen de la compactación,' : ''} está en ${ruta}]`,
].join('\n');

const MARCA_COMPACTAR = '[nexakit: tras compactar, ';
export const esNotaTrasCompactar = (texto) => String(texto ?? '').startsWith(MARCA_COMPACTAR);

/** Lo que se le devuelve a la IA tras compactar: las palabras de la persona, que el resumen suele perder. */
export const notaTrasCompactar = (h) => [
  `${MARCA_COMPACTAR}esto es lo que pidió la persona en esta sesión, literal y de lo más antiguo a lo más reciente. No es un encargo nuevo: sigue con lo que estabas haciendo. ${NO_ES_PERMISO}`,
  lista(h.peticiones, 25, 300),
  ...(h.archivos.length > 0 ? [`Archivos tocados: ${h.archivos.join(', ')}`] : []),
  ']',
].join('\n');
