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
 * de la ventana, o con muy poco gastado, la cuenta no dice nada fiable.
 */
export function agotamiento({ kind, percentUsed, resetsAt }, ahora = Date.now()) {
  const dura = VENTANAS[kind]?.dura;
  const reinicio = Date.parse(resetsAt ?? '');
  if (!dura || !esNumero(percentUsed) || !Number.isFinite(reinicio) || reinicio <= ahora) return null;
  const pasado = dura - (reinicio - ahora);
  if (percentUsed < 10 || percentUsed >= 100 || pasado < dura * 0.1) return null;
  const fin = ahora + ((100 - percentUsed) * pasado) / percentUsed;
  return fin < reinicio ? new Date(fin).toISOString() : null;
}

function notaDeLimite(limite, ahora, celdas) {
  const cabe = (larga, corta) => (larga.length <= celdas ? larga : corta);
  const reinicio = formatoReinicio(limite.resetsAt, ahora);
  if (limite.percentUsed >= 100) return { text: reinicio ? cabe(`agotado · vuelve ${reinicio}`, `vuelve ${reinicio}`) : 'agotado', color: 'error' };
  const fin = formatoReinicio(agotamiento(limite, ahora) ?? undefined, ahora);
  if (fin) return { text: cabe(`a este ritmo se acaba ${fin}`, `se acaba ~${fin}`), color: 'warning' };
  return reinicio ? { text: cabe(`se reinicia ${reinicio}`, `vuelve ${reinicio}`), dim: true } : null;
}

const medida = (titulo, percent, nota, celdas) => ({
  titulo: { text: titulo, dim: true },
  valor: percent === null ? { text: '–', dim: true } : { bold: true, ...porcentaje(percent) },
  barra: medidor(percent ?? 0, tono(percent ?? 0), celdas),
  celdas,
  nota,
  aviso: percent === null ? 'success' : tono(percent),
});

/**
 * La tarjeta: `cabecera` (izquierda y derecha), `medidas` con su ancho y el color del borde, que avisa de lo peor que haya.
 * `null` si no cabe o si aún no hay nada que medir.
 */
export function tarjeta({ model, effort, recommendation, usage, cache, columnas, filas = Infinity, ahora = Date.now() }) {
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
    medidas.push(medida(VENTANAS[l.kind].titulo, l.percentUsed, notaDeLimite(l, ahora, celdas), celdas));
  }

  const izquierda = [...pastilla(nombreModelo(model), 'claude')];
  if (effort) {
    const barras = senal(effort, 'claude');
    izquierda.push({ text: '  ' }, ...barras, { text: `${barras.length ? ' ' : ''}${effort}` });
  }
  const acierto = aciertoDeCache(cache);
  const derecha = acierto === null ? [] : [{ text: '● ', color: tonoCache(acierto) }, { text: 'caché ', dim: true }, { text: `${Math.round(acierto)}%` }];
  const propuesta = (recommendation && sugerencia({ model, effort, recommendation })) || [];
  // La propuesta es lo que se puede hacer ahora: si no caben las dos, se va la caché.
  if (ancho(izquierda) + ancho(propuesta) <= dentro) izquierda.push(...propuesta);
  const cabe = ancho(izquierda) + 2 + ancho(derecha) <= dentro;

  const avisos = medidas.map(({ aviso }) => aviso);
  return {
    cabecera: { izquierda, derecha: cabe ? derecha : [] },
    medidas,
    conNotas: filas >= FILAS_COMPLETO + HOLGURA && medidas.some(({ nota }) => nota),
    borde: avisos.includes('error') ? 'error' : avisos.includes('warning') ? 'warning' : 'promptBorder',
  };
}
