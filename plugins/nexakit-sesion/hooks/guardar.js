// Guarda el hilo de la sesión (hilo.js) con el disco de Claude Code. Todo pasa por una cola: las escrituras no se pisan y
// el turno no las espera. Un fallo aquí nunca llega a la sesión.
import {
  claveDeProyecto, conArchivo, conPeticion, conRespuesta, conResumen, esArchivoDeHilo, esIdDeSesion, esNotaTrasCompactar, hiloNuevo,
  leerHilo, MAX_BYTES_HILO, notaDeHilo, notaTrasCompactar, peticionDe, resumenAlVolver, sinClaves, sirve, sobrantes,
} from './hilo.js';

const MAX_REDACT = 100_000;
const FIN_DE = { answer: 'respuesta', refusal: 'respuesta', aborted: 'parado', error: 'error' };

let cola = Promise.resolve();
let abierto = false; // Sin abrir no se guarda: sesión sin persona, o desactivado.
let raiz = '';
let casa = '';
let hilo = null;
let escrito = false; // Si el hilo de esta sesión está en el disco.
let pendiente = null;
const claves = new Set(); // Las que se dijeron en esta sesión, solo en memoria.

/** Sesión y proyecto de ahora mismo. Se pide al llegar cada cosa: en la cola, la persona ya pudo cambiar de uno u otro. */
async function dondeEstoy($) {
  try {
    return { id: await $.session.id(), aqui: (await $.session.repo())?.root ?? (await $.session.root()) };
  } catch {
    return null;
  }
}

const encolar = (tarea) => (cola = cola.then(tarea).catch(() => {}));
const BASE = () => `${casa}/.nexakit/hilo`;
const carpeta = (r) => `${BASE()}/${claveDeProyecto(r)}`;
const archivo = () => `${carpeta(raiz)}/${hilo.sesion}.json`;

async function leer($, ruta) {
  try {
    const { size, isLink } = await $.fs.stat(ruta);
    return isLink || size > MAX_BYTES_HILO ? null : leerHilo(await $.fs.read(ruta));
  } catch {
    return null;
  }
}

async function abrirPropio($, ruta) {
  const { size, isLink } = await $.fs.stat(ruta);
  if (isLink) throw new Error('archivo enlazado');
  return size > MAX_BYTES_HILO ? null : leerHilo(await $.fs.read(ruta));
}

/** `true` si alguna carpeta del hilo es un enlace: ni se escribe ni se borra a través de él. */
async function enlazada($, dir) {
  for (const ruta of [`${casa}/.nexakit`, BASE(), dir]) {
    const s = await $.fs.stat(ruta).catch(() => null);
    if (s?.isLink) return true;
  }
  return false;
}

/** Los hilos de una carpeta, primero el más reciente. */
async function listar($, dir) {
  try {
    if (await enlazada($, dir)) return [];
    const archivos = (await $.fs.list(dir)).filter((a) => a.kind === 'file' && esArchivoDeHilo(a.name));
    return archivos.map((a) => ({ nombre: a.name, fecha: a.mtimeMs })).sort((a, b) => b.fecha - a.fecha);
  } catch {
    return [];
  }
}

/**
 * Carga el hilo de una sesión en un proyecto (`dondeEstoy`). `/clear`, `/resume` y `/cd` cambian una u otro sin avisar, y la persona puede
 * borrar lo guardado con la sesión abierta: se mira cada vez.
 */
async function situar($, donde) {
  const { id, aqui } = await donde;
  if (hilo?.sesion === id && claveDeProyecto(aqui) === claveDeProyecto(raiz)) {
    if (!escrito || (await $.fs.exists(archivo()))) return;
    escrito = false;
    hilo = hiloNuevo(id, raiz, await $.clock.now());
    return;
  }
  hilo = null;
  escrito = false;
  if (!esIdDeSesion(id)) throw new Error('sesión sin id');
  if (await enlazada($, carpeta(aqui))) throw new Error('carpeta enlazada');
  raiz = aqui;
  const ruta = `${carpeta(raiz)}/${id}.json`;
  // Si está pero no se deja leer (ocupado, sin permiso), esto falla y no se pisa; roto, sí se sustituye.
  const guardado = (await $.fs.exists(ruta)) ? await abrirPropio($, ruta) : null;
  hilo = guardado ?? hiloNuevo(id, raiz, await $.clock.now());
  escrito = guardado !== null;
}

async function buscarAnterior($, ahora) {
  for (const { nombre } of (await listar($, carpeta(raiz))).filter((a) => a.nombre.endsWith('.json'))) {
    const ruta = `${carpeta(raiz)}/${nombre}`;
    const h = await leer($, ruta);
    if (sirve(h, ahora, hilo.sesion)) return { h, ruta };
  }
  return null;
}

async function ramaActual($) {
  try {
    const r = await $.process.run(['git', 'branch', '--show-current'], { cwd: await $.session.cwd(), timeoutMs: 5000 });
    return r.exitCode === 0 ? (await tapar($, r.stdout.trim())) || null : null;
  } catch {
    return null;
  }
}

