import { createHash } from 'node:crypto';
import os from 'node:os';
import { cargarConfig } from './config.js';
import { estadoCuota, leerCuotas, nombreCuota, pocaCuota, sinCuota, UMBRAL_CUOTA_BAJA } from './cuotas.js';
import { elegir, riesgoDe, UMBRALES, type Candidato } from './decision.js';
import { clasificar, leerDiff, type Categoria } from './diff.js';
import { ErrorFabrica } from './errores.js';
import { caducada, cargar, type Evidencia } from './evidencia.js';
import { ESTACIONES, TABLA_MODELOS_INICIAL } from './estaciones.js';
import { leerPreferencias } from './preferencias.js';
import { claveEstacion, IAExterna, NOMBRES_ESTACION, type ConfigFabrica, type IA, type NombreEstacion } from './esquemas.js';
import { lineasSiEsPequeno } from './tamano.js';

/** Catálogo vivo de una IA: modelos y esfuerzos que admite cada uno. */
export type Catalogos = Partial<Record<IA, Array<{ modelo: string; esfuerzos: string[] }>>>;

export type EstadoEstacion = 'propuesta' | 'sin-modelo' | 'omitida';

export interface EstacionRecorrido {
  estacion: NombreEstacion;
  /** Identifica una ejecución adicional de código, incluso si se quita del recorrido. */
  revisionDe?: IAExterna;
  ia: IA | null;
  modelo: string | null;
  esfuerzo: string | null;
  motivo: string;
  descartes: string[];
  /** Una línea en español con el porqué de la elección (vacía si la estación va omitida). Entra en la huella. */
  explicacion: string;
  /** Cuantil del 5 % de la calidad medida del modelo elegido; `null` si no hay datos medidos o no se decidió por evidencia. */
  calidad: number | null;
  /**
   * Órdenes exactas que el revisor puede ejecutar. Entran en la huella, así que la persona las
   * aprueba con el resto del recorrido: las que declara el repo revisado no son de fiar por sí solas.
   */
  ordenesPermitidas: string[];
  estado: EstadoEstacion;
}

export interface Recorrido {
  huella: string;
  head: string;
  /** SHA del ancestro común contra el que se calculó el diff. */
  base: string;
  /** Rama base tal como la pidió la persona; se usa para releer el diff. */
  basePedida: string;
  diffSha256: string;
  /** Texto libre de la persona; no activa estaciones, pero va a los encargos. */
  foco?: string;
  estaciones: EstacionRecorrido[];
  coste: { llamadasExternas: number; subagentesClaude: number };
  /** Catálogos con los que se eligieron los modelos; validan los cambios posteriores. */
  catalogos: Catalogos;
  /** Avisos sobre la evidencia (sin datos, umbral no alcanzado, caducada). Informan; no entran en la huella. */
  avisos: string[];
}

export interface CambioRecorrido {
  estacion: string;
  quitar?: true;
  ia?: IA;
  modelo?: string;
  esfuerzo?: string;
}

const MENSAJE_HUELLA = 'El cambio ya no es el que aprobaste; vuelve a proponer';

/** Condición de activación de cada estación (tabla «Estaciones» del diseño). */
const ACTIVACION: Record<NombreEstacion, { categoria: Categoria | null; motivo: string; sinActivar: string }> = {
  seguridad: { categoria: 'hooks', motivo: 'toca hooks', sinActivar: 'no toca hooks' },
  arquitectura: { categoria: 'critica', motivo: 'toca rutas críticas', sinActivar: 'no toca rutas críticas' },
  pruebas: { categoria: 'codigo', motivo: 'cambia código', sinActivar: 'no cambia código' },
  codigo: { categoria: null, motivo: 'siempre revisa el diff', sinActivar: '' },
  interfaz: { categoria: 'interfaz', motivo: 'toca archivos de interfaz', sinActivar: 'no toca archivos de interfaz' },
  rendimiento: { categoria: 'caliente', motivo: 'toca rutas calientes', sinActivar: 'no toca rutas calientes' },
  documentacion: { categoria: 'docs', motivo: 'cambia documentación', sinActivar: 'no cambia documentación' },
};

/**
 * JSON con las claves de los objetos ordenadas, para que la misma información dé
 * siempre la misma cadena. Las propiedades `undefined` se omiten, como en `JSON.stringify`.
 */
