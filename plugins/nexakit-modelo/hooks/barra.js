// Contenido de la barra sobre el prompt: datos puros (texto y color por tramo) para poder probarlos.
import { decidir } from './decidir.js';
import { UMBRAL_AVISO, UMBRAL_URGENTE } from './umbrales.js';

const FAMILIA = /(haiku|sonnet|opus|fable)(?:-(\d+)-(\d+))?/iu;
const esNumero = (v) => typeof v === 'number' && Number.isFinite(v);
const mayuscula = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

export function familia(model) {
  return model?.match(FAMILIA)?.[1]?.toLowerCase() ?? model;
}

export function nombreModelo(model) {
  if (!model) return 'modelo ?';
  const m = model.match(FAMILIA);
  if (!m) return model;
  return m[2] ? `${mayuscula(m[1])} ${m[2]}.${m[3]}` : mayuscula(m[1]);
}

// Lo que falta por llenar: más tenue que el texto atenuado, para que resalte lo usado.
const APAGADO = 'subtle';

// Una línea fina que se llena por medias celdas.
export function medidor(percent, color, celdas = 10) {
  const medias = Math.min(celdas * 2, Math.max(0, Math.ceil((percent / 100) * celdas * 2)));
  const usado = '━'.repeat(Math.floor(medias / 2)) + (medias % 2 ? '╸' : '');
  return [{ text: usado, color, mono: true }, { text: '─'.repeat(celdas - usado.length), color: APAGADO, mono: true }].filter((t) => t.text);
}

// Texto sobre fondo de color, con medios bloques en los bordes: no necesita una fuente especial.
export const pastilla = (texto, color) => [
  { text: '▐', color, mono: true }, { text: texto, color: 'inverseText', bg: color, bold: true }, { text: '▌', color, mono: true },
];

const ESFUERZOS = ['low', 'medium', 'high', 'xhigh', 'max'];
const ESCALONES = '▁▂▄▆█';

// El esfuerzo como las barras de cobertura de un móvil. Uno que no se conoce no se dibuja: solo se escribe.
export function senal(effort, color) {
  const nivel = ESFUERZOS.indexOf(String(effort).toLowerCase()) + 1;
  if (nivel === 0) return [];
  return [{ text: ESCALONES.slice(0, nivel), color, mono: true }, { text: ESCALONES.slice(nivel), color: APAGADO, mono: true }].filter((t) => t.text);
}

export function tono(percent) {
  if (percent >= UMBRAL_URGENTE) return 'error';
  if (percent >= UMBRAL_AVISO) return 'warning';
  return 'success';
}

// Acierto de caché acumulado: lo leído de la caché frente a todo lo que entró. null hasta tener dos
// turnos, porque el primero siempre escribe la caché entera.
export function aciertoDeCache(cache) {
  if (!cache || cache.turnos < 2) return null;
  const total = cache.read + cache.creation + cache.input;
  return total > 0 ? (cache.read / total) * 100 : null;
}

export const tonoCache = (p) => (p >= 80 ? 'success' : p >= 50 ? 'warning' : 'error');

const cuenta = (v) => (esNumero(v) && v > 0 ? v : 0);

export function formatoTokens(n) {
  if (!esNumero(n) || n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace('.', ',')}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace('.', ',')}M`;
}

// Tokens nuevos de un agente: entrada nueva, escritura en caché y salida, de cada modelo que le contestó. Es lo que pesa en
// la cuota; el total con la lectura de caché puede ser de millones y asusta sin costar lo mismo.
export const tokensNuevos = (usos) => (Array.isArray(usos) ? usos : [])
  .reduce((n, u) => n + cuenta(u?.input_tokens) + cuenta(u?.cache_creation_input_tokens) + cuenta(u?.output_tokens), 0);

// La decisión (mantener o subir modelo o esfuerzo) la toma decidir.js; aquí solo se pinta. Nunca se propone bajar
// ni delegar: la barra es informativa.
export function sugerencia(estado) {
  const d = decidir(estado);
  if (!d) return null;
  if (d.accion === 'mantener') return [{ text: ' ✓', color: 'success' }];
  return [{ text: '  ' }, ...pastilla(`→ ${d.texto}`, 'suggestion')];
}

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

// Cuándo se reinicia un límite, en la hora local: «15:30» si es hoy y «vie 10:00» si es otro día. null si el
// motor no lo informa, no es una fecha o ya pasó (un dato viejo no debe mostrarse como si fuera futuro).
export function formatoReinicio(resetsAt, ahora = Date.now()) {
  if (typeof resetsAt !== 'string') return null;
  const t = Date.parse(resetsAt);
  if (!Number.isFinite(t) || t <= ahora) return null;
  const f = new Date(t);
  const hora = `${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')}`;
  return f.toDateString() === new Date(ahora).toDateString() ? hora : `${DIAS[f.getDay()]} ${hora}`;
}