async function guardar($, siguiente) {
  hilo = { ...siguiente, fecha: await $.clock.now() };
  if (hilo.peticiones.length === 0) return;
  const temporal = `${carpeta(raiz)}/${hilo.sesion}.tmp`;
  // Uno que quedó de un corte estorba, y crear el archivo (versión 0) no sigue enlaces.
  await $.fs.remove(temporal).catch(() => {});
  const { isSet } = await $.fs.write(temporal, `${JSON.stringify(hilo)}\n`, { ifVersion: 0 });
  if (!isSet) return;
  await $.fs.rename(temporal, archivo());
  escrito = true;
}

// Las claves se tapan antes de cortar el texto: una clave a medias ya no se reconoce.
async function tapar($, texto) {
  const t = String(texto ?? '');
  // De un texto enorme se guardan el principio y el final.
  const corto = t.length <= MAX_REDACT ? t : `${t.slice(0, MAX_REDACT / 2 - 1)}\n${t.slice(-MAX_REDACT / 2)}`;
  return sinClaves(await $.session.redact(corto), claves);
}

/** Un texto listo para enseñarlo fuera de la conversación; '' si no se pudo revisar. */
export async function sinClavesDichas($, texto) {
  try {
    return await tapar($, texto);
  } catch {
    return '';
  }
}

/** Quita lo viejo de todos los proyectos, también de los que no se vuelven a abrir. */
async function limpiar($, ahora) {
  if (await enlazada($, BASE())) return;
  for (const { name, isLink } of await $.fs.list(BASE()).catch(() => [])) {
    if (isLink) continue;
    const dir = `${BASE()}/${name}`;
    // Otra sesión pudo quitarlo antes.
    for (const nombre of sobrantes(await listar($, dir), ahora)) if (nombre !== `${hilo?.sesion}.json`) await $.fs.remove(`${dir}/${nombre}`).catch(() => {});
  }
}

/** Al abrir la sesión: busca la anterior, se la enseña a la persona y quita lo viejo. */
export function abrirHilo($, home) {
  const donde = dondeEstoy($);
  return encolar(async () => {
    casa = home.replaceAll('\\', '/').replace(/\/+$/u, '');
    abierto = true;
    await situar($, donde);
    const ahora = await $.clock.now();
    // Con peticiones, es una sesión retomada: ya tiene su propia conversación.
    const anterior = hilo.peticiones.length > 0 ? null : await buscarAnterior($, ahora);
    if (anterior) {
      pendiente = { sesion: hilo.sesion, raiz, nota: notaDeHilo(anterior.h, ahora, anterior.ruta) };
      for (const linea of resumenAlVolver(anterior.h, ahora)) $.ui.log(linea);
    }
    await limpiar($, ahora);
  });
}

/** Apunta lo que pide la persona y devuelve, una sola vez, la nota de la sesión anterior. */
export async function apuntarPeticion($, texto) {
  if (!abierto) return null;
  // Lo pendiente es de la sesión y del proyecto en que se abrió.
  const donde = dondeEstoy($);
  await encolar(() => situar($, donde));
  const nota = pendiente !== null && hilo !== null && pendiente.sesion === hilo.sesion && pendiente.raiz === raiz ? pendiente.nota : null;
  pendiente = null;
  void encolar(async () => {
    await situar($, donde);
    const peticion = peticionDe(await tapar($, texto));
    if (peticion) await guardar($, { ...conPeticion(hilo, peticion), rama: await ramaActual($) });
  });
  return nota;
}

export function apuntarArchivo($, ruta) {
  if (!abierto) return;
  const donde = dondeEstoy($);
  void encolar(async () => {
    await situar($, donde);
    const siguiente = conArchivo(hilo, await tapar($, ruta));
    if (siguiente !== hilo) await guardar($, siguiente);
  });
}

export function apuntarFinal($, { reason, answer }) {
  if (!abierto) return;
  const donde = dondeEstoy($);
  void encolar(async () => {
    await situar($, donde);
    await guardar($, { ...conRespuesta(hilo, await sinClavesDichas($, answer), FIN_DE[reason]), rama: await ramaActual($) });
  });
}

/** Mete tras el resumen lo que pidió la persona. `definitivo` es falso si la compactación solo se prepara. */
export async function devolverPeticiones($, r, definitivo) {
  const mensajes = r.messages.filter((m) => !esNotaTrasCompactar(m.text));
  if (!abierto || mensajes.length === 0) return r;
  const donde = dondeEstoy($);
  const nota = await encolar(async () => {
    await situar($, donde);
    return hilo.peticiones.length > 0 ? notaTrasCompactar(hilo) : null;
  });
  if (!nota) return r;
  if (definitivo) {
    void encolar(async () => {
      await situar($, donde);
      await guardar($, conResumen(hilo, await tapar($, mensajes[0].text)));
    });
  }
  return { ...r, messages: [mensajes[0], { role: 'user', text: nota, toolUses: [] }, ...mensajes.slice(1)] };
}

export const hiloGuardado = () => cola;
