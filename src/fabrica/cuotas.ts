import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { z } from 'zod';
import { ErrorCandadoOcupado, tomarCandadoArchivo } from './encargo/candado.js';
import { escribirReemplazando, prepararBase } from './rastro.js';
import { IAExterna } from './esquemas.js';

const HORA_MS = 60 * 60 * 1000;
const CADUCIDAD_BARRA_MS = 6 * HORA_MS;
const ARCHIVO = 'cuotas.json';
const CADUCIDAD_CANDADO_MS = 10_000;
const ESPERA_CANDADO_MS = 2_000;
const UMBRAL_AGOTADA = 95;
export const UMBRAL_CUOTA_BAJA = 80;
export const TOPE_CUOTA_MS = 5_000;
const fecha = z.iso.datetime();
const porcentaje = z.number().min(0).max(100);
const Ventana = z.object({ porcentajeUsado: porcentaje, reinicio: fecha.optional(), fecha: fecha.optional() });
const Ventanas = z.object({ cincoHoras: Ventana.optional(), semanal: Ventana.optional() });
const Bloqueo = z.object({ hasta: fecha, motivo: z.string(), fecha });
const Estado = Ventana.partial().extend({
  ventanas: Ventanas.optional(),
  porcentajeMinimoUsado: porcentaje.optional(),
  bloqueo: Bloqueo.optional(),
  fuente: z.enum(['consulta', 'notificación', 'barra']).optional(),
});
const EstadoEnDisco = Estado.extend({
  agotadaHasta: fecha.optional(),
  fuente: z.enum(['consulta', 'notificación', 'barra', 'error']).optional(),
});
type Ventanas = z.infer<typeof Ventanas>;
type Estado = z.infer<typeof Estado>;
type Cuotas = Partial<Record<IAExterna, Estado>>;
type ClaveVentana = keyof Ventanas;
export const NOMBRES_VENTANA = { cincoHoras: '5 h', semanal: 'semanal' } satisfies Record<ClaveVentana, string>;
export const CLAVES_VENTANA = ['cincoHoras', 'semanal'] as const;

export function leerCuotas(home: string): Cuotas {
  try {
    const nexakit = path.join(home, '.nexakit');
    const base = path.join(nexakit, 'fabrica');
    if (![nexakit, base].every((ruta) => lstatSync(ruta, { throwIfNoEntry: false })?.isDirectory())) return {};
    const ruta = path.join(base, ARCHIVO);
    if (!lstatSync(ruta, { throwIfNoEntry: false })?.isFile()) return {};
    const fd = openSync(ruta, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > 16_384) return {};
      const valor: unknown = JSON.parse(readFileSync(fd, 'utf8'));
      const cuotas = z.object({ codex: z.unknown().optional(), antigravity: z.unknown().optional() }).safeParse(valor);
      if (!cuotas.success) return {};
      const datos: Cuotas = {};
      for (const ia of IAExterna.options) {
        const guardado = EstadoEnDisco.safeParse(cuotas.data[ia]);
        if (!guardado.success) continue;
        const { agotadaHasta, fuente, fecha: medida, ...estado } = guardado.data;
        const tieneMedicion = estado.ventanas !== undefined || estado.porcentajeUsado !== undefined;
        const fuentePredeterminada = ia === 'codex' ? 'consulta' : 'barra';
        const fuenteMedicion = fuente === 'error' ? (tieneMedicion ? fuentePredeterminada : undefined) : fuente;
        const bloqueo = estado.bloqueo ?? (agotadaHasta === undefined ? undefined : {
          hasta: agotadaHasta, motivo: 'Límite informado por el proveedor', fecha: medida ?? agotadaHasta,
        });
        datos[ia] = {
          ...estado,
          ...(fuenteMedicion === undefined ? {} : { fuente: fuenteMedicion }),
          ...(medida === undefined || fuenteMedicion === undefined ? {} : { fecha: medida }),
          ...(bloqueo === undefined ? {} : { bloqueo }),
        };
      }
      return datos;
    } finally {
      closeSync(fd);
    }
  } catch {
    return {};
  }
}

