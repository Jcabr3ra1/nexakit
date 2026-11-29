import fs from 'node:fs/promises';
import path from 'node:path';
import { targets, readText, checkParent, proof as readProof, blockOf as findBlock, writeAtomic, hash } from './instructions-block.js';
const START = '<!-- nexakit:review:start -->',
  END = '<!-- nexakit:review:end -->';
const proofPath = (home) => path.join(home, '.nexakit', 'review-instructions.json');
const proof = (home) => readProof(proofPath(home));
const blockOf = (text) => findBlock(text, START, END);
const BODY = `${START}
# Método de trabajo de nexakit

Para programar sigue el proceso de Superpowers (obligatorio): contexto y
memoria, diseño y plan proporcionales, rama, pruebas, implementación,
verificación y cierre con memoria. No hace falta un comando para empezar.
Sobre sus skills mandan: no borrar código existente sin acuerdo aunque el TDD
lo pida; commits locales en ramas de trabajo sin pedir permiso; push, PR,
fusión y memoria solo con autorización. Reutiliza un diseño
o plan ya aprobado. Antes de un PR, quality-gate. Modo tutor (la persona
escribe el código, un paso verificable cada vez) solo si lo pide.

Orquesta: tú entiendes, planificas, decides e integras; delega la ejecución en
subagentes de nivel (Claude: niveles:nivel-<nivel>; Codex: nivel_<nivel>; Antigravity: nivel-<nivel>):
ligero para comandos, búsquedas y lecturas; exigente para pruebas, casos borde
o un fallo acotado; alto para un fallo sutil, seguridad o lo que exigente no
resolvió. Implementar con diseño claro (normal) y los cambios mecánicos de
código (ligero) no van a un subagente: se encargan primero, como dice el párrafo
siguiente. Trabaja tú solo lo que se hace en uno o dos pasos y la conversación
con la persona. Da a cada subagente un encargo autocontenido (objetivo, archivos,
criterio de hecho), lanza en paralelo los independientes y comprueba su informe
antes de darlo por bueno. Si el encargo necesita el mismo contexto que ya llevas, bifurca la
sesión (fork) en vez de crear un subagente nuevo. Usa elegir-modelo para nombres reales; nunca cambies el modelo de
la sesión por tu cuenta. Sin subagentes de nivel, trabaja tú.

Encargos: implementar con diseño claro (normal) y los cambios mecánicos de
código (ligero) se hacen PRIMERO, sin preguntar, con fabrica_encargar (o
~/.nexakit/nexakit encargar) en Codex o Antigravity: trabajan en una copia
aislada y devuelven un diff. Usa niveles:nivel-normal solo si el encargo no es
posible (repo sin commits, otro encargo o recorrido en marcha, sin conector) o
ya falló, y entonces pon [sin encargo] en la descripción del subagente. Los
encargos van de uno en uno: no los sustituyas por subagentes para paralelizar;
mientras corre uno, prepara el siguiente o revisa. Revisas diff y resumen, lo
aplicas, pruebas e integras; si falla, lo resuelves con Claude. Lo exigente,
alto, de seguridad o de contexto largo sigue con subagentes de Claude. Revisa
el diff con al menos una IA distinta de la que lo escribió. No edites el repo
mientras corre un encargo. Informa en una línea qué IA hizo cada encargo;
--ordenes, con permiso de la persona (en Codex solo orientan).
Tras integrar o descartar un encargo, valóralo con fabrica_valorar_encargo
(aplicado, corregido o descartado).

La fábrica (revisión con varias IA) la lanzas tú, sin pedir permiso: al cerrar
una tarea con cambios de código y siempre antes de proponer o crear un PR, con
fabrica_proponer y después fabrica_lanzar con la huella de esa propuesta; sigue
la skill fabrica. Lee el resultado, corrige los hallazgos reales y registra los
veredictos, reales y falsos. Si el diff es trivial (solo documentación o pocas
líneas sin lógica), omítela y dilo en una línea. Si no hay servidor ni orden, o
falla, dilo en una línea y sigue: nunca bloquea el trabajo. Salvo que el recorrido
traiga órdenes del repo revisado (.nexakit/fabrica.json): entonces pide
aprobación. La persona también puede pedirla con /fabrica. Usa la orden estable ~/.nexakit/nexakit (Windows:
nexakit.cmd en esa carpeta).

Si una tarea larga queda a medias —pausa, cambio de IA, bloqueo o cierre— escribe o actualiza la nota de seguimiento con project-handoff; recomienda sesión nueva en los casos de project-handoff, y cierra el seguimiento al integrar con cerrar-memoria.
${END}`;