export function jsonCanonico(valor: unknown): string {
  return JSON.stringify(ordenar(valor));
}

function ordenar(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(ordenar);
  if (valor !== null && typeof valor === 'object') {
    const origen = valor as Record<string, unknown>;
    // `fromEntries` define propiedades propias: una clave `__proto__` no se pierde.
    return Object.fromEntries(
      Object.keys(origen)
        .sort()
        .map((clave) => [clave, ordenar(origen[clave])]),
    );
  }
  return valor;
}

/**
 * SHA-256 del JSON canónico de `{ head, diffSha256, base, basePedida, foco, estaciones }`:
 * todo lo que la persona aprueba. `coste` se deriva de `estaciones` y `catalogos` solo
 * sirve para validar cambios, así que no entran.
 */
export function calcularHuella(
  datos: Pick<Recorrido, 'head' | 'diffSha256' | 'base' | 'basePedida' | 'estaciones'> & { foco?: string },
): string {
  const { head, diffSha256, base, basePedida, foco, estaciones } = datos;
  return createHash('sha256')
    .update(jsonCanonico({ head, diffSha256, base, basePedida, foco, estaciones }), 'utf8')
    .digest('hex');
}

export type { Candidato };

type ConfigEstacion = NonNullable<ConfigFabrica['estaciones']>[NombreEstacion];

function clave(c: Candidato): string {
  return `${c.ia}\u0000${c.modelo}\u0000${c.esfuerzo ?? ''}`;
}

/** Lista ordenada de candidatos: la tabla inicial, adaptada a lo que pide la configuración. */
function candidatosDe(estacion: NombreEstacion, cfg: ConfigEstacion | undefined, descartes: string[], revisionDe?: IAExterna): Candidato[] {
  const tabla: Candidato[] = (TABLA_MODELOS_INICIAL[estacion] ?? [])
    .filter((c) => estacion !== 'codigo' || c.ia === (revisionDe ?? 'claude'))
    .map((c) => ({ ...c }));
  let lista = tabla;
  if (cfg?.modelo !== undefined) {
    const enTabla = tabla.find((c) => c.modelo === cfg.modelo && (cfg.ia === undefined || c.ia === cfg.ia));
    const ia = cfg.ia ?? enTabla?.ia;
    if (ia === undefined) {
      descartes.push(`la configuración pide ${cfg.modelo} pero no indica la IA`);
    } else {
      lista = [{ ia, modelo: cfg.modelo, esfuerzo: cfg.esfuerzo ?? enTabla?.esfuerzo ?? null }, ...tabla];
    }
  } else if (cfg?.ia !== undefined) {
    lista = [...tabla.filter((c) => c.ia === cfg.ia), ...tabla.filter((c) => c.ia !== cfg.ia)];
  }
  if (cfg?.esfuerzo !== undefined) {
    lista = lista.map((c) => (c.ia === 'codex' ? { ...c, esfuerzo: cfg.esfuerzo ?? c.esfuerzo } : c));
  }
  const vistos = new Set<string>();
  return lista.filter((c) => {
    const k = clave(c);
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  });
}

/** Devuelve el motivo del descarte, o `null` si el candidato está disponible. */
export function descarte(c: Candidato, catalogos: Catalogos): string | null {
  // Las estaciones de Claude son subagentes nativos: no dependen de un catálogo vivo.
  if (c.ia === 'claude') return null;
  const catalogo = catalogos[c.ia];
  if (catalogo === undefined) return `no hay catálogo de ${c.ia}`;
  const entrada = catalogo.find((m) => m.modelo === c.modelo);
  if (entrada === undefined) return `${c.modelo} no está en el catálogo de ${c.ia}`;
  if (c.ia === 'codex') {
    // El catálogo no declara un esfuerzo por defecto: sin esfuerzo no se puede proponer.
    if (c.esfuerzo === null) return `${c.modelo} necesita un esfuerzo en codex y no se indicó ninguno`;
    if (!entrada.esfuerzos.includes(c.esfuerzo)) return `${c.modelo} no admite el esfuerzo ${c.esfuerzo} en ${c.ia}`;
  }
  return null;
}

