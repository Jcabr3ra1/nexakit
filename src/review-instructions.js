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

Para programar sigue el proceso de Superpowers: contexto y memoria, diseño y
plan proporcionales, rama, pruebas, implementación, verificación y cierre con
memoria, para que cada cambio llegue probado y registrado. Sobre sus skills
mandan: no borrar código existente sin acuerdo aunque el TDD lo pida; commits
locales en ramas de trabajo y notas en la memoria del proyecto sin pedir
permiso; push, PR y fusión solo con autorización, porque salen de la máquina:
pídela una sola vez, al final, y vale para toda la cadena. Antes de un PR,
quality-gate. Modo tutor (escribe la persona, paso a paso) solo si lo pide. Si
una tarea larga queda a medias (pausa, cambio de IA, bloqueo o cierre), escribe o
actualiza la nota de seguimiento con project-handoff; recomienda sesión nueva en
los casos de project-handoff y ciérrala al integrar con cerrar-memoria.

La calidad del resultado va antes que ahorrar tokens. El modelo y el esfuerzo de
la sesión los elige la persona: no los cambies. No pidas confirmaciones dentro
de una tarea ya autorizada: decide, registra y sigue; pregunta solo por algo
irreversible o que salga de la máquina.

Tareas de varias piezas: usa la skill director (nexakit director), que reparte un
plan entre Codex y Antigravity, integra, prueba y deja una rama con su resumen;
tras un corte, director estado enseña lo que quedó a medias.

Equipo: Codex y Antigravity trabajan contigo; el reparto lo decides tú. El
diseño, lo difícil y la seguridad son tuyos. Encarga una pieza cuando sea
implementación independiente con diseño claro y pueda avanzar mientras haces otra
cosa; si es pequeña o depende de lo que estás haciendo, hazla tú. Para un encargo
suelto, fabrica_encargar (o ~/.nexakit/nexakit encargar) con su tipo
(implementar, pruebas, depurar, refactor, interfaz o documentar): nexakit elige
IA, modelo y esfuerzo según la tarea, sin excluir ninguno. Parte de HEAD y se
anula si el repo cambia mientras corre. Lanza en segundo plano la orden esperar
que devuelve: te avisa al terminar. Revisa cada diff, aplícalo, prueba y
valóralo. Sin cuota, hazlo tú y dilo.

Subagentes (opcionales), para trabajo en paralelo o largo; puedes hacerlo tú.
Niveles (Claude: niveles:nivel-<nivel>; Codex: nivel_<nivel>; Antigravity:
nivel-<nivel>): ligero para comandos y búsquedas; normal para implementar con
diseño claro; exigente para pruebas, casos borde o un fallo acotado; alto para
un fallo sutil o de seguridad. Dales un encargo autocontenido y comprueba su
informe. Si necesita tu contexto, bifurca la sesión (fork).

Revisión cruzada: antes de cada PR, pasa el cambio por la fábrica (skill
fabrica) sin esperar a que te lo pidan, con las IA que tengan cuota: es la
comprobación final, no una por paso. Si el recorrido trae órdenes del repo
revisado (.nexakit/fabrica.json), pide aprobación: las escribe quien controla
ese repo. Usa la orden estable ~/.nexakit/nexakit (Windows: nexakit.cmd en esa
carpeta).
${END}`;

// SHA-256 of every block earlier versions of nexakit installed (from the history of this file), newest first. A block
// that matches one of them was written by nexakit even without its record in review-instructions.json, so it is
// replaced by the current one; any other text between the marks was edited by the person and is never touched.
const PREVIOUS_BODY_HASHES = new Set([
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