// SHA-256 of every block earlier versions of nexakit installed (from the history of this file), newest first. A block
// that matches one of them was written by nexakit even without its record in review-instructions.json, so it is
// replaced by the current one; any other text between the marks was edited by the person and is never touched.
const PREVIOUS_BODY_HASHES = new Set([
  '9dea7d74a38ec4d4cd182e4dddb629e1cdc2d54a8eea049ea2aa31148119ce69', // b7e38ef: encargos en orden estricto
  '0fbb927e1b8089c7d909699b0af48cc5308f2df1724f88158311b1969e0a2f98', // e673ad5: encargos primero (versión anterior al orden estricto)
  'fec51a0095eaa4cf17b9c56fb4fb05d517ae44f15765ff19c9f19c1fb4dfc2f5', // 76502d3: fábrica autónoma sin aprobación previa
  '68e39f959703ca1ae9523000206f25eee623d5461d92e1b5432d88715f6ca7e3', // b0fe4d4: fábrica autónoma al cerrar tareas
  '986f429cf9e0625cc45d0ea1afb02ed45fe9c359ef1e32897b387dbb21bc1dde', // b42b5bf: fábrica solo a petición
  'f1d67fb2be192ddcade136409ee59302e926c6bf41c883f6125ffb8075be41d5', // 3fa5d18: Antigravity en la orquesta
  'b02861cef24be0e67afc1870d829f375ab752980babc30a98fa187736a5247a4', // f151a93: revisión bajo demanda e informes breves
  '7f5be5b768fa60fcb785fae74492271772e4befcadf5e3d5dc60ba8203062391', // f3b8bca: subagentes de nivel
  'f564df4f5f8bf8163a916261ed6fae969b66f58104cc8a03140027b1eb1da0fa', // 043432b: Superpowers obligatorio
  '4841d522765b5630d1c8c079fb5bc0c3d6e687e937bae7654a4a020b3e684a2e', // c4761ab: traspaso y cierre
  'a59f9d7f20e328a0e990566dee78e9fe90623598bc8bd85eb593808217aae123', // d815d60: revisión certificada
  'b9ed8e99a370f760c46574fa0e1854768d35498eb70fc619337851843d97c32a', // d73e44a: revisión por sesión
]);
export async function planReviewInstructions(options = {}) {
  const owned = await proof(options.homeDirectory),
    items = [];
  for (const item of targets(options)) {
    let before;
    try {
      await checkParent(path.dirname(item.target));
      before = await readText(item.target);
    } catch {
      items.push({ ...item, state: 'conflict' });
      continue;
    }
    const block = blockOf(before),
      record = owned[item.target];
    if (before?.includes(START) && !block) {
      items.push({ ...item, state: 'conflict' });
      continue;
    }
    const blockHash = block && hash(block);
    if (block && record?.blockHash !== blockHash && blockHash !== hash(BODY) && !PREVIOUS_BODY_HASHES.has(blockHash)) {
      items.push({ ...item, state: 'conflict', reason: 'editado' });
      continue;
    }
    const prefix = before === null ? '' : before.endsWith('\n') ? before + '\n' : before + '\n\n';
    const after = block ? before.replace(block, BODY) : prefix + BODY + '\n';
    // Without a record the block was recognized by its hash: what preceded it is unknown, so a later removal only
    // takes the block out.
    const known = record?.blockHash === blockHash || !block;
    items.push({
      ...item,
      before,
      after,
      state: after === before ? 'ready' : 'pending',
      ...(block && after !== before && { update: true }),
      original: !known ? null : record ? record.original : before,
      created: !known ? false : record ? record.created : before === null,
    });
  }
  return { homeDirectory: options.homeDirectory, items };
}
export async function applyReviewInstructions(plan, lock) {
  const owned = await proof(plan.homeDirectory),
    pending = plan.items.filter((item) => item.state === 'pending');
  for (const item of pending) {
    await checkParent(path.dirname(item.target));
    if ((await readText(item.target)) !== item.before)
      throw new Error(`${item.name} cambió mientras confirmabas.`);
    owned[item.target] = {
      client: item.client,
      blockHash: hash(BODY),
      original: item.original,
      created: item.created,
    };
  }
  if (!pending.length) return;
  await lock.assertHeld();
  await checkParent(path.dirname(proofPath(plan.homeDirectory)), true);
  // Record ownership before publishing blocks so an interrupted install can be resumed.
  await writeAtomic(proofPath(plan.homeDirectory), JSON.stringify(owned), lock);
  for (const item of pending) {
    await lock.assertHeld();
    await checkParent(path.dirname(item.target), true);
    if ((await readText(item.target)) !== item.before)
      throw new Error(`${item.name} cambió mientras confirmabas.`);
    await writeAtomic(item.target, item.after, lock);
  }
}
export async function removeReviewInstructions(options, lock) {
  const owned = await proof(options.homeDirectory);
  for (const item of targets(options)) {
    const entry = owned[item.target];
    if (!entry) continue;
    let text;
    try {
      await checkParent(path.dirname(item.target));
      text = await readText(item.target);
    } catch {
      continue;
    }
    const block = blockOf(text);
    if (!block || hash(block) !== entry.blockHash) continue;
    await lock.assertHeld();
    if ((await readText(item.target)) !== text) throw new Error(`${item.name} cambió durante la retirada.`);
    const without = text.replace(block, '');
    if (entry.created && !without.trim()) await fs.unlink(item.target);
    else if (
      text ===
      (entry.original ?? '') + ((entry.original ?? '').endsWith('\n') ? '\n' : '\n\n') + block + '\n'
    )
      await writeAtomic(item.target, entry.original ?? '', lock);
    else await writeAtomic(item.target, without, lock);
    delete owned[item.target];
  }
  if (!Object.keys(owned).length) {
    await lock.assertHeld();
    await fs.rm(proofPath(options.homeDirectory), { force: true });
  } else await writeAtomic(proofPath(options.homeDirectory), JSON.stringify(owned), lock);
}
export async function ownedReviewInstructions(options) {
  const owned = await proof(options.homeDirectory),
    result = [];
  for (const item of targets(options)) {
    const text = await readText(item.target).catch(() => null),
      block = blockOf(text);
    if (block && owned[item.target]?.blockHash === hash(block)) result.push(item.name);
  }
  return result;
}
