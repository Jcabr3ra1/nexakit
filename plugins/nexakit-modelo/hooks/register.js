import { actividadDeAgentes, actividadDeFabrica, activoDeTexto, esfuerzoDeCabecera, familia, filaDeAgente, segmentosDeBarra } from './barra.js';
import { SEPARACION, tarjeta } from './panel.js';
import { recomendarPorTexto } from './recomendar.js';

// La hora del motor; sin su reloj, la del sistema.
async function horaActual($) {
  try {
    return await $.clock.now();
  } catch {
    return Date.now();
  }
}

async function refrescar($, estado, { usage = false } = {}) {
  try {
    estado.model = await $.session.model();
    // El esfuerzo se observó en un modelo concreto: si cambió de modelo, ya no se sabe.
    if (familia(estado.model) !== familia(estado.modeloDelEsfuerzo)) estado.effort = null;
    if (usage) {
      estado.usage = await $.session.usage();
      estado.medido = await horaActual($);
    }
  } catch {
    // Medir nunca debe romper el turno.
  }
  $.ui.invalidate('ui.render');
}

const mismaRecomendacion = (a, b) => a?.model === b?.model && a?.effort === b?.effort;

const cacheVacia = () => ({ read: 0, creation: 0, input: 0, turnos: 0 });
const tokens = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

function sumarCache(estado, usage) {
  if (!usage) return;
  const c = estado.cache;
  c.read += tokens(usage.cache_read_input_tokens);
  c.creation += tokens(usage.cache_creation_input_tokens);
  c.input += tokens(usage.input_tokens);
  c.turnos += 1;
}

// Estado vivo de la fábrica (~/.nexakit/fabrica/activo.json). Solo lectura y en abierto: cualquier fallo no da
// filas. $.fs no ofrece lstat, así que un enlace simbólico no se puede distinguir aquí (el límite de 64 KiB y
// la forma del contenido sí se comprueban, y solo se pintan datos tipados, nunca texto libre).
async function activoDeLaFabrica($) {
  try {
    const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'));
    if (!home) return null;
    const ruta = `${home}/.nexakit/fabrica/activo.json`;
    if (!(await $.fs.exists(ruta))) return null;
    return activoDeTexto(await $.fs.read(ruta));
  } catch {
    return null;
  }
}

// La línea de la revisión o el encargo de este proyecto, o null.
async function lineaDeFabrica($) {
  try {
    const activo = await activoDeLaFabrica($);
    return activo && actividadDeFabrica(activo, await $.session.cwd(), await $.clock.now());
  } catch {
    // Es un dato de cortesía: sin él la barra se dibuja igual.
    return null;
  }
}

// Lo que está en marcha, en una línea por cosa: los agentes que Claude Code no lista y la fábrica de este proyecto.
async function actividad($) {
  const lineas = [];
  try {
    lineas.push(actividadDeAgentes(await $.agent.list()));
  } catch {
    // Sin lista de agentes, se enseña lo demás.
  }
  lineas.push(await lineaDeFabrica($));
  return lineas.filter(Boolean);
}

const CADA_MS = 2000;

// Un solo reloj mientras la barra se ve. Con algo en marcha la redibuja, y así desaparece al terminar; con la sesión
// quieta mira si empezó un encargo o una revisión, que nada más anunciaría, y sin novedades no redibuja.
function vigilar($, reloj, visible, hayActividad = false) {
  reloj.hayActividad = hayActividad;
  try {
    if (visible) {
      reloj.cada ??= $.clock.every(CADA_MS, async () => {
        // La barra pudo cerrarse mientras se leía.
        if ((reloj.hayActividad || (await lineaDeFabrica($))) && reloj.cada) $.ui.invalidate('ui.render');
      });
    } else {
      reloj.cada?.cancel();
      reloj.cada = null;
    }
  } catch {
    // Sin reloj se redibuja con el siguiente paso.
  }
}

// Estado inicial de la barra; session.end vuelve a él.
const estadoInicial = () => ({ model: null, effort: null, modeloDelEsfuerzo: null, huboPaso: false, cabecera: null, recommendation: null, enviada: null, usage: null, medido: null, cache: cacheVacia() });