/** Las consultas de la CLI y las notificaciones de otros procesos pueden coincidir. */
async function actualizar(home: string, ia: IAExterna, cambiar: (anterior: Estado | undefined) => Estado): Promise<void> {
  try {
    const base = await prepararBase(home);
    const ruta = path.join(base, ARCHIVO);
    const candado = `${ruta}.candado`;
    const limite = performance.now() + ESPERA_CANDADO_MS;
    for (;;) {
      try {
        const propio = await tomarCandadoArchivo(candado, { caducidadMs: CADUCIDAD_CANDADO_MS });
        try {
          const cuotas = leerCuotas(home);
          cuotas[ia] = cambiar(cuotas[ia]);
          await escribirReemplazando(ruta, `${JSON.stringify(cuotas, null, 2)}\n`, () => {
            if (!propio.vigente()) throw new ErrorCandadoOcupado('El candado de cuotas caducó');
          });
        } finally {
          await propio.liberar();
        }
        return;
      } catch (error) {
        if (!(error instanceof ErrorCandadoOcupado)) throw error;
        const restante = limite - performance.now();
        if (restante <= 0) return;
        await esperar(Math.min(20, restante));
      }
    }
  } catch {
    // La cuota es informativa si el estado local no se puede guardar.
  }
}

export async function guardarVentanasCodex(home: string, ventanas: Ventanas, fuente: 'consulta' | 'notificación'): Promise<void> {
  if (!CLAVES_VENTANA.some((clave) => ventanas[clave] !== undefined)) return;
  const ahora = Date.now();
  await actualizar(home, 'codex', (anterior) => {
    const fusionadas: Ventanas = { ...ventanas };
    if (fuente === 'notificación') {
      for (const clave of CLAVES_VENTANA) {
        const previa = anterior?.ventanas?.[clave];
        if (fusionadas[clave] === undefined && previa !== undefined) {
          // Si no hay reinicio conocido, la vigencia depende de cuándo se recibió esta ventana.
          fusionadas[clave] = previa.reinicio === undefined ? { ...previa, fecha: previa.fecha ?? anterior?.fecha } : previa;
        }
      }
    }
    const medidas = Object.values(fusionadas).filter((v) => v !== undefined);
    const mayor = medidas.sort((a, b) => b.porcentajeUsado - a.porcentajeUsado)[0];
    const bloqueo = medidas.some((v) => v.porcentajeUsado >= UMBRAL_AGOTADA) ? bloqueoVigente(anterior, ahora) : undefined;
    return {
      porcentajeUsado: mayor?.porcentajeUsado,
      reinicio: mayor?.reinicio,
      ventanas: fusionadas,
      fuente,
      fecha: new Date(ahora).toISOString(),
      bloqueo,
    };
  });
}

export async function guardarCuotaAntigravity(
  home: string,
  cuota: { porcentajeUsado: number; porcentajeMinimoUsado?: number; reinicio?: string | null },
  ahora = Date.now(),
): Promise<void> {
  if (!Number.isFinite(cuota.porcentajeUsado)) return;
  const porcentajeUsado = Math.min(100, Math.max(0, Math.round(cuota.porcentajeUsado)));
  const minimo = cuota.porcentajeMinimoUsado;
  const porcentajeMinimoUsado = minimo !== undefined && Number.isFinite(minimo)
    ? Math.min(Math.max(0, cuota.porcentajeUsado), Math.max(0, minimo), 100)
    : undefined;
  const reinicioMs = typeof cuota.reinicio === 'string' ? Date.parse(cuota.reinicio) : Number.NaN;
  const reinicio = Number.isFinite(reinicioMs) ? new Date(reinicioMs).toISOString() : undefined;
  await actualizar(home, 'antigravity', (anterior) => ({
    porcentajeUsado,
    porcentajeMinimoUsado,
    reinicio,
    fuente: 'barra',
    fecha: new Date(ahora).toISOString(),
    bloqueo: bloqueoVigente(anterior, ahora),
  }));
}

