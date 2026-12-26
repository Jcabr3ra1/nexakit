// Lo que pasa al acabar un turno: avisar a la persona si llevaba rato esperando y no dejar que se dé por terminado un
// cambio de código que nadie ha ejecutado. Las dos reglas prefieren callar.
import { preguntaFinal, primeraFrase } from './hilo.js';

/** Con menos espera la persona sigue delante y el aviso solo molestaría. */
export const ESPERA_PARA_AVISAR_MS = 3 * 60 * 1000;

const CODIGO = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|kts|cs|php|rb|swift|c|cc|cpp|h|hpp|vue|svelte|astro|sql|sh|ps1|mq[45]|dart|scala|ex|exs)$/iu;
export const esCodigo = (ruta) => CODIGO.test(String(ruta ?? ''));

// Ejecutar algo, lo que sea, ya es comprobar: la lista es amplia para no pedir lo que sí se hizo. Solo se mira la orden, no
// sus argumentos: `git diff test/a.js` lee.
const EJECUTORES = new Set(('node deno bun bunx npx npm pnpm yarn tsx ts-node python py pytest uv poetry tsc jest vitest mocha eslint ruff mypy playwright cypress cargo rustc '
  + 'go mvn mvnw gradle gradlew dotnet java javac kotlin gcc g++ clang clang++ cc c++ php phpunit composer ruby rspec rake bundle perl swift flutter dart mix elixir make cmake '
  + 'ctest tox nox pipenv conda msbuild sqlcmd winpty wsl rscript zig nodemon swiftc kotlinc docker docker-compose curl wget psql mysql sqlite bash sh zsh pwsh powershell cmd just task invoke-webrequest invoke-restmethod invoke-pester').split(' '));
const LEEN = new Set(('git gh ls dir cat type head tail less more grep rg find fd echo printf sed awk cd pwd mkdir cp mv rm touch chmod diff wc sort uniq which where code tree stat '
  + '[ test get-content get-childitem get-item select-string write-output write-host set-location test-path new-item remove-item copy-item move-item').split(' '));
