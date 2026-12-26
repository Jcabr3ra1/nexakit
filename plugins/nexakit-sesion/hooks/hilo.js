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
const AJENO = /\n\n\[nexakit: [\s\S]*$|<(pasted_content|system-reminder|task-notification|agent-message|teammate-message)\b[\s\S]*?<\/\1[^<>]*>|```[\s\S]*?(?:```|$)/gu;
const plano = (texto) => String(texto ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim();
const cortar = (texto, max) => (texto.length <= max ? texto : `${texto.slice(0, max - 1).trimEnd()}…`);

// `$.session.redact` conoce las claves de los servicios; una contraseña escrita en una frase, no siempre.
const CLAVE_DICHA = /((?:contrase[ñn]a|password|passwd|clave|pin|token|secret[oa]?)(?:\s+(?:es|is)\s*:?|\s*[:=])\s*["'«`]?)([^\s,;"'»`]+)/giu;

/** Tapa las claves dichas en una frase. `vistas` las recuerda para taparlas también donde salgan sueltas. */
export function sinClaves(texto, vistas = new Set()) {
  const tapado = String(texto ?? '').replace(CLAVE_DICHA, (_, antes, valor) => {
    // «La clave es importante»: solo se recuerda lo que no parece una palabra.
    const clave = valor.replace(/[.!?)]+$/u, '');
    if (clave.length >= 4 && /[^\p{L}]/u.test(clave)) vistas.add(clave);
    return `${antes}***`;
  });
  return [...vistas].reduce((t, clave) => t.replaceAll(clave, '***'), tapado);
}

/** Lo que se guarda de un mensaje de la persona, o '' si no hay palabras suyas. */
export const peticionDe = (texto) => {
  const suyo = plano(String(texto ?? '').replace(AJENO, ' '));
  // `/model opus` no es una petición; `/director añade un buscador`, sí.
  return /^\/\S*(?:\s+\S+){0,2}$/u.test(suyo) ? '' : cortar(suyo, MAX_TEXTO);
};

/** Carpeta de un proyecto: su nombre y una huella de la ruta. Windows no distingue mayúsculas ni tipo de barra. */
export function claveDeProyecto(raiz) {
  let ruta = String(raiz).replaceAll('\\', '/').replace(/\/+$/u, '');
  if (/^(?:[A-Za-z]:|\/\/)/u.test(ruta)) ruta = ruta.toLowerCase();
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
      rama: cadena(h.rama, 200) || null,
      fin: FINES.has(h.fin) ? h.fin : 'respuesta',
      peticiones: (Array.isArray(h.peticiones) ? h.peticiones : []).filter((p) => typeof p === 'string' && p).map((p) => p.slice(0, MAX_TEXTO)).slice(-MAX_PETICIONES),
      archivos: (Array.isArray(h.archivos) ? h.archivos : []).filter((a) => typeof a === 'string').slice(-MAX_ARCHIVOS),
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
  const corta = normal.toLowerCase().startsWith(raiz.toLowerCase()) ? normal.slice(raiz.length) : normal;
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

const barras = (ruta) => String(ruta).replaceAll('\\', '/').replace(/\/+$/u, '');

/**
 * Carpetas donde buscar el hilo: la del proyecto y, por si la sesión anterior se abrió más arriba, las dos de encima.
 * Nunca la carpeta personal ni la raíz del disco.
 */
export function carpetasDelHilo(raiz, home) {
  const salida = [barras(raiz)];
  const tope = barras(home).toLowerCase();
  for (let i = 0; i < 2; i += 1) {
    const arriba = salida.at(-1).split('/').slice(0, -1).join('/');
    if (!arriba.includes('/') || arriba.toLowerCase() === tope || tope.startsWith(`${arriba.toLowerCase()}/`)) break;
    salida.push(arriba);
  }
  return salida;
}

/** Un hilo de una carpeta de más arriba solo cuenta si tocó este proyecto. */
export function tocaEsteProyecto(h, raiz) {
  if (claveDeProyecto(h.raiz) === claveDeProyecto(raiz)) return true;
  const dentro = `${barras(raiz).slice(barras(h.raiz).length + 1)}/`.toLowerCase();
  return h.archivos.some((a) => a.toLowerCase().startsWith(dentro));
}

/** Archivos que ya no hacen falta: los de más de un mes y los que pasan del tope. `archivos` es [{ nombre, fecha }]. */
export const sobrantes = (archivos, ahora) =>
  [...archivos].sort((a, b) => b.fecha - a.fecha).filter((a, i) => i >= MAX_SESIONES || ahora - a.fecha > DIAS_GUARDADO * DIA_MS).map((a) => a.nombre);

const sinMarcas = (linea) => plano(linea.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/[*_`#>|]+/gu, ' ').replace(/^\s*(?:[-•]|\d+[.)])\s+/u, ''));

/** La pregunta con la que acaba una respuesta, o ''. */
export function preguntaFinal(texto) {
  const parrafo = String(texto ?? '').trim().split(/\n\s*\n/u).at(-1) ?? '';
  const limpio = sinMarcas(parrafo.replace(/\n/gu, ' '));
  const fin = limpio.lastIndexOf('?');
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

/** Cómo quedó, en una línea. */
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
  comoQuedo(h, ahora),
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
