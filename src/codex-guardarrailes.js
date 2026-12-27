import { motivoBash, motivoEscritura, motivoPowerShell } from '../plugins/nexakit-guardarrailes/hooks/guardarrailes.js';

const denegar = motivo => ({ hookSpecificOutput: {
  hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: motivo,
} });

/** Destinos de un parche de Codex, con las líneas que añade a cada uno. Lo que se quita o se borra no cuenta. */
function escriturasDelParche(parche) {
  const escrituras = [];
  let actual = null;
  let editando = false;
  for (const linea of parche.split(/\r?\n/u)) {
    // Codex admite sangría en las cabeceras, salvo dentro de una edición: ahí el espacio marca una línea que no cambia.
    const [, accion, ruta] = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/u.exec(editando ? linea : linea.trimStart()) ?? [];
    if (accion === 'Move to') {
      if (editando) actual.ruta = ruta.trim();
    } else if (accion) {
      editando = accion === 'Update File';
      actual = accion === 'Delete File' ? null : { ruta: ruta.trim(), lineas: [] };
      if (actual) escrituras.push(actual);
    } else if (linea.startsWith('+')) actual?.lineas.push(linea.slice(1));
  }
  return escrituras;
}

function motivoParche(parche) {
  for (const { ruta, lineas } of escriturasDelParche(parche)) {
    const motivo = motivoEscritura(ruta, [lineas.join('\n')]);
    if (motivo) return motivo;
  }
  return null;
}

// Codex también acepta parches escritos en la terminal (`apply_patch <<'EOF' …`): el parche se mira como tal y el resto, como orden.
const LLAMA_AL_PARCHE = /(?:^|[\s;&|(])apply_?patch(?:\.bat)?(?:$|[\s"'<])/u;
const PARCHE = /\*\*\* Begin Patch[\s\S]*?(?:\n\*\*\* End Patch|$)/gu;

function motivoOrden(orden, platform) {
  let resto = orden;
  if (LLAMA_AL_PARCHE.test(orden)) {
    for (const [parche] of orden.matchAll(PARCHE)) {
      const motivo = motivoParche(parche);
      if (motivo) return motivo;
    }
    resto = orden.replace(PARCHE, '');
  }
  // Codex llama «Bash» a cualquier shell; en Windows ejecuta PowerShell.
  return platform === 'win32' ? motivoPowerShell(resto) : motivoBash(resto);
}

/** Respuesta de `PreToolUse` que frena una orden o un parche según las reglas de `nexakit-guardarrailes`; `null` si puede seguir. */
export function frenarEnCodex(payload, { platform = process.platform } = {}) {
  const texto = payload.tool_input?.command;
  if (typeof texto !== 'string') return null;
  const motivo = payload.tool_name === 'Bash' ? motivoOrden(texto, platform)
    : payload.tool_name === 'apply_patch' ? motivoParche(texto) : null;
  return motivo ? denegar(motivo) : null;
}