// El esfuerzo con el que se abre la sesión, leído de la cabecera de Claude Code («Opus 5.6 with high effort»): hasta el
// primer mensaje el motor no lo da en otro sitio. null si la cabecera no lo nombra.
export function esfuerzoDeCabecera(texto) {
  const m = typeof texto === 'string' ? /^(.*?)\s+with\s+(low|medium|high|xhigh|max)\s+effort\b/iu.exec(texto) : null;
  return m ? { model: m[1], effort: m[2].toLowerCase() } : null;
}

const ancho = (segmentos) => segmentos.reduce((n, s) => n + s.text.length, 0);
const separacion = (quitar) => (quitar.has('amplio') ? 2 : 3);
// Lo que se quita, en este orden, cuando la barra no cabe: antes el adorno que un límite de uso.
const PRESCINDIBLE = ['amplio', 'medidorDeLimites', 'medidor', 'cache', 'senal', 'reinicio', 'contexto', 'propuesta'];

// La barra en dos grupos: a la izquierda, con qué se trabaja; a la derecha, cuánto queda.
export function segmentosDeBarra(estado) {
  const { columnas = Infinity } = estado;
  const quitar = new Set();
  const cabe = () => {
    const { izquierda, derecha } = grupos(estado, quitar);
    return ancho(izquierda) + (derecha.length ? separacion(quitar) : 0) + ancho(derecha) <= columnas;
  };
  for (const parte of PRESCINDIBLE) {
    if (cabe()) break;
    quitar.add(parte);
  }
  // Quitar algo grande puede dejar sitio para lo pequeño que cayó antes: vuelve lo que quepa, primero lo más útil.
  for (const parte of [...quitar].reverse()) {
    quitar.delete(parte);
    if (!cabe()) quitar.add(parte);
  }
  return grupos(estado, quitar);
}

// El porcentaje solo toma color cuando avisa: con margen basta el del medidor.
export const porcentaje = (p) => {
  const color = tono(p);
  return { text: `${Math.round(p)}%`, ...(color === 'success' ? {} : { color, bold: true }) };
};

function grupos({ model, effort, recommendation, usage, cache, ahora = Date.now() }, quitar) {
  const amplio = !quitar.has('amplio');
  const izquierda = pastilla(nombreModelo(model), 'claude');
  // Sin saber el esfuerzo no se escribe nada en su lugar.
  if (effort) {
    const barras = quitar.has('senal') ? [] : senal(effort, 'claude');
    izquierda.push({ text: ' ' }, ...barras, { text: `${barras.length ? ' ' : ''}${effort}` });
  }
  const propuesta = recommendation && sugerencia({ model, effort, recommendation });
  if (propuesta && !quitar.has('propuesta')) izquierda.push(...propuesta);

  const datos = [];
  const acierto = aciertoDeCache(cache);
  if (acierto !== null && !quitar.has('cache')) datos.push([{ text: 'caché ', dim: true }, { text: `${Math.round(acierto)}%`, color: tonoCache(acierto) }]);
  const uso = (nombre, percent, celdas) => [
    { text: `${nombre} `, dim: true }, ...(celdas > 0 ? [...medidor(percent, tono(percent), celdas), { text: ' ' }] : []), porcentaje(percent),
  ];
  const ctx = usage?.context?.percent;
  if (esNumero(ctx) && !quitar.has('contexto')) datos.push(uso(amplio ? 'contexto' : 'ctx', ctx, quitar.has('medidor') ? 0 : amplio ? 10 : 6));
  for (const l of usage?.rateLimits ?? []) {
    if (!esNumero(l?.percentUsed)) continue;
    const nombre = l.kind === 'five_hour' ? '5h' : l.kind === 'seven_day' ? (amplio ? 'semana' : 'sem') : null;
    if (!nombre) continue;
    const dato = uso(nombre, l.percentUsed, quitar.has('medidorDeLimites') ? 0 : amplio ? 6 : 4);
    // Cuándo se reinicia, solo cuando ya va en ámbar o en rojo: con margen no hace falta y sería ruido.
    const reinicio = quitar.has('reinicio') || tono(l.percentUsed) === 'success' ? null : formatoReinicio(l.resetsAt, ahora);
    if (reinicio) dato.push({ text: ` ↻ ${reinicio}`, dim: true });
    datos.push(dato);
  }
  return { izquierda, derecha: datos.flatMap((d, i) => (i ? [{ text: ' '.repeat(separacion(quitar)) }, ...d] : d)) };
}