/**
 * Guarda lo que responde `agy usage`: sus modelos van por grupos y cada uno tiene ventana semanal y de 5 h. De cada
 * grupo cuenta su ventana más gastada. Antigravity está agotada cuando lo están todos sus grupos, pero un bloqueo por
 * error se conserva mientras quede alguno agotado: puede ser el de los modelos que fallaron.
 */
export async function guardarConsultaAntigravity(home: string, grupos: Ventanas[]): Promise<void> {
  const ahora = Date.now();
  type Medida = z.infer<typeof Ventana>;
  // Un reinicio ya pasado (reloj desajustado) haría descartar la lectura entera por caducada.
  const reinicioFuturo = ({ reinicio }: Medida): string | undefined => vigente(reinicio, ahora) ? reinicio : undefined;
  const masGastada = (a: Medida, b: Medida): number =>
    b.porcentajeUsado - a.porcentajeUsado || Date.parse(reinicioFuturo(b) ?? fechaCero) - Date.parse(reinicioFuturo(a) ?? fechaCero);
  const mayores = grupos
    .map((grupo) => Object.values(grupo).filter((v) => v !== undefined).sort(masGastada)[0])
    .filter((v) => v !== undefined)
    .sort(masGastada);
  const [mayor] = mayores;
  const menor = mayores.at(-1);
  if (mayor === undefined || menor === undefined) return;
  await actualizar(home, 'antigravity', (anterior) => ({
    porcentajeUsado: mayor.porcentajeUsado,
    porcentajeMinimoUsado: menor.porcentajeUsado,
    reinicio: reinicioFuturo(mayor),
    fuente: 'consulta',
    fecha: new Date(ahora).toISOString(),
    bloqueo: mayor.porcentajeUsado >= UMBRAL_AGOTADA ? bloqueoVigente(anterior, ahora) : undefined,
  }));
}

const fechaCero = new Date(0).toISOString();
const vigente = (hasta: string | undefined, ahora: number): boolean => Date.parse(hasta ?? '') > ahora;
const enUnaHora = (ahora: number): string => new Date(ahora + HORA_MS).toISOString();

export function bloqueoVigente(estado: Estado | undefined, ahora = Date.now()): Estado['bloqueo'] {
  return vigente(estado?.bloqueo?.hasta, ahora) ? estado?.bloqueo : undefined;
}

function limiteMedicion(estado: Estado, ventana: Partial<z.infer<typeof Ventana>>, ahora: number): string | undefined {
  const medida = Date.parse(ventana.fecha ?? estado.fecha ?? '');
  if (!Number.isFinite(medida) || ventana.porcentajeUsado === undefined) return undefined;
  const duracion = estado.fuente === 'barra' ? CADUCIDAD_BARRA_MS : HORA_MS;
  if (estado.fuente === 'barra' && ahora - medida >= duracion) return undefined;
  const hasta = ventana.reinicio ?? new Date(medida + duracion).toISOString();
  return vigente(hasta, ahora) ? hasta : undefined;
}

export function ventanasCuota(estado: Estado | undefined, ahora: number):
  Partial<Record<ClaveVentana, z.infer<typeof Ventana> & { vigente: boolean }>> | undefined {
  const ventanas = estado?.ventanas;
  if (estado === undefined || ventanas === undefined) return undefined;
  const resultado: NonNullable<ReturnType<typeof ventanasCuota>> = {};
  for (const clave of CLAVES_VENTANA) {
    const ventana = ventanas[clave];
    if (ventana !== undefined) resultado[clave] = { ...ventana, vigente: limiteMedicion(estado, ventana, ahora) !== undefined };
  }
  return resultado;
}

