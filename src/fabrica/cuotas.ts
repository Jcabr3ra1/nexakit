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
export const TOPE_CUOTA_MS = 5_000;
const fecha = z.iso.datetime();
const Ventana = z.object({ porcentajeUsado: z.number().min(0).max(100), reinicio: fecha.optional() });
const Ventanas = z.object({ cincoHoras: Ventana.optional(), semanal: Ventana.optional() });
const Estado = Ventana.partial().extend({
  ventanas: Ventanas.optional(),
  agotadaHasta: fecha.optional(),
  fuente: z.enum(['consulta', 'notificación', 'error', 'barra']),
  fecha,
});
type Ventanas = z.infer<typeof Ventanas>;
type Estado = z.infer<typeof Estado>;
type Cuotas = Partial<Record<IAExterna, Estado>>;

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
        const estado = Estado.safeParse(cuotas.data[ia]);
        if (estado.success) datos[ia] = estado.data;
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
    for (let intento = 0; intento < 10; intento++) {
      try {
        const propio = await tomarCandadoArchivo(candado);
        try {
          const cuotas = leerCuotas(home);
          cuotas[ia] = cambiar(cuotas[ia]);
          await escribirReemplazando(ruta, `${JSON.stringify(cuotas, null, 2)}\n`);
        } finally {
          await propio.liberar();
        }
        return;
      } catch (error) {
        if (!(error instanceof ErrorCandadoOcupado)) throw error;
        await esperar(20);
      }
    }
  } catch {
    // La cuota es informativa si el estado local no se puede guardar.
  }
}

export async function guardarVentanasCodex(home: string, ventanas: Ventanas, fuente: 'consulta' | 'notificación'): Promise<void> {
  const ahora = Date.now();
  const mayor = Object.values(ventanas).filter((v) => v !== undefined)
    .sort((a, b) => b.porcentajeUsado - a.porcentajeUsado)[0];
  if (mayor === undefined) return;
  await actualizar(home, 'codex', (anterior) => ({
    ...mayor,
    ventanas,
    fuente,
    fecha: new Date(ahora).toISOString(),
    ...(vigente(anterior?.agotadaHasta, ahora) ? { agotadaHasta: anterior?.agotadaHasta } : {}),
  }));
}

export async function guardarCuotaAntigravity(
  home: string,
  cuota: { porcentajeUsado: number; reinicio?: string | null },
  ahora = Date.now(),
): Promise<void> {
  if (!Number.isFinite(cuota.porcentajeUsado)) return;
  const porcentajeUsado = Math.min(100, Math.max(0, Math.round(cuota.porcentajeUsado)));
  const reinicioMs = typeof cuota.reinicio === 'string' ? Date.parse(cuota.reinicio) : Number.NaN;
  const reinicio = Number.isFinite(reinicioMs) ? new Date(reinicioMs).toISOString() : undefined;
  await actualizar(home, 'antigravity', (anterior) => ({
    porcentajeUsado,
    ...(reinicio === undefined ? {} : { reinicio }),
    fuente: 'barra',
    fecha: new Date(ahora).toISOString(),
    ...(vigente(anterior?.agotadaHasta, ahora) ? { agotadaHasta: anterior?.agotadaHasta } : {}),
  }));
}

const vigente = (hasta: string | undefined, ahora: number): boolean => Date.parse(hasta ?? '') > ahora;
const enUnaHora = (ahora: number): string => new Date(ahora + HORA_MS).toISOString();

