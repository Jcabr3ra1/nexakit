// Guarda el hilo de la sesión (hilo.js) con el disco de Claude Code. Todo pasa por una cola: las escrituras no se pisan y
// el turno no las espera. Un fallo aquí nunca llega a la sesión.
import {
  carpetasDelHilo, claveDeProyecto, conArchivo, conPeticion, conRespuesta, conResumen, esIdDeSesion, esNotaTrasCompactar, hiloNuevo,
  leerHilo, MAX_BYTES_HILO, notaDeHilo, notaTrasCompactar, peticionDe, resumenAlVolver, sinClaves, sirve, sobrantes, tocaEsteProyecto,
} from './hilo.js';

const MAX_REDACT = 100_000;
const FIN_DE = { answer: 'respuesta', refusal: 'respuesta', aborted: 'parado', error: 'error' };

let cola = Promise.resolve();
let raiz = null; // Sin raíz no se guarda: sesión sin persona, o desactivado.
let casa = '';
let hilo = null;
let pendiente = null;
const claves = new Set(); // Las que se dijeron en esta sesión, solo en memoria.

const encolar = (tarea) => (cola = cola.then(tarea).catch(() => {}));
const carpeta = (r) => `${casa}/.nexakit/hilo/${claveDeProyecto(r)}`;

async function leer($, ruta) {
  try {
    const { size } = await $.fs.stat(ruta);
    return size > MAX_BYTES_HILO ? null : leerHilo(await $.fs.read(ruta));
  } catch {
    return null;
  }
}

/** Archivos de una carpeta, primero el más reciente. */
async function listar($, dir) {
  try {
    const archivos = (await $.fs.list(dir)).filter((a) => a.kind === 'file');
    return archivos.map((a) => ({ nombre: a.name, fecha: a.mtimeMs })).sort((a, b) => b.fecha - a.fecha);
  } catch {
    return [];
  }
}

/** Carga el hilo de esta sesión. `/clear` cambia de sesión sin avisar: se mira cada vez. */
async function situar($) {
  const id = await $.session.id();
  if (hilo?.sesion === id) return;
  hilo = null;
  if (!esIdDeSesion(id)) throw new Error('sesión sin id');
  hilo = (await leer($, `${carpeta(raiz)}/${id}.json`)) ?? hiloNuevo(id, raiz, await $.clock.now());
}

async function buscarAnterior($, ahora) {
  for (const r of carpetasDelHilo(raiz, casa)) {
    const recientes = (await listar($, carpeta(r))).filter((a) => a.nombre.endsWith('.json')).slice(0, 5);
    for (const { nombre } of recientes) {
      const ruta = `${carpeta(r)}/${nombre}`;
      const h = await leer($, ruta);
      if (sirve(h, ahora, hilo.sesion) && tocaEsteProyecto(h, raiz)) return { h, ruta };
    }
  }
  return null;
}

async function ramaActual($) {
  try {
    const r = await $.process.run(['git', 'branch', '--show-current'], { cwd: await $.session.cwd(), timeoutMs: 5000 });
    return r.exitCode === 0 ? r.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

async function guardar($, siguiente) {
  hilo = { ...siguiente, fecha: await $.clock.now() };
  if (hilo.peticiones.length === 0) return;
  const temporal = `${carpeta(raiz)}/${hilo.sesion}.tmp`;
  await $.fs.write(temporal, `${JSON.stringify(hilo)}\n`);
  await $.fs.rename(temporal, `${carpeta(raiz)}/${hilo.sesion}.json`);
}

// Las claves se tapan antes de cortar el texto: una clave a medias ya no se reconoce.
async function tapar($, texto) {
  return sinClaves(await $.session.redact(String(texto ?? '').slice(0, MAX_REDACT)), claves);
}

/** Al abrir la sesión: busca la anterior, se la enseña a la persona y quita lo viejo. */
export function abrirHilo($, home) {
  return encolar(async () => {
    casa = home.replaceAll('\\', '/').replace(/\/+$/u, '');
    raiz = (await $.session.repo())?.root ?? (await $.session.root());
    await situar($);
    const ahora = await $.clock.now();
    // Con peticiones, es una sesión retomada: ya tiene su propia conversación.
    const anterior = hilo.peticiones.length > 0 ? null : await buscarAnterior($, ahora);
    if (anterior) {
      pendiente = { sesion: hilo.sesion, nota: notaDeHilo(anterior.h, ahora, anterior.ruta) };
      for (const linea of resumenAlVolver(anterior.h, ahora)) $.ui.log(linea);
    }
    for (const nombre of sobrantes(await listar($, carpeta(raiz)), ahora)) {
      try {
        await $.fs.remove(`${carpeta(raiz)}/${nombre}`);
      } catch {
        // Otra sesión pudo quitarlo antes.
      }
    }
  });
}

/** Apunta lo que pide la persona y devuelve, una sola vez, la nota de la sesión anterior. */
export async function apuntarPeticion($, texto) {
  await cola;
  if (raiz === null) return null;
  const nota = pendiente !== null && pendiente.sesion === (await $.session.id()) ? pendiente.nota : null;
  pendiente = null;
  void encolar(async () => {
    const peticion = peticionDe(await tapar($, texto));
    await situar($);
    if (peticion) await guardar($, { ...conPeticion(hilo, peticion), rama: await ramaActual($) });
  });
  return nota;
}

export function apuntarArchivo($, ruta) {
  if (raiz === null) return;
  void encolar(async () => {
    await situar($);
    const siguiente = conArchivo(hilo, ruta);
    if (siguiente !== hilo) await guardar($, siguiente);
  });
}

export function apuntarFinal($, { reason, answer }) {
  if (raiz === null) return;
  void encolar(async () => {
    await situar($);
    await guardar($, { ...conRespuesta(hilo, await tapar($, answer), FIN_DE[reason]), rama: await ramaActual($) });
  });
}

/** Mete tras el resumen lo que pidió la persona. `definitivo` es falso si la compactación solo se prepara. */
export async function devolverPeticiones($, r, definitivo) {
  await cola;
  const mensajes = r.messages.filter((m) => !esNotaTrasCompactar(m.text));
  if (raiz === null || hilo === null || hilo.peticiones.length === 0 || mensajes.length === 0) return r;
  if (definitivo) {
    void encolar(async () => {
      await guardar($, conResumen(hilo, await tapar($, mensajes[0].text)));
    });
  }
  return { ...r, messages: [mensajes[0], { role: 'user', text: notaTrasCompactar(hilo), toolUses: [] }, ...mensajes.slice(1)] };
}

export const hiloGuardado = () => cola;
