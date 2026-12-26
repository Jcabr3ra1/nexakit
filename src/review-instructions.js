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

El objetivo es que cada cambio llegue hecho y probado sin que la persona tenga
que vigilarlo. Usa las skills de Superpowers cuando haya algo que diseñar, varios
pasos o un fallo difícil; un cambio pequeño y claro se hace directamente, con sus
pruebas. Está terminado cuando cumple lo pedido y lo has comprobado ejecutándolo;
si algo quedó sin comprobar, dilo.

Decide, registra y sigue. Encargarte una tarea ya aprueba su diseño y su plan: no
pares a que te confirmen cada documento o paso. Pregunta si la respuesta cambia lo
que se construye y ni el encargo ni el proyecto la dan, o antes de algo
irreversible o que salga de la máquina:

- Sin permiso: commits locales en ramas de trabajo y notas en la memoria del
  proyecto.
- Con autorización: push, PR y fusión, porque salen de la máquina. Al terminar usa
  \`nexakit subir\`: si la persona lo activó en este proyecto, sube y fusiona con las
  pruebas en verde sin preguntar; si no, te dirá que se lo pidas, una sola vez y para
  toda la cadena. Activarlo lo decide la persona, nunca tú.
- Con acuerdo: borrar código existente, aunque el TDD lo pida.

La calidad del resultado va antes que ahorrar tokens. El modelo y el esfuerzo de
la sesión los elige la persona: no los cambies. Modo tutor (escribe la persona,
paso a paso) solo si lo pide.

Codex y Antigravity también programan, cada una en una copia aislada. Compensa
encargarles una pieza independiente, con diseño claro y lo bastante grande para
pagar lo que cuesta explicarla y revisar su diff; el resto hazlo tú. Para una tarea
de varias piezas, skill director; para un encargo suelto, skill fabrica. Los
subagentes siguen el mismo criterio (Claude: niveles:nivel-<nivel>; Codex:
nivel_<nivel>; Antigravity: nivel-<nivel>; de menos a más: ligero, normal,
exigente, alto). Su informe es una declaración: mira el diff.

Antes de un PR, una comprobación final, no una por paso: quality-gate y la fábrica
(skill fabrica) con las IA que tengan cuota, sin esperar a que te lo pidan. Si el
recorrido trae órdenes del repo revisado (.nexakit/fabrica.json), pide aprobación:
las escribe quien controla ese repo.

Si una tarea larga queda a medias (pausa, cambio de IA, bloqueo o cierre), escribe
o actualiza la nota de seguimiento con project-handoff, que también dice cuándo
recomendar una sesión nueva; al integrar, ciérrala con cerrar-memoria.

La orden es ~/.nexakit/nexakit (Windows: nexakit.cmd en esa carpeta). Si te piden
seguir algo que no viste, \`nexakit sesion\` enseña lo último que se pidió en Claude.
${END}`;

// SHA-256 of every block earlier versions of nexakit installed (from the history of this file), newest first. A block
// that matches one of them was written by nexakit even without its record in review-instructions.json, so it is
// replaced by the current one; any other text between the marks was edited by the person and is never touched.
const PREVIOUS_BODY_HASHES = new Set([
  'f71b91167f9f07d235e3d4ff6f3f57855ab87a2fcf1bf89d89115f6453c86824', // 0.20.0: antes del hilo de la sesión
  '8309c0aad7d359d077918e4e7f250268da2d3fdf0e2b37ee44e0573ff9a9afb5', // 0.15.7: subir siempre con autorización
  '1b7ecad2f69b19a39d425ec008f55819c1eb60ed61a0a89e38d6b8772c195910', // 0.15.5: instrucciones sin trabas
  'c516e6558c50ae82294468809f44f660bdfde9bbb600d66113a1a86d7272295f', // 0.15.3: aviso al terminar
  '0345c8a1f070b2b428176b208684471215bbe9d9e72a884ce73b0eef615d8760', // 0.15.1: reparto sin vetar modelos
  '9bd33cff02fa27b95353fed27acfcb9b50687c4d11fdf564329b9a8a38ed0947', // 0.15.0: reparto a plena capacidad
  '7de8c024c75e165dde2dbd50affe83d20e1a1c5d22103a290bf158caeb682326', // ab1cf18: modo completo (encargos y fábrica solo a petición)
  'c87c36107217a96918ebc2835d8d27ec8729fe58ada711e3b6624047d1f83ddd', // 6742b57: encargos y fábrica por su cuenta (antes del modo completo)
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