/** Devuelve el límite de uso efectivo de las ventanas que todavía siguen abiertas. */
export function estadoCuota(estado: Estado | undefined, ahora = Date.now()): {
  porcentajeUsado?: number; reinicio?: string; agotadaHasta?: string; ventanaAgotada?: ClaveVentana;
} {
  if (estado === undefined) return {};
  const ventanas = estado.ventanas === undefined
    ? [[undefined, estado]] as const
    : CLAVES_VENTANA.map((clave) => [clave, estado.ventanas?.[clave]] as const);
  const efectivo: ReturnType<typeof estadoCuota> = {};
  const bloqueo = bloqueoVigente(estado, ahora);
  if (bloqueo !== undefined) efectivo.agotadaHasta = bloqueo.hasta;
  for (const [clave, ventana] of ventanas) {
    if (ventana?.porcentajeUsado === undefined) continue;
    const hasta = limiteMedicion(estado, ventana, ahora);
    if (hasta === undefined) continue;
    if (efectivo.porcentajeUsado === undefined || ventana.porcentajeUsado > efectivo.porcentajeUsado) {
      efectivo.porcentajeUsado = ventana.porcentajeUsado;
      if (ventana.reinicio === undefined) delete efectivo.reinicio;
      else efectivo.reinicio = ventana.reinicio;
    }
    // Antigravity guarda también el mínimo: mientras quede un grupo de modelos libre no está agotada.
    const umbral = estado.fuente === 'barra' ? estado.porcentajeMinimoUsado : estado.porcentajeMinimoUsado ?? ventana.porcentajeUsado;
    if (umbral !== undefined && umbral >= UMBRAL_AGOTADA &&
        (efectivo.agotadaHasta === undefined || Date.parse(hasta) >= Date.parse(efectivo.agotadaHasta))) {
      efectivo.agotadaHasta = hasta;
      if (clave !== undefined) efectivo.ventanaAgotada = clave;
    }
  }
  return efectivo;
}

