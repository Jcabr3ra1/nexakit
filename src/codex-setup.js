import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoSymlinkAncestors, within } from './safe-paths.js';
import { shellQuote } from './shell-quote.js';
import { esOrdenEstable } from './stable-command.js';
import { rutaEstable } from './stable-install.js';

// Una ruta que cmd.exe y PowerShell leen igual sin comillas. Solo ASCII: cmd.exe no lee los .cmd en UTF-8, y con una ñ en
// la carpeta personal `nexakit.cmd` no encuentra nexakit.
const SIN_COMILLAS = /^[A-Za-z0-9\\:._~-]+$/u;

export function buildCodexHookCommand({ executable = process.execPath,
  entrypoint = rutaEstable(fileURLToPath(new URL('../bin/nexakit.js', import.meta.url))), platform = process.platform,
  systemRoot = process.env.SystemRoot ?? 'C:\\Windows', existeOrden = esOrdenEstable } = {}) {
  const pathApi = platform === 'win32' ? path.win32 : path;
  for (const value of [executable, entrypoint]) {
    if (!pathApi.isAbsolute(value) || /[\0\r\n]/u.test(value)) throw new Error('El hook requiere rutas absolutas seguras.');
  }
  if (platform === 'win32') {
    // cmd expands percent variables and delayed ! expansions even inside quotes; PowerShell, $ and backticks, and it
    // takes typographic quotes as plain ones.
    if ([executable, entrypoint].some(value => /[%!"$`\u2018-\u201E\r\n]/u.test(value))) throw new Error('Ruta incompatible con quoting seguro en Windows.');
    // Codex lanza los hooks con cmd.exe o con PowerShell, según la sesión. En PowerShell una orden que empieza por comillas
    // es un error de sintaxis: el hook fallaba y Codex seguía adelante. Las dos formas de abajo valen en ambos.
    const estable = entrypoint.replace(/(\.nexakit)\\actual\\bin\\nexakit\.js$/u, '$1\\nexakit.cmd');
    if (estable !== entrypoint && SIN_COMILLAS.test(estable) && existeOrden(estable)) return `${estable} codex hook`;
    // Con su ruta completa: por el nombre, cmd.exe usaría antes un `powershell.cmd` de la carpeta del proyecto.
    const powershell = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    if (!SIN_COMILLAS.test(powershell)) throw new Error('Ruta incompatible con quoting seguro en Windows.');
    const literal = value => `'${value.replaceAll("'", "''")}'`;
    return `${powershell} -NoProfile -Command "& ${literal(executable)} ${literal(entrypoint)} codex hook"`;
  }
  return `${shellQuote(executable)} ${shellQuote(entrypoint)} codex hook`;
}

// Las órdenes de cualquier shell llegan como `Bash`; los cambios de archivos, como `apply_patch`.
const MATCHERS = { PreToolUse: '^(?:Bash|apply_patch)$', PostToolUse: '^Bash$' };

export async function prepareCodex({ outputDirectory, apply = false, homeDirectory = os.homedir(),
  codexHome, projectRoot = process.cwd(), environment = process.env } = {}) {
  if (apply && !outputDirectory) throw new Error('--apply requiere --salida.');
  const destination = outputDirectory ? path.resolve(outputDirectory) : null;
  if (destination) {
    const protectedRoots = [path.join(homeDirectory, '.codex'), path.join(projectRoot, '.codex'),
      codexHome ?? environment.CODEX_HOME].filter(Boolean);
    if (protectedRoots.some(root => within(root, destination))) throw new Error('El paquete debe quedar fuera de la configuración activa de Codex.');
    await assertNoSymlinkAncestors(destination);
  }
  const command = buildCodexHookCommand();
  const events = ['PostModelRequest', 'SessionStart', 'PreCompact', 'PostCompact', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop'];
  const statusLine = ['model-with-reasoning', 'context-remaining', 'five-hour-limit', 'weekly-limit',
    'total-input-tokens', 'total-output-tokens', 'git-branch'];
  // Sin topes: ni tool_output_token_limit ni max_concurrent_threads_per_session. Codex usa sus valores por defecto,
  // porque limitar la salida o los subagentes hacía que las IA trabajaran peor y más lento.
  const config = `[tui]\nstatus_line = ${JSON.stringify(statusLine)}\n`;
  const hooks = { hooks: Object.fromEntries(events.map(event => [event, [{
    ...(MATCHERS[event] ? { matcher: MATCHERS[event] } : {}),
    // Codex espera 600 s por defecto: un freno colgado pararía la orden diez minutos.
    hooks: [{ type: 'command', command, ...(event === 'PreToolUse' ? { timeout: 10 } : {}) }],
  }]])) };
  const readme = `# Paquete Codex: activación manual\n\nVista previa de configuración; no se activa automáticamente.\nRevisa y fusiona config.toml y hooks.json manualmente en tu CODEX_HOME.\nVerifica primero que tu versión de Codex admite estos eventos y claves.\nConfía los hooks mediante /hooks; no omitas sus confirmaciones.\nNo se garantiza compatibilidad de todos los clientes ni se cambian modelos.\nLa barra nativa muestra modelo/esfuerzo, contexto, límites y tokens cuando están disponibles.\nUsa /statusline para ordenar campos; en terminales estrechas Codex recorta los últimos.\nSessionStart pasa lo último que se pidió a Claude Code en ese proyecto; se apaga con nexakit sesion --desactivar hilo.\nUserPromptSubmit recomienda localmente según la tarea mediante avisos; no cambia el modelo.\nUsa /model para aplicar una recomendación y /status para verificar el estado activo.\nEl comando del hook usa rutas absolutas: regenera el paquete si mueves NexaKit o Node.\n\nCompara muestras JSON con task, quality: { passed: true } y measurements\n(normalizeMeasurement: id, agent, phase, model, source y contadores).\nSolo se calculan porcentajes con cobertura completa y procedencia comparable.\n`;
  const liveHooks = '\n## Guardarraíles\n\nPreToolUse frena órdenes que borran trabajo, datos o infraestructura, secretos y archivos sensibles (también en los parches) y mensajes de commit fuera de formato, con las reglas de nexakit-guardarrailes.\nPara tener solo los guardarraíles, copia solo el evento PreToolUse.\nNo es una barrera completa: no lee scripts ni archivos .sql, Codex no pasa todas sus herramientas por los hooks y, si el hook falla, la orden sigue.\n\n## Salidas y subagentes\n\nEl paquete no fija tool_output_token_limit ni max_concurrent_threads_per_session: Codex usa sus valores por defecto.\nEl recorte de salidas es opcional y está apagado por defecto: actívalo con nexakit ahorro --activar.\nCon el ahorro activo, PreToolUse envuelve comandos simples POSIX de pruebas/build/lint con el wrapper de salida.\nNo interpreta comandos compuestos ni shell general, no eleva permisos y no ejecuta el comando desde el hook.\nPostToolUse mantiene cobertura adicional; su sustitución depende del cliente.\nSin estado explícito informa exit_code desconocido; no acredita éxito.\nNEXAKIT_SALIDA=completa evita la reescritura y el recorte. Los logs privados pueden contener datos sensibles.\nSubagentStart/Stop registran solo metadatos; consulta nexakit codex actividad.\nAl combinar una instalación existente, conserva los hooks ajenos, agrega los eventos que falten y sustituye las entradas anteriores de NexaKit por las nuevas.\nRevisa y confía los hooks nuevos con /hooks: el paquete no modifica la confianza.\n';
  const files = { 'config.toml': config, 'hooks.json': JSON.stringify(hooks, null, 2) + '\n', 'README.md': readme + liveHooks };
  if (apply) {
    // mkdir is exclusive; no recursive creation and no overwrites of an existing destination.
    await fs.mkdir(destination, { mode: 0o700 });
    for (const [name, contents] of Object.entries(files)) {
      await fs.writeFile(path.join(destination, name), contents, { flag: 'wx', mode: 0o600 });
    }
  }
  return { applied: apply, outputDirectory: destination, files,
    limitations: ['Activación manual; comprueba compatibilidad con tu versión de Codex.'] };
}
