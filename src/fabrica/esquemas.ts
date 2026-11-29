import { z } from 'zod';

export const IAExterna = z.enum(['codex', 'antigravity']);
export type IAExterna = z.infer<typeof IAExterna>;
export const IA = z.enum([...IAExterna.options, 'claude']);
export type IA = z.infer<typeof IA>;

export const NOMBRES_ESTACION = [
  'seguridad',
  'arquitectura',
  'pruebas',
  'codigo',
  'interfaz',
  'rendimiento',
  'documentacion',
] as const;
export const NombreEstacion = z.enum(NOMBRES_ESTACION);
export type NombreEstacion = z.infer<typeof NombreEstacion>;

/** Identifica la ejecución de una estación en el recorrido y en el rastro. */
export function claveEstacion(estacion: NombreEstacion, revisionDe?: IAExterna): string {
  return revisionDe === undefined ? estacion : `${estacion}-${revisionDe}`;
}

const Nivel = z.enum(['alta', 'media', 'baja']);

export const Hallazgo = z.object({
  estacion: NombreEstacion,
  gravedad: Nivel,
  archivo: z.string(),
  linea: z.number().int().nullable(),
  categoria: z.string(),
  hallazgo: z.string(),
  evidencia: z.string(),
  propuesta: z.string(),
  confianza: Nivel,
});
export type Hallazgo = z.infer<typeof Hallazgo>;

export const InformeEstacion = z.object({
  hallazgos: z.array(Hallazgo),
  resumen: z.string(),
});
export type InformeEstacion = z.infer<typeof InformeEstacion>;

export function hallazgosJsonSchema(): object {
  return z.toJSONSchema(InformeEstacion);
}

export const ConfigFabrica = z.object({
  rutasCriticas: z.array(z.string()).optional(),
  rutasCalientes: z.array(z.string()).optional(),
  estaciones: z
    .partialRecord(
      NombreEstacion,
      z.object({
        activa: z.boolean().optional(),
        ia: IA.optional(),
        modelo: z.string().optional(),
        esfuerzo: z.string().optional(),
        ordenesPermitidas: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  paralelismo: z.number().int().min(1).max(8).default(4),
  /** Tope de estaciones a la vez por IA, además del global (por defecto Antigravity 2). */
  paralelismoPorIa: z.partialRecord(IA, z.number().int().min(1).max(8)).optional(),
});
export type ConfigFabrica = z.infer<typeof ConfigFabrica>;

export const TablaModelos = z.record(
  NombreEstacion,
  z.array(
    z.object({
      ia: IA,
      modelo: z.string(),
      esfuerzo: z.string().nullable(),
    }),
  ),
);
export type TablaModelos = z.infer<typeof TablaModelos>;

/** Estado de una estación mientras corre el recorrido; lo comparten el ejecutor y el estado vivo del rastro. */
export type EstadoEstacionEjecucion =
  | 'pendiente'
  | 'en-curso'
  | 'ok'
  | 'fallida'
  | 'cancelada'
  | 'claude'
  | 'omitida'
  | 'sin-modelo';
