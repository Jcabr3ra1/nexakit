// Lo que pasa al acabar un turno: avisar a la persona si llevaba rato esperando y no dejar que se dé por terminado un
// cambio de código que nadie ha ejecutado. Las dos reglas prefieren callar.
import { preguntaFinal, primeraFrase } from './hilo.js';

/** Con menos espera la persona sigue delante y el aviso solo molestaría. */
export const ESPERA_PARA_AVISAR_MS = 3 * 60 * 1000;

const CODIGO = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|kts|cs|php|rb|swift|c|cc|cpp|h|hpp|vue|svelte|astro|sql|sh|ps1|mq[45]|dart|scala|ex|exs)$/iu;
export const esCodigo = (ruta) => CODIGO.test(String(ruta ?? ''));

// Ejecutar algo, lo que sea, ya es comprobar: la lista es amplia para no pedir lo que sí se hizo.
const EJECUTA = /(?<![\w./-])(?:node|deno|bun|npx|npm|pnpm|yarn|python3?|py|pytest|uv|poetry|tsc|jest|vitest|mocha|eslint|ruff|mypy|playwright|cypress|cargo|go|mvnw?|gradlew?|dotnet|php|phpunit|composer|rspec|rake|bundle|swift|flutter|dart|mix|make|cmake|docker|curl|psql|sqlite3|metaeditor\w*)(?:\.(?:cmd|exe|bat))?(?=\s|$)|\b(?:test|tests|lint|typecheck|build|validate)\b|Invoke-(?:WebRequest|RestMethod|Pester)/iu;
const HERRAMIENTA_QUE_COMPRUEBA = /^(?:Agent|Task|Skill|LSP|mcp__.*(?:chrome|browser|playwright|preview).*)$/iu;
export const compruebaAlgo = (e) =>
  e.tool === 'Bash' || e.tool === 'PowerShell' ? EJECUTA.test(String(e.command ?? '')) : HERRAMIENTA_QUE_COMPRUEBA.test(e.tool);

const letra = '\\p{L}';
const TERMINADO = new RegExp(
  `(?<!${letra})(?:list[oa]s?|terminad[oa]s?|hech[oa]s?|arreglad[oa]s?|corregid[oa]s?|solucionad[oa]s?|resuelt[oa]s?|implementad[oa]s?|a[ñn]adid[oa]s?|ya (?:est[áa]n?|funciona|qued[óa])|funciona|done|fixed|finished|completed?|implemented|works)(?!${letra})`, 'iu');
const LO_ADMITE = new RegExp(
  `sin (?:comprobar|probar|verificar|ejecutar)|(?<!${letra})no (?:l[oa]s? |se )?(?:he|ha|han|pude|puedo|est[áa]n?)[^.\\n]{0,30}(?:comprob|prob|verific|ejecut|compil)|falt${letra}*[^.\\n]{0,30}(?:comprob|prob|verific|ejecut|pasar|compil)|todav[íi]a no|a[úu]n no|(?:not|n't)[^.\\n]{0,20}(?:test|verif|run|ran|check)|untested`, 'iu');

/** `true` si la respuesta da por terminado un cambio de código que nadie ejecutó y no lo reconoce. */
export const daPorHechoSinComprobar = (texto) => TERMINADO.test(texto) && !LO_ADMITE.test(texto) && preguntaFinal(texto) === '';

export const pedirComprobacion = (archivos) =>
  `nexakit: cambiaste código (${archivos.slice(-4).join(', ')}) y después no se ejecutó nada que lo compruebe. Antes de darlo por terminado, ejecuta la comprobación que corresponda (pruebas, compilación o el propio programa). Si no se puede o no hace falta, dilo en una línea en tu respuesta. No repitas el resto del mensaje.`;

// Un servidor de desarrollo no acaba nunca: no cuenta como trabajo pendiente.
const NO_ACABA = /\b(?:dev|serve|server|start|watch|preview|runserver|tail)\b/iu;
/** Cuántas tareas en segundo plano van a terminar y despertar a Claude. */
export const pendientesDe = (tareas) => (tareas ?? []).filter((t) => t.type !== 'monitor' && !NO_ACABA.test(t.command ?? '')).length;

/** Aviso para una persona que lleva rato esperando, o `null`. */
export function avisoFinal({ reason, answer, esperaMs, enSegundoPlano }) {
  if (!(esperaMs >= ESPERA_PARA_AVISAR_MS)) return null;
  if (reason === 'error') return 'Se cortó por un error. Vuelve a la sesión para seguir.';
  if (reason !== 'answer') return null;
  const pregunta = preguntaFinal(answer);
  if (pregunta) return `Necesita tu respuesta: ${pregunta}`;
  // Con trabajo en segundo plano el turno acaba, pero la tarea no: ya se avisará.
  if (enSegundoPlano > 0) return null;
  const frase = primeraFrase(answer);
  return frase ? `Ha terminado: ${frase}` : 'Ha terminado.';
}