const ANTES_DE_LA_ORDEN = /^(?:[\s({!"]+|\$?[\w:]+\s?=\s+|\w+=(?:"[^"]*"|'[^']*'|\S*)\s+|(?:sudo|env)\s+(?:-\S+\s+(?:[^\s-]\S*\s+(?=\S+\s))?)*|(?:do|then|else|if|while|time|nice|nohup|exec|call|start|xargs)\s+|timeout\s+\S+\s+)+/iu;
const PALABRA_DE_COMPROBAR = /\s(?:tests?|lint|typecheck|build|validate|check)(?=\s|$)/iu;

function ejecutaAlgo(comando) {
  // También lo que va dentro de `$(…)`.
  return comando.split(/&&|\|\||[;|&\n`]|[$<]\(/u).some((trozo) => {
    const orden = trozo.replace(ANTES_DE_LA_ORDEN, '').trim();
    const [, citada, suelta] = /^(?:["']([^"']+)["']|(\S+))/u.exec(orden) ?? [];
    const programa = citada ?? suelta;
    if (!programa) return false;
    const nombre = programa.split(/[\\/]/u).at(-1).toLowerCase().replace(/["')]+$/u, '').replace(/\.(?:exe|cmd|bat)$/u, '');
    if (LEEN.has(nombre)) return false;
    if (EJECUTORES.has(nombre) || EJECUTORES.has(nombre.replace(/[\d.]+$/u, '')) || nombre.startsWith('metaeditor')) return true;
    // Un programa llamado por su ruta (`./x`), un guion o una orden desconocida que dice que comprueba.
    return /[\\/]/u.test(programa) || /^\$\w+$/u.test(programa) || /\.(?:sh|ps1|py|js|mjs|bat|cmd|exe)$/iu.test(programa) || PALABRA_DE_COMPROBAR.test(orden);
  });
}

// Un subagente no cuenta por lanzarlo: lo que ejecuta pasa también por aquí.
const HERRAMIENTA_QUE_COMPRUEBA = /^mcp__.*(?:chrome|browser|playwright|preview)/iu;
export const compruebaAlgo = (e) =>
  e.tool === 'Bash' || e.tool === 'PowerShell' ? ejecutaAlgo(String(e.command ?? '')) : HERRAMIENTA_QUE_COMPRUEBA.test(e.tool);

const letra = '\\p{L}';
const HECHO = `(?<!${letra})(?:list[oa]s?|terminad[oa]s?|hech[oa]s?|arreglad[oa]s?|corregid[oa]s?|solucionad[oa]s?|resuelt[oa]s?|implementad[oa]s?|a[ñn]adid[oa]s?|ya (?:est[áa]n?|funciona|qued[óa])|funciona|done|fixed|finished|completed?|implemented|works)(?!${letra})`;
const TERMINADO = new RegExp(HECHO, 'iu');
// «De hecho», «la lista» y «no está terminado» no dan nada por hecho.
const NO_ES_TERMINAR = new RegExp(`(?<!${letra})(?:de hecho|(?:la|una|esta|esa|en|las|unas) listas?)(?!${letra})|(?:(?<!${letra})(?:no|not|sin)(?!${letra})|n['’]t(?!${letra}))[^.,;:\\n]{0,25}?${HECHO}`, 'giu');
const COMPROBAR = '(?:comprob|comprueb|prob(?!lem|abl)|prueb|verifi[cq]|ejecut|compil)';
const LO_ADMITE = new RegExp([
  `sin (?:comprobar|probar|verificar|ejecutar|pruebas)|pru[ée]b(?:a|e)l[oa]`,
  // «No lancé los tests», pero no «no falla ningún test».
  `(?<!${letra})no [^.\\n]{0,20}(?:lan[zc]|pas[éea]|hic|hech|puest)[^.\\n]{0,20}(?:prueba|test)`,
  `(?<!${letra})no (?:(?:l[oa]s?|se|me|he|ha|han|hemos|pude|puedo|est[áa]n?) ){0,3}(?:[^.\\n]{0,20} )?(?:${COMPROBAR}|corr(?:[íi]|ieron|ido|er)(?!${letra}))`,
  `(?:falt|pendiente|qued${letra}* (?:por|sin))${letra}*[^.\\n]{0,30}(?:${COMPROBAR}|pasar)`,
  'todav[íi]a no|a[úu]n no|untested',
  `(?:(?<!${letra})not|n['’]t)[^.\\n]{0,20}(?:test|verif|run|ran|check|execut)`,
].join('|'), 'iu');

/** «¿Lo pruebo yo? Avísame.» sigue siendo una pregunta; «¿Qué cambié? El total ya funciona.», no. */
function preguntaAlFinal(texto) {
  const parrafo = texto.trim().split(/\n\s*\n/u).at(-1);
  const resto = /\?(?=\s|[)"'»”*_`]|$)([^?]*)$/u.exec(parrafo)?.[1];
  return resto !== undefined && !TERMINADO.test(resto);
}

/** `true` si la respuesta da por terminado un cambio de código que nadie ejecutó y no lo reconoce. */
export const daPorHechoSinComprobar = (texto) =>
  TERMINADO.test(texto.replace(NO_ES_TERMINAR, ' ')) && !LO_ADMITE.test(texto) && !preguntaAlFinal(texto);

export const pedirComprobacion = (archivos) =>
  `nexakit: cambiaste código (${archivos.slice(-4).join(', ')}) y después no terminó bien ninguna comprobación. Antes de darlo por terminado, ejecuta la comprobación que corresponda (pruebas, compilación o el propio programa). Si no se puede o no hace falta, dilo en una línea en tu respuesta. No repitas el resto del mensaje.`;

// Un servidor de desarrollo no acaba nunca: no cuenta como trabajo pendiente. Se miran palabras enteras, no rutas, y nada
// de lo que va tras `--`.
const NO_ACABA = /^(?:--)?(?:(?!build|test|lint)[\w-]+:)?(?:dev|serve|server|start|watch|preview|runserver)(?::[\w-]+)?$|^(?:.*[\\/])?server\.[cm]?[jt]s$|^http\.server$|^tail$/iu;
const noAcaba = (comando) => comando.split(/\s--\s/u)[0].split(/[\s"'();&|]+/u).some((palabra) => NO_ACABA.test(palabra));
/** Cuántas tareas en segundo plano van a terminar y despertar a Claude. */
export const pendientesDe = (tareas) => (tareas ?? []).filter((t) => t.type !== 'monitor' && !noAcaba(t.command ?? '')).length;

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