/**
 * Órdenes de una estación: las de la tabla de estaciones más las de la configuración del repo.
 * Solo Codex ejecuta órdenes; Antigravity las rechaza todas y Claude no pasa por un conector.
 */
function ordenesDe(estacion: NombreEstacion, ia: IA, cfg: ConfigEstacion | undefined): string[] {
  if (ia !== 'codex') return [];
  return [...new Set([...ESTACIONES[estacion].ordenesPermitidas, ...(cfg?.ordenesPermitidas ?? [])])];
}

/** Llamadas externas y subagentes de Claude de las estaciones propuestas. */
export function calcularCoste(estaciones: EstacionRecorrido[]): Recorrido['coste'] {
  let llamadasExternas = 0;
  let subagentesClaude = 0;
  for (const e of estaciones) {
    if (e.estado !== 'propuesta') continue;
    if (e.ia === 'claude') subagentesClaude += 1;
    else llamadasExternas += 1;
  }
  return { llamadasExternas, subagentesClaude };
}

/** Los campos de una estación que no se ejecuta. */
const omitidaPor = (motivo: string): Omit<EstacionRecorrido, 'estacion' | 'revisionDe' | 'descartes'> => ({
  ia: null,
  modelo: null,
  esfuerzo: null,
  motivo,
  explicacion: '',
  calidad: null,
  ordenesPermitidas: [],
  estado: 'omitida',
});

function catalogoClaudeDeLaTabla(): Array<{ modelo: string; esfuerzos: string[] }> {
  const nombres = new Set<string>();
  for (const candidatos of Object.values(TABLA_MODELOS_INICIAL)) {
    for (const c of candidatos) if (c.ia === 'claude') nombres.add(c.modelo);
  }
  return [...nombres].map((modelo) => ({ modelo, esfuerzos: [] }));
}

const NOTA_CLAUDE = 'la ejecuta la sesión de Claude';
const NOTA_FIJADA = 'fijado en .nexakit/fabrica.json';
const ORDEN_BANCO = 'ejecuta `nexakit fabrica banco planificar`';

const nombreDe = (c: Candidato): string => (c.esfuerzo === null ? c.modelo : `${c.modelo} ${c.esfuerzo}`);

/** `true` si el par está en el catálogo vivo: Codex con uno de sus esfuerzos y Antigravity sin esfuerzo aparte. */
function parVivo(c: Candidato, catalogos: Catalogos): boolean {
  if (c.ia === 'claude' || (c.ia === 'antigravity' && c.esfuerzo !== null)) return false;
  return descarte(c, catalogos) === null;
}

/**
 * Candidatos de una estación externa: los de la tabla manual, en su orden, y después los pares vivos del catálogo
 * que tienen fila de evidencia para la estación. Sin repetidos.
 */
function candidatosConEvidencia(
  estacion: NombreEstacion,
  manual: readonly Candidato[],
  cfg: ConfigEstacion | undefined,
  catalogos: Catalogos,
  evidencia: Evidencia,
): Candidato[] {
  const medidos: Candidato[] = [];
  for (const fila of evidencia.filas) {
    if (fila.estacion !== estacion) continue;
    // Un esfuerzo fijado en la configuración también vale para los modelos que solo aparecen en la evidencia.
    if (fila.ia === 'codex' && cfg?.esfuerzo !== undefined && fila.esfuerzo !== cfg.esfuerzo) continue;
    const candidato: Candidato = { ia: fila.ia, modelo: fila.modelo, esfuerzo: fila.esfuerzo };
    if (parVivo(candidato, catalogos)) medidos.push(candidato);
  }
  const vistos = new Set<string>();
  return [...manual, ...medidos].filter((c) => {
    const k = clave(c);
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  });
}

/**
 * Propone el recorrido: qué estaciones se activan con este diff, y qué IA, modelo y esfuerzo usa cada una.
 * Las estaciones externas se deciden con la evidencia medida y el criterio global bajo `home`.
 * Sin datos manda la tabla manual, y la configuración del repo
 * (`ia` o `modelo` fijados) manda siempre. Las estaciones de Claude siguen la tabla.
 */