// Una barra sobre el prompt con modelo, esfuerzo, caché, contexto y límites, y debajo lo que esté en marcha. Solo informa: nunca
// cambia el modelo ni el esfuerzo de la sesión, no veta subagentes y no empuja a delegar ni a bajar de modelo;
// como mucho propone subir cuando el mensaje lo pide (un fallo difícil, un diseño).
export function register(on) {
  const estado = estadoInicial();
  const reloj = { cada: null, hayActividad: false };

  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'nexakit_recomendacion',
      description: 'Registra una recomendación de modelo y esfuerzo para mostrarla, sin cambiar la sesión.',
      inputSchema: {
        type: 'object',
        properties: { model: { type: 'string' }, effort: { type: 'string' }, reason: { type: 'string' } },
        required: ['model', 'effort', 'reason'],
        additionalProperties: false,
      },
    });
    await refrescar($, estado, { usage: true });
    return next(e);
  });

  on('tool.call', { tool: 'mcp__nexakit-modelo__nexakit_recomendacion' }, async ($, e) => {
    estado.recommendation = { model: e.model, effort: e.effort, reason: e.reason };
    estado.enviada = estado.recommendation;
    await refrescar($, estado);
    return { result: 'Recomendación mostrada; no se cambió el modelo ni el esfuerzo.' };
  });

  // Mientras se escribe: la recomendación aparece antes de pulsar Enter, cuando todavía se puede cambiar
  // de modelo. Parte de la del último mensaje enviado, para que «ok, dale» la conserve.
  on('prompt.edit', async ($, e, next) => {
    const r = await next(e);
    try {
      const nueva = recomendarPorTexto(r?.text ?? '', estado.enviada);
      if (!mismaRecomendacion(nueva, estado.recommendation)) {
        estado.recommendation = nueva;
        $.ui.invalidate('ui.render');
      }
    } catch {
      // Recomendar nunca debe estorbar la escritura.
    }
    return r;
  });

  on('prompt.submit', async ($, e, next) => {
    estado.recommendation = recomendarPorTexto(e.text, estado.enviada);
    estado.enviada = estado.recommendation;
    $.ui.invalidate('ui.render');
    return next(e);
  });

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId) {
      // El último esfuerzo visto se conserva entre turnos; el siguiente paso lo corrige si cambió.
      estado.huboPaso = true;
      estado.model = e.model;
      estado.effort = e.effort ?? null;
      estado.modeloDelEsfuerzo = e.model;
      $.ui.invalidate('ui.render');
    }
    return yield* next(e);
  });

  on('turn.complete', async ($, e, next) => {
    const r = await next(e);
    if (!e.agentId) {
      // Solo la sesión principal: cada subagente tiene su propia caché y no toca la de la sesión.
      sumarCache(estado, r?.usage);
      await refrescar($, estado, { usage: true });
    }
    return r;
  });

  // Solo se lee: la cabecera queda como la pinta Claude Code. Desde el primer paso manda el esfuerzo que lleva cada paso.
  on('ui.render', { component: 'Welcome' }, async ($, e, next) => {
    const texto = e.props?.model;
    // Cambia al abrir y si se elige otro modelo antes del primer mensaje: el modelo y el esfuerzo se renuevan juntos.
    if (texto && texto !== estado.cabecera && !estado.huboPaso && e.props.isLive !== false) {
      estado.cabecera = texto;
      const visto = esfuerzoDeCabecera(texto);
      estado.effort = visto?.effort ?? null;
      estado.modeloDelEsfuerzo = visto?.model ?? null;
      await refrescar($, estado);
    }
    return next(e);
  });

  // La lista de agentes de Claude Code, con su modelo y sus tokens en la misma fila en vez de repetirlos arriba.
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const p = e.props;
    // Los compañeros de equipo, las filas ocultas y las que la persona ya personalizó se dejan como están.
    if (!p || e.surface !== 'terminal' || p.kind !== 'local_agent' || p.isHidden || p.body !== undefined) return next(e);
    const { Text } = $.ui.resolve(e);
    return h(Text, { wrap: 'truncate-end' }, ...filaDeAgente(p, p.columns).map((s, i) => h(Text, { key: String(i), dimColor: s.dim, bold: s.bold }, s.text)));
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Al abrir la conversación de un agente, el modelo y el contexto de la sesión principal confundirían.
    if (e.props?.hasSurvey || e.props?.view?.agentId || !estado.model) {
      vigilar($, reloj, false);
      return next(e);
    }
    const { Box, Text } = $.ui.resolve(e);
    const linea = (partes, clave) => h(Text, { key: clave, wrap: 'truncate-end' },
      ...partes.map((s, i) => h(Text, { key: String(i), color: s.color, backgroundColor: s.bg, dimColor: s.dim, bold: s.bold, mono: s.mono }, s.text)));
    const enMarcha = await actividad($);
    // Sin modelo, la sesión se cerró mientras se leía el estado.
    vigilar($, reloj, Boolean(estado.model), enMarcha.length > 0);
    const columnas = e.props?.bodyColumns;
    const ahora = await horaActual($);
    const extremos = ({ izquierda, derecha }, clave) => h(Box, { key: clave, justifyContent: 'space-between', columnGap: 2 },
      linea(izquierda, 'izquierda'), ...(derecha.length ? [linea(derecha, 'derecha')] : []));
    const lineasEnMarcha = enMarcha.map((l, i) => linea(l, `actividad-${i}`));
    // Fuera de la terminal la letra no es de ancho fijo y las columnas no cuadrarían: allí sigue la línea.
    // Sin pantalla completa, `maxRows` es el alto de la terminal entera: la tarjeta cuenta como mucho con la mitad.
    const filas = Math.min(e.props?.maxRows ?? Infinity, Math.floor((e.viewport?.rows ?? Infinity) / 2));
    const t = e.surface === 'terminal' ? tarjeta({ ...estado, columnas, filas, ahora }) : null;
    if (!t) return h(Box, { flexDirection: 'column' }, extremos(segmentosDeBarra({ ...estado, columnas, ahora }), 'principal'), ...lineasEnMarcha);
    return h(Box, { flexDirection: 'column', width: columnas, borderStyle: 'round', borderColor: t.borde, paddingX: 1 },
      extremos(t.cabecera, 'principal'),
      h(Box, { key: 'medidas', columnGap: SEPARACION }, ...t.medidas.map(({ titulo, valor, barra, nota, celdas }, i) =>
        h(Box, { key: `medida-${i}`, flexDirection: 'column', width: celdas, flexShrink: 0 },
          extremos({ izquierda: [titulo], derecha: [valor] }, 'titulo'),
          linea(barra, 'barra'),
          ...(t.conNotas ? [linea([nota ?? { text: ' ' }], 'nota')] : [])))),
      ...lineasEnMarcha);
  });

  on('session.end', async ($, e, next) => {
    // El proceso sigue con otra conversación y nadie vuelve a decir el modelo: se conserva y se mide de nuevo lo demás.
    if (e.reason === 'clear' || e.reason === 'resume') {
      Object.assign(estado, { recommendation: null, enviada: null, usage: null, medido: null, cache: cacheVacia() });
      const r = await next(e);
      await refrescar($, estado, { usage: true });
      return r;
    }
    vigilar($, reloj, false);
    Object.assign(estado, estadoInicial());
    return next(e);
  });
}