const MAX_FILAS = 4;
const corto = (texto, n) => (texto.length <= n ? texto : n > 0 ? `${texto.slice(0, n - 1)}…` : '');

// Nombre corto de un agente: los de este plugin se muestran sin prefijo («niveles:nivel-alto» como «alto»,
// «niveles:investigador» como «investigador»).
export const etiquetaDeAgente = (type) => String(type ?? '?').replace(/^niveles:(?:nivel-)?/u, '');

const MAX_ETIQUETA = 24;
const MIN_ACTIVIDAD = 12;

// La fila de un agente en la lista que Claude Code ya pinta bajo el prompt: nombre, qué hace ahora y, a la derecha, su
// modelo y sus tokens. `agente` es lo que da el motor. Si no cabe todo, cae primero el modelo y luego los tokens.
export function filaDeAgente(agente, columnas = 80) {
  const nombre = corto(limpio(etiquetaDeAgente(agente.type)), MAX_ETIQUETA);
  const esfuerzo = agente.lastRequest?.effort ?? agente.effort;
  const modelo = `${nombreModelo(agente.lastRequest?.model ?? agente.model)}${esfuerzo ? ` ${esfuerzo}` : ''}`;
  const nuevos = tokensNuevos(agente.usage);
  const gasto = nuevos > 0 ? formatoTokens(nuevos) : '';
  const libre = columnas - nombre.length - 2;
  const datos = [[modelo, gasto], [gasto]].map((d) => d.filter(Boolean).join(' · ')).find((d) => libre - d.length - 2 >= MIN_ACTIVIDAD) ?? '';
  const hueco = Math.max(0, libre - (datos ? datos.length + 2 : 0));
  const actividad = corto(limpio(String(agente.label || agente.description || '').replace(/\s+/gu, ' ').trim()), hueco);
  return [
    { text: nombre, bold: true },
    { text: `  ${datos ? actividad.padEnd(hueco) : actividad}` },
    ...(datos ? [{ text: `  ${datos}`, dim: true }] : []),
  ];
}

const EN_MARCHA = new Set(['pending', 'running', 'waiting']);

// Agentes en marcha que Claude Code no lista en esta disposición de pantalla: una línea con sus nombres y tokens. Los que
// ya tienen su fila abajo no se repiten, y los terminados desaparecen: su resultado está en la conversación.
export function actividadDeAgentes(agentes) {
  const sueltos = (Array.isArray(agentes) ? agentes : []).filter((a) => a?.hasRow === false && EN_MARCHA.has(a.status));
  if (sueltos.length === 0) return null;
  const nombres = sueltos.slice(0, 3).map((a) => {
    const nuevos = tokensNuevos(a.usage);
    return `${corto(limpio(etiquetaDeAgente(a.type)), MAX_ETIQUETA)}${nuevos > 0 ? ` ${formatoTokens(nuevos)}` : ''}`;
  });
  const resto = sueltos.length - nombres.length;
  return [
    { text: '◇ ', color: 'claude' },
    { text: sueltos.length === 1 ? 'agente' : `${sueltos.length} agentes` },
    { text: ` · ${nombres.join(', ')}${resto > 0 ? ` y ${resto} más` : ''}`, dim: true },
  ];
}

// Estaciones de la fábrica de nexakit en curso (las que publica ~/.nexakit/fabrica/activo.json). Solo las que
// corren en una IA externa (codex o antigravity) y que no se omitieron: las de Claude ya salen como subagentes.
const TOPE_ACTIVO = 64 * 1024;
const VIDA_ACTIVO = 10 * 60 * 1000;
const ICONO_FABRICA = {
  pendiente: ['●', 'warning'], 'en-curso': ['●', 'warning'], ok: ['✓', 'success'], fallida: ['✗', 'error'], cancelada: ['✗', 'error'],
};
const IA_CORTA = { codex: 'codex', antigravity: 'agy' };
const MARGEN_FUTURO = 60 * 1000;
const propio = (tabla, clave) => typeof clave === 'string' && Object.hasOwn(tabla, clave);
// Lo que viene del archivo no es de fiar: fuera los caracteres de control (una secuencia ANSI u OSC no debe
// llegar a la terminal) y fuera lo que no sea texto.
const limpio = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '') : '');

