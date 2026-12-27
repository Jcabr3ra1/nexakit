// El panel grande sobre el prompt: una tarjeta con una columna por medida. Datos puros (texto y color por tramo), para poder
// probarlos sin pintar. Cuando no hay sitio se usa la línea de `barra.js`.
import { aciertoDeCache, formatoReinicio, formatoTokens, medidor, nombreModelo, pastilla, porcentaje, senal, sugerencia, tono, tonoCache } from './barra.js';

const HORA = 60 * 60 * 1000;
const VENTANAS = { five_hour: { titulo: '5 horas', dura: 5 * HORA }, seven_day: { titulo: 'Semana', dura: 7 * 24 * HORA } };
export const SEPARACION = 4;
const COLUMNA_MINIMA = 20;
// Una medida sola no se estira de lado a lado.
const COLUMNA_SOLA = 48;
// El borde y el margen de dentro, a los dos lados.
const MARCO = 4;
const FILAS_COMPLETO = 6;
const FILAS_SIN_NOTAS = 5;
// Lo que se deja libre para lo que esté en marcha y para no llenar la pantalla.
const HOLGURA = 4;

const esNumero = (v) => typeof v === 'number' && Number.isFinite(v);
const ancho = (segmentos) => segmentos.reduce((n, s) => n + s.text.length, 0);

/**
 * Cuándo se acabaría un límite si se sigue gastando como hasta ahora, o `null` si llega de sobra a su reinicio. Al principio
 * de la ventana, o con muy poco gastado, la cuenta no dice nada fiable. `medido` es cuándo se leyó el porcentaje: con la hora
 * actual, la previsión se iría retrasando mientras la cifra no cambia.
 */
export function agotamiento({ kind, percentUsed, resetsAt }, medido = Date.now()) {
  const dura = VENTANAS[kind]?.dura;
  const reinicio = Date.parse(resetsAt ?? '');
  if (!dura || !esNumero(percentUsed) || !Number.isFinite(reinicio) || reinicio <= medido) return null;
  const pasado = dura - (reinicio - medido);
  if (percentUsed < 10 || percentUsed >= 100 || pasado < dura * 0.1) return null;
  const fin = medido + ((100 - percentUsed) * pasado) / percentUsed;
  // Quedarse sin cupo unos minutos antes de que se renueve (6 en el de 5 horas) no merece un aviso.
  return fin < reinicio - dura * 0.02 ? new Date(fin).toISOString() : null;
}

function notaDeLimite(limite, ahora, medido, celdas) {
  // De más larga a más corta: la primera que quepa.
  const cabe = (...textos) => textos.find((t) => t.length <= celdas) ?? textos.at(-1);
  const reinicio = formatoReinicio(limite.resetsAt, ahora);
  if (limite.percentUsed >= 100) return { text: reinicio ? cabe(`agotado · vuelve ${reinicio}`, `agotado ↻ ${reinicio}`) : 'agotado', color: 'error' };
  const fin = formatoReinicio(agotamiento(limite, medido) ?? undefined, ahora);
  if (fin) {
    const textos = [`a este ritmo se acaba ${fin} · vuelve ${reinicio}`, `se acaba ~${fin} · vuelve ${reinicio}`, `acaba ~${fin} · ↻ ${reinicio}`, `se acaba ~${fin}`];
    return { text: cabe(...textos), color: 'warning' };
  }
  return reinicio ? { text: cabe(`se reinicia ${reinicio}`, `vuelve ${reinicio}`), dim: true } : null;
}

const medida = (titulo, percent, nota, celdas) => ({
  titulo: { text: titulo, dim: true },
  valor: percent === null ? { text: '–', dim: true } : { bold: true, ...porcentaje(percent) },
  barra: medidor(percent ?? 0, tono(percent ?? 0), celdas),
  celdas,
  nota,
  aviso: nota?.color ?? (percent === null ? 'success' : tono(percent)),
});