export async function proponer(entrada: {
  raiz: string;
  base: string;
  foco?: string;
  catalogos: Catalogos;
  /** Carpeta personal donde vive `~/.nexakit`; por defecto la de la persona. */
  home?: string;
  /** Instante con el que se mide la caducidad de la evidencia; por defecto, ahora. */
  ahora?: Date;
  /** Todas las estaciones aunque el cambio sea pequeño. */
  completa?: boolean;
}): Promise<Recorrido> {
  const { raiz, base, foco, catalogos, home = os.homedir(), ahora = new Date(), completa = false } = entrada;
  const config = await cargarConfig(raiz);
  const diff = await leerDiff(raiz, base);
  const categorias = clasificar(diff.archivos, config);
  const [{ evidencia, aviso: avisoEvidencia }, { criterio, revisionCruzada }] = await Promise.all([
    cargar(home, ahora),
    leerPreferencias(home),
  ]);

  // Los que empiezan por el nombre de una estación se retiran con ella.
  let avisosEstaciones: string[] = [];
  const cuotas = leerCuotas(home);
  const agotadas = new Map<IA, string>();
  const instante = ahora.getTime();
  for (const ia of IAExterna.options) {
    const { agotadaHasta, ventanaAgotada, porcentajeUsado, reinicio } = estadoCuota(cuotas[ia], instante);
    if (agotadaHasta !== undefined) agotadas.set(ia, sinCuota(ia, agotadaHasta, ventanaAgotada, instante));
    else if (porcentajeUsado !== undefined && porcentajeUsado >= UMBRAL_CUOTA_BAJA) {
      avisosEstaciones.push(pocaCuota(ia, porcentajeUsado, reinicio, instante));
    }
  }
  let usoEvidencia = false;

  function proponerEstacion(estacion: NombreEstacion, revisionDe?: IAExterna): EstacionRecorrido {
    const cfg = config.estaciones?.[estacion];
    const nombre = claveEstacion(estacion, revisionDe);
    const regla = ACTIVACION[estacion];
    const omitida = (razon: string): EstacionRecorrido => ({ estacion, descartes: [], ...omitidaPor(razon) });
    if (cfg?.activa === false) return omitida('desactivada en la configuración');
    const porDiff = regla.categoria === null || categorias.has(regla.categoria);
    if (!porDiff && cfg?.activa !== true) return omitida(regla.sinActivar);
    const motivo = revisionDe !== undefined ? 'revisión cruzada de código' : porDiff ? regla.motivo : 'activada en la configuración';

    const descartes: string[] = [];
    const descartesCuota = new Set<string>();
    function descartar(c: Candidato): string | null {
      const agotada = agotadas.get(c.ia);
      if (agotada === undefined) return descarte(c, catalogos);
      descartesCuota.add(agotada);
      return agotada;
    }
    const manual = candidatosDe(estacion, revisionDe === undefined ? cfg : undefined, descartes, revisionDe);
    const propuesta = (c: Candidato, explicacion: string, calidad: number | null): EstacionRecorrido => {
      for (const aviso of descartesCuota) avisosEstaciones.push(`${aviso}. En ${nombre} se usa ${c.ia} (${nombreDe(c)})`);
      return {
        estacion,
        ...(revisionDe === undefined ? {} : { revisionDe }),
        ia: c.ia,
        modelo: c.modelo,
        // Antigravity lleva el esfuerzo dentro del id del modelo.
        esfuerzo: c.ia === 'antigravity' ? null : c.esfuerzo,
        motivo,
        descartes,
        explicacion,
        calidad,
        ordenesPermitidas: ordenesDe(estacion, c.ia, cfg),
        estado: 'propuesta',
      };
    };
    const sinModelo = (): EstacionRecorrido => {
      for (const aviso of descartesCuota) avisosEstaciones.push(`${aviso}. En ${nombre} no hay otro candidato disponible`);
      return { ...omitida(motivo), descartes, explicacion: 'ningún candidato está disponible en el catálogo', estado: 'sin-modelo' };
    };
    function delCatalogo(): Candidato[] {
      const candidatos: Candidato[] = [];
      for (const ia of revisionDe === undefined ? IAExterna.options : [revisionDe]) {
        if (agotadas.has(ia)) continue;
        for (const { modelo, esfuerzos } of catalogos[ia] ?? []) {
          if (ia === 'antigravity') candidatos.push({ ia, modelo, esfuerzo: null });
          else for (const esfuerzo of esfuerzos) {
            if (cfg?.esfuerzo === undefined || esfuerzo === cfg.esfuerzo) candidatos.push({ ia, modelo, esfuerzo });
          }
        }
      }
      return candidatos;
    }

    const fijada = cfg?.ia !== undefined || cfg?.modelo !== undefined;
    if (revisionDe === undefined && (fijada || manual[0]?.ia === 'claude')) {
      // Lo fijado en la configuración y las estaciones de Claude no se deciden por evidencia: manda la tabla.
      for (const c of manual) {
        const razon = descartar(c);
        if (razon !== null) {
          descartes.push(razon);
          continue;
        }
        if (!fijada) return propuesta(c, NOTA_CLAUDE, null);
        const cumple = (cfg?.ia === undefined || c.ia === cfg.ia) && (cfg?.modelo === undefined || c.modelo === cfg.modelo);
        return propuesta(c, cumple ? NOTA_FIJADA : `${NOTA_FIJADA} no está disponible; se usa ${nombreDe(c)} de la tabla`, null);
      }
      if (descartesCuota.size > 0) {
        const alternativa = delCatalogo()[0];
        if (alternativa !== undefined) return propuesta(alternativa, 'se usa el orden del catálogo por falta de cuota', null);
      }
      return sinModelo();
    }

    const disponibles: Candidato[] = [];
    for (const c of candidatosConEvidencia(estacion, manual, revisionDe === undefined ? cfg : undefined, catalogos, evidencia)) {
      if (revisionDe !== undefined && c.ia !== revisionDe) continue;
      const razon = descartar(c);
      if (razon === null) disponibles.push(c);
      else descartes.push(razon);
    }
    // Una revisión cruzada o una estación que perdió sus candidatos por cuota puede recurrir al catálogo.
    const porCatalogo = disponibles.length === 0 && (revisionDe !== undefined || descartesCuota.size > 0);
    if (porCatalogo) disponibles.push(...delCatalogo());
    if (disponibles.length === 0) return sinModelo();

    usoEvidencia = true;
    const riesgo = riesgoDe(categorias, estacion);
    const decision = elegir({ estacion, riesgo, candidatos: disponibles, evidencia, criterio });
    if (decision.sinDatos) {
      const fuente = porCatalogo ? 'el orden del catálogo' : 'la tabla manual';
      avisosEstaciones.push(`${nombre}: sin datos medidos: ejecuta el banco con \`nexakit fabrica banco planificar\`; mientras, se usa ${fuente}`);
    } else if (!decision.alcanzaUmbral) {
      avisosEstaciones.push(
        `${nombre}: ningún modelo alcanza la calidad que pide el riesgo ${riesgo} (${String(UMBRALES[riesgo]).replace('.', ',')}): ${ORDEN_BANCO} para medir más`,
      );
    }
    const explicacion = porCatalogo ? decision.explicacion.replace('la tabla manual', 'el orden del catálogo') : decision.explicacion;
    return propuesta(decision.eleccion, explicacion, decision.calidad);
  }

  /**
   * Lo que se quita en un cambio pequeño. Queda la revisión de Claude, las estaciones que se activan por algo concreto
   * (seguridad, interfaz) o que pide la configuración, y una externa: pruebas o documentación si solo cambia eso y, si
   * no, la revisión cruzada más barata que baste, mejor de una IA que no esté ya en el recorrido. Sin ninguna
   * externa que mire el cambio no se quita nada.
   */
  function estacionesQueSobran(todas: readonly EstacionRecorrido[], lineas: number): EstacionRecorrido[] {
    const propuestas = todas.filter((e) => e.estado === 'propuesta');
    const cruzadas = propuestas.filter((e) => e.revisionDe !== undefined);
    const quitables = propuestas.filter((e) => (e.estacion === 'pruebas' || e.estacion === 'documentacion') && config.estaciones?.[e.estacion] === undefined);
    if (lineas === 0) {
      const propia = !categorias.has('pruebas') ? 'documentacion' : categorias.has('docs') ? null : 'pruebas';
      if (propuestas.some((e) => e.estacion === propia && e.ia !== 'claude')) return [...quitables.filter((e) => e.estacion !== propia), ...cruzadas];
    }
    if (cruzadas.length === 0) return [];
    const ocupadas = new Set(propuestas.filter((e) => e.revisionDe === undefined && !quitables.includes(e)).map((e) => e.ia));
    const libres = cruzadas.filter((e) => !ocupadas.has(e.ia));
    const candidatos = (libres.length > 0 ? libres : cruzadas).map((e) => ({ ia: e.ia as IA, modelo: e.modelo as string, esfuerzo: e.esfuerzo }));
    const { eleccion } = elegir({ estacion: 'codigo', riesgo: riesgoDe(categorias, 'codigo'), candidatos, evidencia, criterio });
    return [...quitables, ...cruzadas.filter((e) => e.ia !== eleccion.ia)];
  }

  const estaciones: EstacionRecorrido[] = [];
  for (const estacion of NOMBRES_ESTACION) {
    const principal = proponerEstacion(estacion);
    estaciones.push(principal);
    if (estacion !== 'codigo' || principal.estado === 'omitida' || !revisionCruzada) continue;
    for (const ia of IAExterna.options) {
      if (principal.ia === ia) continue;
      const agotada = agotadas.get(ia);
      if (agotada !== undefined) {
        avisosEstaciones.push(`Se omite la revisión cruzada de código: ${agotada}`);
        continue;
      }
      const revision = proponerEstacion(estacion, ia);
      if (revision.estado === 'propuesta') estaciones.push(revision);
      else avisosEstaciones.push(`Se omite la revisión cruzada de código con ${nombreCuota(ia)}: no hay modelos disponibles`);
    }
  }

  const avisos: string[] = [];
  const lineas = completa || categorias.has('critica') || categorias.has('caliente') ? null : await lineasSiEsPequeno(raiz, diff);
  const sobran = lineas === null ? [] : estacionesQueSobran(estaciones, lineas);
  if (sobran.length > 0) {
    const medida = lineas === 0 ? 'sin líneas de código' : lineas === 1 ? '1 línea de código' : `${lineas} líneas de código`;
    avisos.push(`Cambio pequeño (${medida}): revisión corta. Si toca algo delicado, propón de nuevo con --completa (completa: true en la herramienta)`);
    for (const e of sobran) {
      const nombre = claveEstacion(e.estacion, e.revisionDe);
      avisosEstaciones = avisosEstaciones.filter((aviso) => !aviso.startsWith(`${nombre}: `) && !aviso.includes(`. En ${nombre} `));
      Object.assign(e, omitidaPor(`cambio pequeño: ${medida}`));
    }
  }
  if (usoEvidencia) {
    if (avisoEvidencia !== null) avisos.push(avisoEvidencia);
    const vivos = Object.fromEntries(
      (Object.entries(catalogos) as Array<[IA, NonNullable<Catalogos[IA]>]>).map(([ia, catalogo]) => [ia, catalogo.map((m) => m.modelo)]),
    );
    const caducidad = evidencia.filas.length === 0 ? null : caducada(evidencia, vivos, ahora);
    if (caducidad?.caducada === true) avisos.push(`La evidencia está caducada (${caducidad.motivos.join('; ')}): ${ORDEN_BANCO}`);
  }
  avisos.push(...avisosEstaciones);

  const recorrido: Recorrido = {
    huella: calcularHuella({
      head: diff.head,
      diffSha256: diff.sha256,
      base: diff.base,
      basePedida: base,
      foco,
      estaciones,
    }),
    head: diff.head,
    base: diff.base,
    basePedida: base,
    diffSha256: diff.sha256,
    estaciones,
    coste: calcularCoste(estaciones),
    catalogos: { claude: catalogoClaudeDeLaTabla(), ...catalogos },
    avisos,
  };
  if (foco !== undefined) recorrido.foco = foco;
  return recorrido;
}