export function fechaCuota(fecha: string, ahora = Date.now()): string {
  const dia = new Date(fecha);
  const hoy = new Date(ahora);
  const mañana = new Date(ahora);
  mañana.setDate(mañana.getDate() + 1);
  const etiqueta = dia.toDateString() === hoy.toDateString() ? 'hoy'
    : dia.toDateString() === mañana.toDateString() ? 'mañana' : `${dia.getDate()}/${dia.getMonth() + 1}`;
  return `${etiqueta} ${dia.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
}

export const nombreCuota = (ia: IAExterna): string => ia === 'codex' ? 'Codex' : 'Antigravity';
export const sinCuota = (ia: IAExterna, hasta: string, ventana?: ClaveVentana, ahora?: number): string =>
  `${nombreCuota(ia)} sin cuota hasta ${fechaCuota(hasta, ahora)}${ventana === undefined ? '' : ` (ventana ${NOMBRES_VENTANA[ventana]})`}`;
export const pocaCuota = (ia: IAExterna, porcentaje: number, reinicio?: string, ahora?: number): string =>
  `${nombreCuota(ia)} tiene poca cuota (${porcentaje} % usado${reinicio === undefined ? '' : `, reinicio ${fechaCuota(reinicio, ahora)}`})`;

// Solo se examina el motivo del fallo, con los prefijos que agregan los conectores y el ejecutor.
const PREFIJO = /^(?:(?:el conector falló|(?:Codex|Antigravity) (?:falló|no completó la revisión|interrumpió la revisión)|salida de error|(?:api )?error(?: \d{3})?):\s*|\[?429\]?(?:\s*:\s*|\s+)|⚠\ufe0f?\s*)/iu;
const LIMITE = /^(?:(?:you(?:['’]ve| have) )?hit (?:your |the )?usage limit|usage[_ ]limit[_ ](?:exceeded|reached)|(?:api )?rate[- ]limit(?:ed|s? (?:exceeded|reached|hit))|(?:you(?:['’]ve| have)? )?exceeded (?:your |the )?(?:current )?quota|(?:your |the )?(?:api |usage |model |individual )?quota (?:has been |is )?(?:exceeded|exhausted|reached)|insufficient_quota|resource[ _-]exhausted|too many requests)\b/iu;
const LIMITE_BREVE = /^(?:(?:api )?rate[- ]limit|usage limit|quota)(?:[.:,;!]?(?:\s*try again\b|\s*$))/iu;
const TRANSITORIO = /^(?:(?:api )?rate[- ]limit|too many requests)/iu;
const REINTENTO = /\btry again at\s+(?:(?<mes>[a-z]+)\.?\s+(?<dia>\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(?<año>\d{4}),?\s+)?)?(?<hora>\d{1,2}):(?<minuto>\d{2})(?:\s*(?<periodo>[ap]m)\b)?(?![\w:])/iu;
const MESES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function fechaReintento(linea: string, ahora: number): string | undefined {
  const grupos = REINTENTO.exec(linea)?.groups;
  if (grupos === undefined) return undefined;
  const { mes, dia, año, hora, minuto, periodo } = grupos;
  const h = Number(hora);
  const m = Number(minuto);
  if (m >= 60 || (periodo === undefined ? h >= 24 : h < 1 || h > 12)) return undefined;
  const reinicio = new Date(ahora);
  reinicio.setHours(periodo === undefined ? h : h % 12 + (periodo.toLowerCase() === 'pm' ? 12 : 0), m, 0, 0);
  if (mes === undefined) {
    if (reinicio.getTime() <= ahora) reinicio.setDate(reinicio.getDate() + 1);
    return reinicio.toISOString();
  }
  const nombre = mes.toLowerCase();
  const indice = MESES.findIndex((mes) => mes === nombre || mes.slice(0, 3) === nombre);
  if (indice === -1) return undefined;
  const diaDelMes = Number(dia);
  reinicio.setFullYear(año === undefined ? reinicio.getFullYear() : Number(año), indice, diaDelMes);
  if (año === undefined && reinicio.getTime() <= ahora) {
    reinicio.setFullYear(reinicio.getFullYear() + 1, indice, diaDelMes);
  }
  return reinicio.getMonth() === indice && reinicio.getDate() === diaDelMes && reinicio.getTime() > ahora
    ? reinicio.toISOString() : undefined;
}

/** «Resets in 10h35m40s», como lo escribe Antigravity. */
const DURACION = /\bresets? in\s+(?=\d)(?:(?<d>\d{1,3})d)?\s*(?:(?<h>\d{1,3})h)?\s*(?:(?<m>\d{1,4})m)?\s*(?:(?<s>\d{1,6})s)?(?![\w])/iu;
/** Las ventanas de cuota duran como mucho una semana: un plazo mayor es un texto que no se entiende. */
const MAX_DURACION_MS = 8 * 24 * HORA_MS;

function fechaDuracion(linea: string, ahora: number): string | undefined {
  const g = DURACION.exec(linea)?.groups;
  if (g === undefined) return undefined;
  const n = (valor: string | undefined): number => Number(valor ?? 0);
  const ms = (((n(g['d']) * 24 + n(g['h'])) * 60 + n(g['m'])) * 60 + n(g['s'])) * 1000;
  return ms > 0 && ms <= MAX_DURACION_MS ? new Date(ahora + ms).toISOString() : undefined;
}

/** Interpreta la hora local del proveedor. Una hora anterior se refiere al día siguiente. */
export function detectarAgotamiento(motivo: string, ahora = Date.now()): string | undefined {
  const lineas = motivo.slice(-8192).split(/\r?\n|(?<=\. )(?=Salida de error:)/iu);
  for (let linea of lineas) {
    linea = linea.trim();
    while (PREFIJO.test(linea)) linea = linea.replace(PREFIJO, '');
    if (!LIMITE.test(linea) && !LIMITE_BREVE.test(linea)) continue;
    return fechaReintento(linea, ahora) ?? fechaDuracion(linea, ahora) ??
      (TRANSITORIO.test(linea) ? new Date(ahora + 10 * 60_000).toISOString() : enUnaHora(ahora));
  }
  return undefined;
}

export async function registrarFalloDeCuota(home: string, ia: IAExterna, motivo: string | undefined): Promise<void> {
  const ahora = Date.now();
  if (motivo === undefined) return;
  const hasta = detectarAgotamiento(motivo, ahora);
  if (hasta === undefined) return;
  await actualizar(home, ia, (anterior) => ({
    ...anterior,
    bloqueo: bloqueoVigente(anterior, Date.parse(hasta)) ?? {
      hasta, motivo: motivo.trim().slice(-1024), fecha: new Date(ahora).toISOString(),
    },
  }));
}