// La ventana ya se renovó y la cifra es de la anterior: hasta la próxima lectura no se sabe cuánto va gastado.
const yaRenovado = ({ resetsAt }, ahora) => Date.parse(resetsAt ?? '') <= ahora;

/**
 * La tarjeta: `cabecera` (izquierda y derecha), `medidas` con su ancho y el color del borde, que avisa de lo peor que haya.
 * `null` si no cabe o si aún no hay nada que medir.
 */
export function tarjeta({ model, effort, recommendation, usage, cache, columnas, filas = Infinity, ahora = Date.now(), medido }) {
  const contexto = usage?.context;
  const limites = (usage?.rateLimits ?? []).filter((l) => VENTANAS[l?.kind] && esNumero(l.percentUsed));
  // Al abrir solo se sabe el tamaño de la ventana: sin ninguna cifra, basta la línea.
  if (!esNumero(contexto?.percent) && limites.length === 0) return null;
  const conContexto = contexto?.window > 0 || esNumero(contexto?.percent);
  const cuantas = limites.length + (conContexto ? 1 : 0);
  if (!esNumero(columnas) || filas < FILAS_SIN_NOTAS + HOLGURA) return null;
  const dentro = columnas - MARCO;
  const util = dentro - SEPARACION * (cuantas - 1);
  if (Math.floor(util / cuantas) < COLUMNA_MINIMA) return null;
  // Las celdas que sobran al repartir van a las primeras columnas, para llegar justo al borde.
  const celdasDe = (i) => (cuantas === 1 ? Math.min(COLUMNA_SOLA, util) : Math.floor(util / cuantas) + (i < util % cuantas ? 1 : 0));

  const medidas = [];
  if (conContexto) {
    const percent = esNumero(contexto.percent) ? contexto.percent : null;
    const total = contexto.window > 0 ? formatoTokens(contexto.window) : null;
    const nota = !total ? null : esNumero(contexto.tokens) ? `${formatoTokens(contexto.tokens)} de ${total}` : `hasta ${total}`;
    medidas.push(medida('Contexto', percent, nota && { text: nota, dim: true }, celdasDe(0)));
  }
  for (const l of limites) {
    const celdas = celdasDe(medidas.length);
    const { titulo } = VENTANAS[l.kind];
    medidas.push(yaRenovado(l, ahora) ? medida(titulo, null, { text: 'ya se reinició', dim: true }, celdas)
      : medida(titulo, l.percentUsed, notaDeLimite(l, ahora, medido ?? ahora, celdas), celdas));
  }

  const nombre = pastilla(nombreModelo(model), 'claude');
  const barras = effort ? senal(effort, 'claude') : [];
  const conBarras = effort ? [...nombre, { text: '  ' }, ...barras, { text: `${barras.length ? ' ' : ''}${effort}` }] : nombre;
  const sinBarras = effort ? [...nombre, { text: `  ${effort}` }] : nombre;
  const acierto = aciertoDeCache(cache);
  const derecha = acierto === null ? [] : [{ text: '● ', color: tonoCache(acierto) }, { text: 'caché ', dim: true }, { text: `${Math.round(acierto)}%` }];
  const propuesta = (recommendation && sugerencia({ model, effort, recommendation })) || [];
  // La propuesta es lo que se puede hacer ahora: antes que ella se van la caché y las barras del esfuerzo.
  const izquierda = [[...conBarras, ...propuesta], [...sinBarras, ...propuesta], conBarras, sinBarras].find((c) => ancho(c) <= dentro);
  if (!izquierda) return null;
  const cabe = ancho(izquierda) + 2 + ancho(derecha) <= dentro;

  const avisos = medidas.map(({ aviso }) => aviso);
  return {
    cabecera: { izquierda, derecha: cabe ? derecha : [] },
    medidas,
    conNotas: filas >= FILAS_COMPLETO + HOLGURA && medidas.some(({ nota }) => nota),
    borde: avisos.includes('error') ? 'error' : avisos.includes('warning') ? 'warning' : 'promptBorder',
  };
}