/** Devuelve el límite de uso efectivo de las ventanas que todavía siguen abiertas. */
export function estadoCuota(estado: Estado | undefined, ahora = Date.now()): {
  porcentajeUsado?: number; agotadaHasta?: string;
} {
  if (estado === undefined) return {};
  const medida = Date.parse(estado.fecha);
  const barraCaducada = estado.fuente === 'barra' && (!Number.isFinite(medida) || ahora - medida > CADUCIDAD_BARRA_MS);
  const ventanas = barraCaducada ? [] : estado.ventanas === undefined ? [estado] : Object.values(estado.ventanas);
  let hasta = vigente(estado.agotadaHasta, ahora) ? estado.agotadaHasta : undefined;
  let porcentajeUsado: number | undefined;
  for (const ventana of ventanas) {
    if (ventana?.porcentajeUsado === undefined) continue;
    const reinicio = ventana.reinicio ?? enUnaHora(medida);
    if (!vigente(reinicio, ahora)) continue;
    porcentajeUsado = Math.max(porcentajeUsado ?? 0, ventana.porcentajeUsado);
    if (ventana.porcentajeUsado >= 95 && (hasta === undefined || Date.parse(reinicio) > Date.parse(hasta))) hasta = reinicio;
  }
  return {
    ...(porcentajeUsado === undefined ? {} : { porcentajeUsado }),
    ...(hasta === undefined ? {} : { agotadaHasta: hasta }),
  };
}

export const horaCuota = (fecha: string): string => new Date(fecha).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const sinCuota = (ia: IAExterna, hasta: string): string => `${ia} sin cuota hasta las ${horaCuota(hasta)}`;
export const pocaCuota = (ia: IAExterna, porcentaje: number): string => `a ${ia} le queda poca cuota (${porcentaje} % usado)`;

// Solo se examina el motivo del fallo, con los prefijos que agregan los conectores y el ejecutor.
const PREFIJO = /^(?:(?:el conector falló|(?:Codex|Antigravity) (?:falló|no completó la revisión|interrumpió la revisión)|salida de error|(?:api )?error(?: \d{3})?):\s*|\[?429\]?(?:\s*:\s*|\s+))/iu;
const LIMITE = /^(?:(?:you(?:['’]ve| have) )?hit (?:your |the )?usage limit|usage[_ ]limit[_ ]exceeded|(?:api )?rate[- ]limit(?:ed|s? (?:exceeded|reached|hit))|(?:you(?:['’]ve| have)? )?exceeded (?:your |the )?(?:current )?quota|(?:your |the )?(?:api |usage |model )?quota (?:has been |is )?(?:exceeded|exhausted|reached)|insufficient_quota|resource[ _-]exhausted|too many requests)\b/iu;
const LIMITE_BREVE = /^(?:rate[- ]limit|quota)(?:[.:,;!]?(?:\s*try again\b|\s*$))/iu;
const REINTENTO = /\btry again at\s+(\d{1,2}):(\d{2})(?:\s*([ap]m)\b)?(?![\w:])/iu;

/** Interpreta la hora local del proveedor. Una hora anterior se refiere al día siguiente. */
export function detectarAgotamiento(motivo: string, ahora = Date.now()): string | undefined {
  const lineas = motivo.slice(-8192).split(/\r?\n|(?<=\. )(?=Salida de error:)/iu);
  for (let linea of lineas) {
    linea = linea.trim();
    while (PREFIJO.test(linea)) linea = linea.replace(PREFIJO, '');
    if (!LIMITE.test(linea) && !LIMITE_BREVE.test(linea)) continue;
    const hora = REINTENTO.exec(linea);
    if (hora !== null) {
      let h = Number(hora[1]);
      const m = Number(hora[2]);
      const periodo = hora[3]?.toLowerCase();
      if (m < 60 && (periodo === undefined ? h < 24 : h >= 1 && h <= 12)) {
        if (periodo !== undefined) h = h % 12 + (periodo === 'pm' ? 12 : 0);
        const reinicio = new Date(ahora);
        reinicio.setHours(h, m, 0, 0);
        if (reinicio.getTime() <= ahora) reinicio.setDate(reinicio.getDate() + 1);
        return reinicio.toISOString();
      }
    }
    return enUnaHora(ahora);
  }
  return undefined;
}

export async function registrarFalloDeCuota(home: string, ia: IAExterna, motivo: string | undefined): Promise<void> {
  const ahora = Date.now();
  const hasta = detectarAgotamiento(motivo ?? '', ahora);
  if (hasta === undefined) return;
  await actualizar(home, ia, (anterior) => ({
    ...anterior,
    agotadaHasta: vigente(anterior?.agotadaHasta, Date.parse(hasta)) ? anterior?.agotadaHasta : hasta,
    fuente: 'error',
    fecha: anterior?.fecha ?? new Date(ahora).toISOString(),
  }));
}