function validarEleccion(estacion: string, ia: IA, modelo: string, esfuerzo: string | null, catalogos: Catalogos): void {
  const entrada = catalogos[ia]?.find((m) => m.modelo === modelo);
  if (entrada === undefined) {
    throw new ErrorFabrica(`El modelo ${modelo} no está en el catálogo de ${ia} (estación ${estacion})`);
  }
  if (ia === 'codex') {
    if (esfuerzo === null || !entrada.esfuerzos.includes(esfuerzo)) {
      const admitidos = entrada.esfuerzos.join(', ') || 'ninguno';
      throw new ErrorFabrica(
        `El modelo ${modelo} de codex no admite el esfuerzo ${esfuerzo ?? '(sin indicar)'}; admite: ${admitidos}`,
      );
    }
  } else if (esfuerzo !== null) {
    throw new ErrorFabrica(`${ia} no usa esfuerzo aparte (estación ${estacion}); ${ia === 'antigravity' ? 'va dentro del id del modelo' : 'se elige el subagente'}`);
  }
}

/**
 * Aplica los cambios de la persona sin modificar el recorrido original y recalcula la
 * huella. Lanza `ErrorFabrica` si la estación no existe o la elección no está en el catálogo.
 */
export function aplicarCambios(recorrido: Recorrido, cambios: CambioRecorrido[]): Recorrido {
  const estaciones = structuredClone(recorrido.estaciones);
  for (const cambio of cambios) {
    const actual = estaciones.find((e) => claveEstacion(e.estacion, e.revisionDe) === cambio.estacion);
    if (actual === undefined) throw new ErrorFabrica(`La estación ${cambio.estacion} no existe en el recorrido`);

    if (cambio.quitar === true) {
      const quitar = actual.revisionDe === undefined ? estaciones.filter((e) => e.estacion === actual.estacion) : [actual];
      for (const e of quitar) Object.assign(e, omitidaPor('quitada por la persona'));
      continue;
    }
    if (cambio.ia === undefined && cambio.modelo === undefined && cambio.esfuerzo === undefined) continue;

    const ia = cambio.ia ?? actual.ia;
    const modelo = cambio.modelo ?? actual.modelo;
    if (ia === null || modelo === null) {
      throw new ErrorFabrica(`Para activar la estación ${cambio.estacion} indica la IA y el modelo`);
    }
    if (actual.revisionDe !== undefined && ia !== actual.revisionDe) {
      throw new ErrorFabrica(`La revisión ${cambio.estacion} usa ${actual.revisionDe}`);
    }
    const mismaIa = ia === actual.ia;
    const mismoModelo = modelo === actual.modelo;
    const esfuerzo = cambio.esfuerzo ?? (mismaIa && mismoModelo ? actual.esfuerzo : null);
    validarEleccion(cambio.estacion, ia, modelo, esfuerzo, recorrido.catalogos);
    Object.assign(actual, {
      ia,
      modelo,
      esfuerzo,
      // Solo se conserva lo que la persona vio en la propuesta y sigue valiendo para la IA nueva:
      // quien sigue en Codex mantiene sus órdenes; quien llega a Codex desde otra IA no recibe ninguna.
      // Para tener órdenes nuevas hay que volver a proponer.
      ordenesPermitidas: ia === 'codex' && actual.ia === 'codex' ? actual.ordenesPermitidas : [],
      motivo: 'cambiada por la persona',
      explicacion: 'elegida por la persona',
      calidad: null,
      estado: 'propuesta',
    } satisfies Partial<EstacionRecorrido>);
  }
  const iasCodigo = estaciones.filter((e) => e.estacion === 'codigo' && e.estado === 'propuesta').map((e) => e.ia);
  if (new Set(iasCodigo).size !== iasCodigo.length) {
    throw new ErrorFabrica('La estación codigo solo admite una ejecución por IA');
  }
  return {
    ...recorrido,
    estaciones,
    huella: calcularHuella({ ...recorrido, estaciones }),
    coste: calcularCoste(estaciones),
  };
}

/**
 * Comprueba que el recorrido sigue siendo el aprobado: la huella corresponde a su
 * contenido y el `HEAD` y el diff actuales son los mismos con los que se propuso.
 */
export async function comprobarHuella(recorrido: Recorrido, raiz: string): Promise<void> {
  if (calcularHuella(recorrido) !== recorrido.huella) throw new ErrorFabrica(MENSAJE_HUELLA);
  const actual = await leerDiff(raiz, recorrido.basePedida);
  if (actual.head !== recorrido.head || actual.sha256 !== recorrido.diffSha256) {
    throw new ErrorFabrica(MENSAJE_HUELLA);
  }
}
