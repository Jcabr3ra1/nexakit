import { motivoBash, motivoEscritura, motivoPowerShell } from '../plugins/nexakit-guardarrailes/hooks/guardarrailes.js';

const denegar = motivo => ({ hookSpecificOutput: {
  hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: motivo,
} });

/** Destinos de un parche de Codex, con las líneas que añade a cada uno. Lo que se quita o se borra no cuenta. */
function escriturasDelParche(parche) {
  const escrituras = [];
  for (const linea of parche.split(/\r?\n/u)) {
    const destino = /^\*\*\* (?:Add File|Update File|Move to): (.+)$/u.exec(linea);
    if (destino) escrituras.push({ ruta: destino[1].trim(), lineas: [] });
    else if (linea.startsWith('+')) escrituras.at(-1)?.lineas.push(linea.slice(1));
  }
  return escrituras;
}

/** Respuesta de `PreToolUse` que frena una orden o un parche según las reglas de `nexakit-guardarrailes`; `null` si puede seguir. */
export function frenarEnCodex(payload, { platform = process.platform } = {}) {
  const texto = payload.tool_input?.command;
  if (typeof texto !== 'string') return null;
  let motivo = null;
  if (payload.tool_name === 'Bash') {
    // Codex llama «Bash» a cualquier shell; en Windows ejecuta PowerShell.
    motivo = platform === 'win32' ? motivoPowerShell(texto) : motivoBash(texto);
  } else if (payload.tool_name === 'apply_patch') {
    for (const { ruta, lineas } of escriturasDelParche(texto)) motivo ??= motivoEscritura(ruta, [lineas.join('\n')]);
  }
  return motivo ? denegar(motivo) : null;
}