// Convierte el texto de activo.json en un objeto o null: más de 64 KiB, JSON roto o forma inesperada no dan nada.
export function activoDeTexto(texto) {
  try {
    if (typeof texto !== 'string' || texto.length > TOPE_ACTIVO) return null;
    const valor = JSON.parse(texto);
    if (!valor || typeof valor !== 'object' || Array.isArray(valor) || !Array.isArray(valor.estaciones)) return null;
    return valor;
  } catch {
    return null;
  }
}

// Datos ya limpios de las estaciones externas (como mucho `tope`). Una estación mala se descarta sola; un
// estado de hace más de 10 minutos (proceso muerto sin limpiar) o de más de 60 s en el futuro descarta todo.
export function datosDeFabrica(activo, ahora = Date.now(), tope = MAX_FILAS) {
  try {
    if (!activo || typeof activo !== 'object' || !Array.isArray(activo.estaciones)) return [];
    const edad = ahora - Date.parse(activo.actualizado);
    if (!Number.isFinite(edad) || edad > VIDA_ACTIVO || edad < -MARGEN_FUTURO) return [];
    const datos = [];
    for (const e of activo.estaciones) {
      if (datos.length >= tope) break;
      if (!e || typeof e !== 'object' || !propio(IA_CORTA, e.ia) || !propio(ICONO_FABRICA, e.estado)) continue;
      const estacion = limpio(e.estacion);
      if (!estacion) continue;
      const [icono, color] = ICONO_FABRICA[e.estado];
      datos.push({
        estacion, ia: IA_CORTA[e.ia], modelo: limpio(e.modelo) || '?', esfuerzo: limpio(e.esfuerzo), estado: e.estado, icono, color,
        tokens: esNumero(e.tokens) && e.tokens > 0 ? e.tokens : 0,
      });
    }
    return datos;
  } catch {
    return [];
  }
}

export const detalleDeFabrica = (d) => [d.ia, d.modelo, d.esfuerzo].filter(Boolean).join(' ');

const comparable = (ruta) => {
  const barras = ruta.replaceAll('\\', '/').replace(/\/+$/u, '');
  // Windows no distingue mayúsculas en las rutas.
  return /^(?:[A-Za-z]:|\/\/)/u.test(barras) ? barras.toLowerCase() : barras;
};

// Una carpeta es la otra o la contiene. `activo.json` es uno solo para todo el equipo: sin esto, la revisión de un
// proyecto salía en las sesiones abiertas de todos los demás.
export function mismoProyecto(raiz, cwd) {
  if (typeof raiz !== 'string' || typeof cwd !== 'string' || !raiz || !cwd) return false;
  const [a, b] = [`${comparable(raiz)}/`, `${comparable(cwd)}/`];
  return a.startsWith(b) || b.startsWith(a);
}

const TERMINADA = new Set(['ok', 'fallida', 'cancelada']);

// La revisión o el encargo en curso en este proyecto, en una línea; null si no hay o si ya acabó todo. El detalle de cada
// estación está en su informe: aquí solo importa por dónde va y si algo falló.
export function actividadDeFabrica(activo, cwd, ahora = Date.now()) {
  if (!mismoProyecto(activo?.raiz, cwd) && !mismoProyecto(activo?.proyecto, cwd)) return null;
  const datos = datosDeFabrica(activo, ahora, 16);
  const hechas = datos.filter((d) => TERMINADA.has(d.estado));
  if (hechas.length === datos.length) return null;
  const nombres = (estados) => [...new Set(datos.filter((d) => estados.includes(d.estado)).map((d) => corto(d.estacion, MAX_ETIQUETA)))].join(', ');
  const tokens = datos.reduce((n, d) => n + d.tokens, 0);
  const fallidas = nombres(['fallida', 'cancelada']);
  const encargo = datos.length === 1;
  const detalle = encargo ? detalleDeFabrica(datos[0]) : nombres(['en-curso']) || 'en cola';
  return [
    { text: '◇ ', color: 'claude' },
    ...(encargo ? [{ text: datos[0].estacion }]
      : [{ text: 'revisión ' }, ...medidor((hechas.length / datos.length) * 100, 'claude', 8), { text: ` ${hechas.length}/${datos.length}` }]),
    { text: ` · ${detalle}`, dim: true },
    ...(fallidas ? [{ text: ` · ✗ ${fallidas}`, color: 'error' }] : []),
    ...(tokens > 0 ? [{ text: ` · ${formatoTokens(tokens)}`, dim: true }] : []),
  ];
}
