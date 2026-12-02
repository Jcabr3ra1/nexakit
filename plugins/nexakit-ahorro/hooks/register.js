import { compactarSalida } from './compactar.js';

const COMPLETA = /(^|\s)NEXAKIT_SALIDA=completa(\s|$)/u;

// Guarda la salida entera fuera del contexto para poder consultarla con grep o tail si hace falta.
async function guardar($, texto) {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'));
  if (!home) return null;
  const ruta = `${home}/.nexakit/salidas/${await $.clock.now()}-${Math.random().toString(36).slice(2, 8)}.log`;
  await $.fs.write(ruta, texto);
  return ruta;
}

const contarLineas = (texto) => (texto === '' ? 0 : texto.split('\n').length);

const RETENCION_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_LINEAS = 5000;

// Registra solo cifras del recorte (nunca el contenido ni el comando) para poder medir el ahorro.
// El motor no ofrece añadir al final: se lee el registro, se conservan los últimos 90 días y como máximo 5000
// líneas, y se reescribe con la línea nueva.
async function registrar($, antes, despues) {
  try {
    const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'));
    if (!home) return;
    const ruta = `${home}/.nexakit/ahorro.jsonl`;
    let previo = '';
    try {
      if (await $.fs.exists(ruta)) previo = await $.fs.read(ruta);
    } catch {
      previo = '';
    }
    const ahora = await $.clock.now();
    const vigentes = previo.split('\n').filter((l) => {
      try {
        const f = JSON.parse(l)?.fecha;
        return Number.isFinite(f) && f >= ahora - RETENCION_MS;
      } catch {
        return false;
      }
    });
    previo = vigentes.slice(-(MAX_LINEAS - 1)).map((l) => `${l}\n`).join('');
    const linea = JSON.stringify({
      fecha: ahora,
      antes: antes.length,
      despues: despues.length,
      lineasAntes: contarLineas(antes),
      lineasDespues: contarLineas(despues),
    });
    await $.fs.write(ruta, `${previo}${linea}\n`);
  } catch {
    // Un fallo al registrar nunca debe romper el recorte.
  }
}

// El recorte es opcional y está apagado por defecto: solo actúa con `{ "ahorro": true }` en
// ~/.nexakit/preferencias.json (lo escribe `nexakit ahorro --activar`). Sin HOME o sin poder leerlo, no recorta.
async function ahorroActivo($) {
  try {
    const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'));
    if (!home) return false;
    const ruta = `${home}/.nexakit/preferencias.json`;
    if (!(await $.fs.exists(ruta))) return false;
    const texto = await $.fs.read(ruta);
    if (typeof texto !== 'string' || texto.length > 16 * 1024) return false;
    return JSON.parse(texto)?.ahorro === true;
  } catch {
    return false;
  }
}

export function register(on) {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const r = await next(e);
    const salida = r?.result;
    if (!salida || typeof salida.stdout !== 'string' || salida.isImage || salida.backgroundTaskId) return r;
    if (COMPLETA.test(e.command ?? '')) return r;
    const unida = salida.stderr ? `${salida.stdout}\n${salida.stderr}` : salida.stdout;
    if (compactarSalida(unida).omitidas === 0) return r;
    if (!(await ahorroActivo($))) return r;
    let ruta = null;
    try {
      ruta = await guardar($, unida);
    } catch {
      // Sin copia en disco igual se recorta; el aviso explica cómo pedirla completa.
    }
    const { texto } = compactarSalida(unida, { ruta });
    await registrar($, unida, texto);
    // Sin `ref` ni `text`, el motor vuelve a presentar al modelo el resultado recortado.
    return { result: { ...salida, stdout: texto, stderr: '' }, ...(r.context ? { context: r.context } : {}), ...(r.isError ? { isError: r.isError } : {}) };
  });
}
