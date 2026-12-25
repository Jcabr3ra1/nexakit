import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recomendarPorTexto } from '../plugins/nexakit-modelo/hooks/recomendar.js';
import {
  actividadDeAgentes, actividadDeFabrica, activoDeTexto, esfuerzoDeCabecera, filaDeAgente, formatoReinicio, formatoTokens, medidor, mismoProyecto, nombreModelo, pastilla, segmentosDeBarra, senal, tokensNuevos, tono,
} from '../plugins/nexakit-modelo/hooks/barra.js';

const texto = (segmentos) => segmentos.map((s) => s.text).join('');
// La barra entera como se lee cuando va justa: sus dos grupos con la separación mínima.
const barraTexto = (estado) => { const b = segmentosDeBarra(estado); return [b.izquierda, b.derecha].filter((g) => g.length).map(texto).join('  '); };

test('recomienda por el tipo de mensaje sin llamar a ningún modelo', () => {
  assert.deepEqual(pick(recomendarPorTexto('haz commit y push de esto')), ['sonnet', 'medium'], 'nunca un modelo ligero');
  assert.deepEqual(pick(recomendarPorTexto('añade un botón de exportar en la tabla de sensores')), ['sonnet', 'medium']);
  assert.deepEqual(pick(recomendarPorTexto('la API da error 500 al guardar y no sé por qué')), ['opus', 'high']);
  assert.deepEqual(pick(recomendarPorTexto('diseña la arquitectura del módulo de pagos')), ['opus', 'medium']);
});

test('lo difícil gana a lo mecánico y una confirmación conserva la recomendación anterior', () => {
  assert.deepEqual(pick(recomendarPorTexto('ejecuta las pruebas, fallan y no sé por qué')), ['opus', 'high']);
  const previa = recomendarPorTexto('diseña la arquitectura del módulo de pagos');
  assert.equal(recomendarPorTexto('sí, dale', previa), previa);
  assert.equal(recomendarPorTexto('  ', previa), previa);
  assert.ok(recomendarPorTexto('ok').reason.length > 0);
});

test('casos de la revisión: confirmaciones exactas, alcance completo y error inocuo', () => {
  const ligera = recomendarPorTexto('haz commit');
  assert.deepEqual(pick(recomendarPorTexto('no funciona', ligera)), ['sonnet', 'high']);
  assert.deepEqual(pick(recomendarPorTexto('ok, depura esto', ligera)), ['sonnet', 'high']);
  assert.deepEqual(pick(recomendarPorTexto('sí, investiga seguridad', ligera)), ['opus', 'high']);
  assert.equal(recomendarPorTexto('ok dale gracias', ligera), ligera);
  assert.equal(recomendarPorTexto('¡sí, dale!', ligera), ligera);
  assert.notEqual(recomendarPorTexto('sídale', ligera), ligera);
  assert.deepEqual(pick(recomendarPorTexto('implementa el módulo y haz commit')), ['sonnet', 'medium']);
  assert.deepEqual(pick(recomendarPorTexto('traduce los mensajes de error')), ['sonnet', 'medium']);
  assert.deepEqual(pick(recomendarPorTexto('arregla el botón que no guarda')), ['sonnet', 'high']);
});

test('los nombres de modelo se leen como personas', () => {
  assert.equal(nombreModelo('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(nombreModelo('claude-sonnet-5-5[1m]'), 'Sonnet 5.5');
  assert.equal(nombreModelo('haiku'), 'Haiku');
  assert.equal(nombreModelo('gpt-raro'), 'gpt-raro');
  assert.equal(nombreModelo(undefined), 'modelo ?');
});

test('el medidor y el tono siguen los umbrales de la sesión', () => {
  const dibujo = (percent, celdas) => texto(medidor(percent, 'success', celdas));
  assert.equal(dibujo(3), '╸─────────', 'algo usado siempre se ve');
  assert.equal(dibujo(7), '━─────────');
  assert.equal(dibujo(45), '━━━━╸─────');
  assert.equal(dibujo(100), '━━━━━━━━━━');
  assert.equal(dibujo(0), '──────────');
  for (const p of [-5, 0, 1, 33, 99, 100, 140]) assert.equal(dibujo(p, 6).length, 6, String(p));
  assert.deepEqual(medidor(50, 'warning', 4).map((t) => t.color), ['warning', 'subtle']);
  assert.equal(tono(10), 'success');
  assert.equal(tono(60), 'warning');
  assert.equal(tono(80), 'error');
});

test('la barra junta modelo, esfuerzo, recomendación y uso en una línea, sin proponer bajar', () => {
  const usage = { context: { percent: 7 }, rateLimits: [{ kind: 'five_hour', percentUsed: 2 }, { kind: 'seven_day', percentUsed: 40.4 }] };
  const linea = barraTexto({ model: 'claude-opus-5-5', effort: 'medium', recommendation: { model: 'sonnet', effort: 'medium' }, usage });
  assert.match(linea, /^▐Opus 5\.5▌ ▁▂▄▆█ medium ✓/);
  assert.doesNotMatch(linea, /→/, 'en Opus no propone bajar a Sonnet');
  assert.match(linea, /✓/);
  assert.match(linea, /contexto ━───────── 7%/);
  assert.match(linea, /5h ╸───── 2%/);
  assert.match(linea, /semana ━━╸─── 40%/);
});

test('la barra marca ✓ cuando coincide y no inventa lo que no sabe', () => {
  const coincide = barraTexto({ model: 'claude-sonnet-5-5', effort: 'medium', recommendation: { model: 'sonnet', effort: 'medium' } });
  assert.match(coincide, /✓/);
  assert.doesNotMatch(coincide, /→/);
  const sinEsfuerzo = barraTexto({ model: 'claude-sonnet-5-5', effort: null, recommendation: { model: 'sonnet', effort: 'medium' } });
  assert.doesNotMatch(sinEsfuerzo, /✓/);
  assert.doesNotMatch(sinEsfuerzo, /contexto|ctx|5h|sem/);
});

test('el mod recuerda el último esfuerzo entre turnos y dibuja la barra sobre el prompt', async () => {
  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js');
  const hooks = new Map();
  register((event, ...rest) => { hooks.set(event, rest.at(-1)); });
  const statuses = [];
  let invalidaciones = 0;
  const api = {
    session: { model: async () => 'claude-opus-5-5', usage: async () => ({ context: { percent: 7 }, rateLimits: [] }) },
    tool: { register: async () => {} },
    ui: { status: (t) => statuses.push(t), invalidate: () => { invalidaciones += 1; }, resolve: () => ({ Box: 'Box', Text: 'Text' }) },
  };
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    await hooks.get('prompt.submit')(api, { text: 'la API da error 500 y no sé por qué' }, async (e) => e);
    for await (const _ of hooks.get('turn.step')(api, { model: 'claude-opus-5-5', effort: 'medium' }, async function* () {})) { /* nada */ }
    await hooks.get('turn.complete')(api, {}, async (e) => e);
    const arbol = await hooks.get('ui.render')(api, { props: { hasSurvey: false } }, async () => 'engine');
    const plano = JSON.stringify(arbol);
    assert.match(plano, /Opus 5\.5/);
    assert.match(plano, /" medium"/);
    assert.match(plano, /→ Opus · high/);
    assert.match(plano, /contexto/);
    assert.ok(invalidaciones > 0);
    assert.equal(statuses.filter((t) => t !== undefined).length, 0, 'ya no usa la línea de estado amarilla');
    assert.equal(await hooks.get('ui.render')(api, { props: { hasSurvey: true } }, async () => 'engine'), 'engine');
  } finally {
    delete globalThis.h;
  }
});

test('un esfuerzo visto en otro modelo no se atribuye al modelo nuevo', async () => {
  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js?cambio');
  const hooks = new Map();
  // tool.call lleva un filtro por herramienta (la recomendación): se guarda por separado.
  register((event, ...rest) => { hooks.set(rest.length > 1 && rest[0]?.tool ? `${event}:${rest[0].tool}` : event, rest.at(-1)); });
  let model = 'claude-haiku-5-5';
  const api = { session: { model: async () => model, usage: async () => null }, tool: { register: async () => {} }, ui: { status() {}, invalidate() {}, resolve: () => ({ Box: 'Box', Text: 'Text' }) } };
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    for await (const _ of hooks.get('turn.step')(api, { model, effort: 'low' }, async function* () {})) { /* nada */ }
    model = 'claude-opus-5-5';
    await hooks.get('tool.call:mcp__nexakit-modelo__nexakit_recomendacion')(api, { model: 'opus', effort: 'low', reason: 'prueba' });
    const plano = JSON.stringify(await hooks.get('ui.render')(api, { props: { hasSurvey: false } }, async () => 'engine'));
    assert.match(plano, /Opus 5\.5/);
    assert.doesNotMatch(plano, / low|esfuerzo/);
    assert.doesNotMatch(plano, /✓/);
  } finally {
    delete globalThis.h;
  }
});

test('preguntar por qué o pedir investigar no escala a Opus: es trabajo habitual', () => {
  assert.deepEqual(pick(recomendarPorTexto('¿por qué usamos zod aquí?')), ['sonnet', 'medium']);
  assert.deepEqual(pick(recomendarPorTexto('investiga cómo funciona el login')), ['sonnet', 'medium']);
  assert.deepEqual(pick(recomendarPorTexto('el login falla y no sé por qué')), ['opus', 'high']);
});

test('ningún mensaje propone delegar: lo mecánico y lo difícil se quedan en la sesión', () => {
  for (const t of ['haz commit y push de esto', 'el botón sigue fallando y no sé por qué', 'arregla el botón que no guarda', 'añade un botón de exportar'])
    assert.equal(recomendarPorTexto(t).delegar, undefined, t);
});

test('la barra propone subir aunque haya mucho contexto y nunca propone delegar ni bajar', () => {
  const mecanica = recomendarPorTexto('haz commit');
  const fallo = recomendarPorTexto('el botón sigue fallando y no sé por qué');
  const barra = (model, effort, recommendation, percent) =>
    barraTexto({ model, effort, recommendation, usage: { context: { percent }, rateLimits: [] } });
  assert.match(barra('claude-opus-5-5', 'medium', mecanica, 5), /✓/);
  assert.doesNotMatch(barra('claude-opus-5-5', 'medium', mecanica, 5), /→|delega/);
  assert.match(barra('claude-sonnet-5-5', 'medium', fallo, 45), /→ Opus · high/);
  assert.match(barra('claude-sonnet-5-5', 'medium', fallo, 10), /→ Opus · high/);
  assert.match(barra('claude-opus-5-5', 'medium', fallo, 70), /→ Opus · high/, 'cambiar el esfuerzo no rompe la caché');
  assert.match(barra('claude-haiku-5-5', 'low', mecanica, 50), /→ Sonnet · medium/, 'desde Haiku sí propone subir');
});

test('la barra muestra el acierto de caché desde el segundo turno, con su tono', () => {
  const con = (cache) => barraTexto({ model: 'claude-sonnet-5-5', effort: 'medium', cache });
  assert.doesNotMatch(con({ read: 0, creation: 900, input: 10, turnos: 1 }), /caché/);
  assert.match(con({ read: 900, creation: 50, input: 50, turnos: 3 }), /caché 90%/);
  const segmento = (cache) => segmentosDeBarra({ model: 'claude-sonnet-5-5', effort: 'medium', cache }).derecha.find((s) => /%$/.test(s.text));
  assert.equal(segmento({ read: 90, creation: 10, input: 0, turnos: 2 }).color, 'success');
  assert.equal(segmento({ read: 60, creation: 40, input: 0, turnos: 2 }).color, 'warning');
  assert.equal(segmento({ read: 20, creation: 80, input: 0, turnos: 2 }).color, 'error');
  assert.doesNotMatch(con({ read: 0, creation: 0, input: 0, turnos: 4 }), /caché/, 'sin tokens no inventa un porcentaje');
});

test('el mod acumula la caché de los turnos principales, no la de los subagentes', async () => {
  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js?cache');
  const hooks = new Map();
  register((event, ...rest) => { hooks.set(event, rest.at(-1)); });
  const api = { session: { model: async () => 'claude-sonnet-5-5', usage: async () => null }, tool: { register: async () => {} }, ui: { status() {}, invalidate() {}, resolve: () => ({ Box: 'Box', Text: 'Text' }) } };
  const turno = (usage, agentId) => hooks.get('turn.complete')(api, agentId ? { agentId } : {}, async () => ({ text: '', usage }));
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    await turno({ model: 'claude-sonnet-5-5', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 990 });
    await turno({ model: 'claude-haiku-5-5', input_tokens: 0, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 5000 }, 'sub');
    await turno({ model: 'claude-sonnet-5-5', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2990, cache_creation_input_tokens: 0 });
    const plano = JSON.stringify(await hooks.get('ui.render')(api, { props: { hasSurvey: false } }, async () => 'engine'));
    assert.match(plano, /caché "\]\},\{[^}]*\},"children":\["75%"\]/);
    await hooks.get('session.end')(api, {}, async (e) => e);
    await turno({ model: 'claude-sonnet-5-5', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 990 });
    const nueva = JSON.stringify(await hooks.get('ui.render')(api, { props: { hasSurvey: false } }, async () => 'engine'));
    assert.doesNotMatch(nueva, /caché/, 'una sesión nueva empieza a contar de cero');
  } finally {
    delete globalThis.h;
  }
});

test('la recomendación se actualiza mientras se escribe, antes de enviar', async () => {
  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js?escribiendo');
  const hooks = new Map();
  register((event, ...rest) => { hooks.set(event, rest.at(-1)); });
  let invalidaciones = 0;
  const api = { session: { model: async () => 'claude-sonnet-5-5', usage: async () => null }, tool: { register: async () => {} }, ui: { status() {}, invalidate() { invalidaciones += 1; }, resolve: () => ({ Box: 'Box', Text: 'Text' }) } };
  const escribe = (text) => hooks.get('prompt.edit')(api, { text: '', cursor: 0, start: 0, end: 0, inputText: text }, async () => ({ text, cursor: text.length }));
  const pinta = async () => JSON.stringify(await hooks.get('ui.render')(api, { props: { hasSurvey: false } }, async () => 'engine'));
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    for await (const _ of hooks.get('turn.step')(api, { model: 'claude-sonnet-5-5', effort: 'medium' }, async function* () {})) { /* nada */ }
    const r = await escribe('el login falla al guardar');
    assert.deepEqual(r, { text: 'el login falla al guardar', cursor: 25 }, 'devuelve la caja tal cual');
    assert.match(await pinta(), /→ Sonnet · high/);
    const antes = invalidaciones;
    await escribe('el login falla al guardar.');
    assert.equal(invalidaciones, antes, 'no redibuja si la recomendación no cambia');
    await hooks.get('prompt.submit')(api, { text: 'el login falla al guardar.' }, async (e) => e);
    await escribe('');
    assert.match(await pinta(), /→ Sonnet · high/, 'con la caja vacía queda la del último mensaje enviado');
    await escribe('ok dale');
    assert.match(await pinta(), /→ Sonnet · high/, 'una confirmación conserva la del último enviado');
  } finally {
    delete globalThis.h;
  }
});

test('un fallo normal sube el esfuerzo; el modelo solo sube si ya se intentó, es intermitente o es de seguridad', () => {
  for (const t of ['corrígela', 'haz entonces los arreglos', 'arrglemos los fallos por favor', 'hay un error en el PR', 'mira que no carga, se queda pegado'])
    assert.deepEqual(pick(recomendarPorTexto(t)), ['sonnet', 'high'], t);
  for (const t of ['si no hay endpoints todavía no los crees', 'no sé por qué estás cambiando los fondos'])
    assert.deepEqual(pick(recomendarPorTexto(t)), ['sonnet', 'medium'], t);
  assert.deepEqual(pick(recomendarPorTexto('no sé por qué no aparece todavía la recomendación')), ['opus', 'high']);
  for (const t of ['sigue fallando después del arreglo', 'todavía no funciona el login', 'a veces falla al guardar', 'es un fallo intermitente', 'revisa si hay una vulnerabilidad', 'hay una condición de carrera en el bloqueo', 'otra vez el mismo error'])
    assert.deepEqual(pick(recomendarPorTexto(t)), ['opus', 'high'], t);
});

test('preguntas y continuaciones no se toman por trabajo mecánico ni por diseño', () => {
  for (const t of ['¿ya están instalados los mods?', 'listo, ¿ya hiciste el merge y todo?', 'tengo una pregunta: ¿esa skill aprende de los errores?'])
    assert.deepEqual(pick(recomendarPorTexto(t)), ['sonnet', 'medium'], t);
  for (const t of ['haz el commit y sigue con el paso 2', 'sí, haz el commit y sigue con el plan', 'haz el commit y sigues', 'terminemos los otros puntos antes de hacer commit'])
    assert.deepEqual(pick(recomendarPorTexto(t)), ['sonnet', 'medium'], t);
  assert.deepEqual(pick(recomendarPorTexto('instala las skills y rediseña el panel')), ['opus', 'medium'], 'rediseñar manda sobre instalar');
  for (const t of ['haz commit, push, pr y merge', 'listo, haz el merge y elimina las ramas', 'haz commit, push, pr y merge para seguir con taller'])
    assert.equal(recomendarPorTexto(t).mecanica, true, t);
  const previa = recomendarPorTexto('diseña la arquitectura del módulo de pagos');
  assert.equal(recomendarPorTexto('sí, confirmo, sigue con el diseño', previa), previa, 'seguir con el diseño conserva la recomendación');
  assert.deepEqual(pick(recomendarPorTexto('está bien así, sigue con el diseño')), ['sonnet', 'medium']);
  assert.deepEqual(pick(recomendarPorTexto('rediseñemos el flujo de compras')), ['opus', 'medium']);
});

test('con mucho contexto la barra no propone bajar de modelo: solo ajusta el esfuerzo', () => {
  const fallo = recomendarPorTexto('arregla el botón que no guarda');
  const barra = (model, effort, recommendation, percent) =>
    barraTexto({ model, effort, recommendation, usage: { context: { percent }, rateLimits: [] } });
  assert.match(barra('claude-opus-5-5', 'medium', fallo, 50), /→ high/);
  assert.doesNotMatch(barra('claude-opus-5-5', 'medium', fallo, 50), /Sonnet/);
  assert.match(barra('claude-opus-5-5', 'high', fallo, 50), /✓/);
  assert.match(barra('claude-opus-5-5', 'medium', fallo, 5), /→ high/, 'tampoco con poco contexto propone bajar a Sonnet');
  assert.doesNotMatch(barra('claude-opus-5-5', 'medium', fallo, 5), /Sonnet/);
  assert.match(barra('claude-sonnet-5-5', 'medium', fallo, 50), /→ Sonnet · high/);
});

function pick(r) {
  return [r.model, r.effort];
}

test('el mod no propone sesión nueva tras turnos de rutina ni cambiar de modelo con la caché fría', async () => {
  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js?decision');
  const hooks = new Map();
  register((event, ...rest) => { hooks.set(event, rest.at(-1)); });
  let ahora = 1_000_000;
  const usage = { context: { percent: 50, tokens: 100_000 }, rateLimits: [{ kind: 'five_hour', percentUsed: 95 }] };
  const api = { clock: { now: async () => ahora }, session: { model: async () => 'claude-opus-5-5', usage: async () => usage }, tool: { register: async () => {} }, ui: { status() {}, invalidate() {}, resolve: () => ({ Box: 'Box', Text: 'Text' }) } };
  const pinta = async () => JSON.stringify(await hooks.get('ui.render')(api, { props: { hasSurvey: false } }, async () => 'engine'));
  const envia = (text) => hooks.get('prompt.submit')(api, { text }, async (e) => e);
  const turno = async () => {
    for await (const _ of hooks.get('turn.step')(api, { model: 'claude-opus-5-5', effort: 'medium' }, async function* () {})) { /* nada */ }
    await hooks.get('turn.complete')(api, {}, async () => ({ text: '', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 9, cache_creation_input_tokens: 0 } }));
  };
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    for (let i = 0; i < 8; i += 1) { await envia('añade un botón de exportar'); await turno(); }
    assert.match(await pinta(), /✓/);
    assert.doesNotMatch(await pinta(), /sesión nueva|Sonnet|límite/, 'ni sesión nueva ni rebaja por el límite de uso');
    ahora += 61 * 60 * 1000;
    await hooks.get('prompt.edit')(api, { text: '' }, async () => ({ text: 'añade un filtro', cursor: 15 }));
    assert.doesNotMatch(await pinta(), /caché fría|→/u, 'con la caché fría tampoco propone bajar');
  } finally {
    delete globalThis.h;
  }
});


test('las cifras de tokens se abrevian sin perder el orden de magnitud', () => {
  assert.equal(formatoTokens(0), '0');
  assert.equal(formatoTokens(850), '850');
  assert.equal(formatoTokens(9500), '9,5k');
  assert.equal(formatoTokens(12000), '12k');
  assert.equal(formatoTokens(148000), '148k');
  assert.equal(tokensNuevos([{ input_tokens: 12, output_tokens: 2838, cache_read_input_tokens: 87763, cache_creation_input_tokens: 26628 }]), 29478, 'lo que no es lectura de caché');
  assert.equal(tokensNuevos([null, { input_tokens: -5, output_tokens: 'mucho' }, { input_tokens: NaN, output_tokens: 4 }]), 4, 'un valor raro no cuenta');
  assert.equal(formatoTokens(1_200_000), '1,2M');
});

test('buscar o leer algo concreto es una tarea mecánica, con el modelo de uso diario y sin delegar', () => {
  for (const mensaje of ['busca dónde se usa zod', 'encuentra los archivos que mencionan el plugin niveles', 'lee el README y dime qué hace', 'muestra el archivo de configuración', '¿dónde se define la barra? búscalo']) {
    const r = recomendarPorTexto(mensaje);
    assert.deepEqual([r.model, r.effort, r.delegar, r.mecanica], mensaje.startsWith('¿') ? ['sonnet', 'medium', undefined, undefined] : ['sonnet', 'medium', undefined, true], mensaje);
  }
});

test('buscar o leer no se confunde con construir, arreglar o pensar', () => {
  assert.deepEqual(pick(recomendarPorTexto('busca una forma de mejorar el rendimiento')), ['sonnet', 'medium'], 'sin objeto concreto es trabajo habitual');
  assert.deepEqual(pick(recomendarPorTexto('lee el error del log y arréglalo')), ['sonnet', 'high'], 'un fallo manda sobre la lectura');
  assert.deepEqual(pick(recomendarPorTexto('busca dónde se usa zod y migra todo a valibot')), ['opus', 'medium'], 'migrar es diseño');
  assert.deepEqual(pick(recomendarPorTexto('busca dónde se usa zod y añade un campo nuevo')), ['sonnet', 'medium'], 'construir manda sobre buscar');
});

test('escribir pruebas o cubrir casos borde pide Sonnet con esfuerzo alto, sin delegar ni cambiar de modelo', () => {
  for (const mensaje of ['escribe pruebas para el módulo de pagos', 'cubre los casos borde de la validación', 'añade un test para el caso borde de las fechas', 'agrega pruebas de cobertura al parser', 'crea pruebas de regresión del bug anterior']) {
    const r = recomendarPorTexto(mensaje);
    assert.deepEqual([r.model, r.effort, r.delegar], ['sonnet', 'high', undefined], mensaje);
  }
});

test('hablar de pruebas sin pedir escribirlas sigue las reglas de siempre', () => {
  assert.equal(recomendarPorTexto('corre las pruebas').mecanica, true, 'ejecutar es mecánico');
  assert.deepEqual(pick(recomendarPorTexto('ejecuta las pruebas del módulo de pagos')), ['sonnet', 'medium']);
  assert.deepEqual(pick(recomendarPorTexto('las pruebas fallan en Windows')), ['sonnet', 'high'], 'un fallo ya pide esfuerzo alto');
  assert.deepEqual(pick(recomendarPorTexto('diseña la estrategia de pruebas del sistema')), ['opus', 'medium'], 'diseñar manda');
  assert.deepEqual(pick(recomendarPorTexto('¿para qué sirven las pruebas de regresión?')), ['sonnet', 'medium'], 'una pregunta es una pregunta');
});

// Fechas en hora local, como las dibuja la barra: así las pruebas no dependen de la zona horaria de quien las corre.
const AHORA = new Date(2026, 10, 12, 12, 0).getTime();
const iso = (d, h, m = 0) => new Date(2026, 10, d, h, m).toISOString();

test('el reinicio de un límite se escribe como hora si es hoy y como día y hora si es otro día', () => {
  assert.equal(formatoReinicio(iso(12, 15, 30), AHORA), '15:30');
  assert.equal(formatoReinicio(iso(12, 9, 5), AHORA - 3 * 3600_000), '09:05');
  assert.equal(formatoReinicio(iso(13, 10), AHORA), 'vie 10:00', 'el 13 de noviembre de 2026 es viernes');
  assert.equal(formatoReinicio(iso(16, 0, 30), AHORA), 'lun 00:30');
  assert.equal(formatoReinicio(iso(15, 23, 59), AHORA), 'dom 23:59');
});

test('un reinicio ausente, inválido o que ya pasó no se muestra', () => {
  for (const valor of [undefined, null, '', 'mañana', 12345, iso(12, 11, 59)]) {
    assert.equal(formatoReinicio(valor, AHORA), null, String(valor));
  }
});

test('la barra muestra cuándo se reinicia un límite solo cuando ya va en ámbar o en rojo', () => {
  const barra = (rateLimits) => barraTexto({ model: 'claude-sonnet-5-5', effort: 'medium', usage: { context: { percent: 10 }, rateLimits }, ahora: AHORA });
  const alto = barra([{ kind: 'five_hour', percentUsed: 61, resetsAt: iso(12, 15, 30) }, { kind: 'seven_day', percentUsed: 92, resetsAt: iso(13, 10) }]);
  assert.match(alto, /5h ━━━━── 61% ↻ 15:30/);
  assert.match(alto, /semana ━━━━━━ 92% ↻ vie 10:00/);
  const holgado = barra([{ kind: 'five_hour', percentUsed: 20, resetsAt: iso(12, 15, 30) }, { kind: 'seven_day', percentUsed: 59, resetsAt: iso(13, 10) }]);
  assert.match(holgado, /5h ━╸──── 20%/);
  assert.match(holgado, /semana ━━━━── 59%/);
  assert.doesNotMatch(holgado, /↻/, 'con margen no hay ruido');
});

test('si el motor no informa del reinicio, el límite se muestra como siempre', () => {
  const barra = barraTexto({ model: 'claude-sonnet-5-5', effort: 'medium', usage: { context: { percent: 10 }, rateLimits: [{ kind: 'seven_day', percentUsed: 92 }, { kind: 'five_hour', percentUsed: 80, resetsAt: 'no es una fecha' }] }, ahora: AHORA });
  assert.match(barra, /semana .* 92%/);
  assert.match(barra, /5h .* 80%/);
  assert.doesNotMatch(barra, /↻/);
});

test('el reinicio va atenuado y el porcentaje conserva su color', () => {
  const tramos = segmentosDeBarra({ model: 'claude-sonnet-5-5', effort: 'medium', usage: { context: { percent: 10 }, rateLimits: [{ kind: 'seven_day', percentUsed: 92, resetsAt: iso(13, 10) }] }, ahora: AHORA }).derecha;
  const i = tramos.findIndex((t) => /92%/u.test(t.text));
  assert.equal(tramos[i].color, 'error');
  assert.equal(tramos[i + 1].dim, true);
  assert.match(tramos[i + 1].text, /↻ vie 10:00/);
});


test('la barra ya no dibuja el botón de delegar ni veta subagentes', async () => {
  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js?sinboton');
  const eventos = [];
  const hooks = new Map();
  register((event, ...rest) => { eventos.push(rest.length > 1 && rest[0]?.tool ? `${event}:${rest[0].tool}` : event); hooks.set(event, rest.at(-1)); });
  assert.ok(!eventos.includes('tool.call:Agent'), 'no hay gancho sobre los subagentes');
  assert.ok(!eventos.includes('turn.abort'));
  const enviados = [];
  const api = {
    session: { model: async () => 'claude-opus-5-5', usage: async () => null },
    tool: { register: async () => {} },
    prompt: { submit: async ({ text }) => { enviados.push(text); return { text }; } },
    ui: { invalidate() {}, toast() {}, resolve: () => ({ Box: 'Box', Text: 'Text', Button: 'Button' }) },
  };
  const buscar = (nodo) => (!nodo || typeof nodo !== 'object' ? null : nodo.tag === 'Button' ? nodo : [].concat(nodo.children ?? []).map(buscar).find(Boolean) ?? null);
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    for (const text of ['haz commit y push', 'la API da error 500 y no sé por qué']) {
      await hooks.get('prompt.submit')(api, { text }, async (e) => e);
      for await (const _ of hooks.get('turn.step')(api, { model: 'claude-sonnet-5-5', effort: 'medium' }, async function* () {})) { /* nada */ }
      const arbol = await hooks.get('ui.render')(api, { surface: 'desktop', props: { hasSurvey: false } }, async () => 'engine');
      assert.equal(buscar(arbol), null, text);
      assert.doesNotMatch(JSON.stringify(arbol), /delega/u, text);
    }
    assert.deepEqual(enviados, []);
  } finally {
    delete globalThis.h;
  }
});

// --- La lista de agentes: una fila por agente, sin repetirlos sobre el prompt ---

const USO = [
  { model: 'claude-sonnet-5-5', input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 900_000, cache_creation_input_tokens: 2000 },
  { model: 'claude-opus-5-5', input_tokens: 500, output_tokens: 44_000, cache_read_input_tokens: 60_000, cache_creation_input_tokens: 0 },
];
const agente = (extra) => ({
  id: 'a1', kind: 'local_agent', type: 'niveles:revisor-de-calidad', status: 'running', description: 'Revisar la rama', label: 'Revisando candado.ts',
  model: 'claude-opus-5-5', effort: 'high', usage: USO, hasRow: true, isHidden: false, ...extra,
});

test('la fila de un agente dice quién es, qué hace y lo que gasta, y ocupa justo el ancho', () => {
  const fila = texto(filaDeAgente(agente(), 90));
  assert.match(fila, /^revisor-de-calidad  Revisando candado\.ts +Opus 5\.5 high · 48k$/u);
  assert.equal(fila.length, 90);
  assert.equal(tokensNuevos(USO), 48_000, 'la lectura de caché no cuenta');
  assert.match(texto(filaDeAgente(agente({ usage: undefined, label: '' }), 90)), /Revisar la rama +Opus 5\.5 high$/u);
  assert.match(texto(filaDeAgente(agente({ lastRequest: { model: 'claude-sonnet-5-5', effort: 'low' } }), 90)), /Sonnet 5\.5 low/u, 'manda el modelo que contestó');
});

test('en una ventana estrecha caen el modelo y luego los tokens, nunca la actividad', () => {
  assert.match(texto(filaDeAgente(agente(), 40)), /^revisor-de-calidad  Revisando.* +48k$/u);
  assert.doesNotMatch(texto(filaDeAgente(agente(), 34)), /48k/u);
  for (const n of [90, 60, 40, 34, 10]) assert.ok(texto(filaDeAgente(agente({ label: 'x'.repeat(300) }), n)).length <= Math.max(n, 20), String(n));
});

test('el texto de un agente no puede colar secuencias de control ni saltos de línea', () => {
  assert.doesNotMatch(texto(filaDeAgente(agente({ label: 'a\x1b[2J\nb\u009b', type: 'x\x07y' }), 90)), /[\u0000-\u001f\u007f-\u009f]/u);
});

test('sobre el prompt solo salen los agentes en marcha que Claude Code no lista abajo', () => {
  assert.equal(actividadDeAgentes([agente()]), null, 'ya tiene su fila');
  assert.equal(actividadDeAgentes([agente({ hasRow: false, status: 'completed' })]), null, 'los terminados no se quedan flotando');
  assert.equal(actividadDeAgentes(undefined), null);
  assert.equal(texto(actividadDeAgentes([agente({ hasRow: false })])), '◇ agente · revisor-de-calidad 48k');
  assert.equal(texto(actividadDeAgentes(Array.from({ length: 5 }, () => agente({ hasRow: false, type: 'niveles:nivel-alto', usage: [] })))), '◇ 5 agentes · alto, alto, alto y 2 más');
});

// --- La fábrica: una línea, solo en su proyecto y solo mientras trabaja ---

const estacion = (extra) => ({ estacion: 'a', ia: 'codex', modelo: 'm', esfuerzo: 'low', estado: 'en-curso', tokens: 1000, ...extra });
const ahoraF = Date.parse('2026-11-15T10:00:00Z');
const RAIZ = 'J:\\Proyectos\\bot';
const activo = (estaciones, extra) => ({ raiz: RAIZ, actualizado: '2026-11-15T10:00:00Z', estaciones, ...extra });
const linea = (a, cwd = RAIZ) => { const l = actividadDeFabrica(a, cwd, ahoraF); return l && texto(l); };

test('una revisión es una sola línea con lo hecho, lo que corre, lo que falló y los tokens', () => {
  const estaciones = [
    estacion({ estacion: 'seguridad', tokens: 216_000 }), estacion({ estacion: 'pruebas', ia: 'antigravity', tokens: 303_000 }),
    estacion({ estacion: 'codigo', estado: 'ok', tokens: 0 }), estacion({ estacion: 'documentacion', estado: 'fallida', tokens: 0 }),
    estacion({ estacion: 'interfaz', estado: 'omitida' }), estacion({ estacion: 'codigo', ia: 'claude', estado: 'claude' }),
  ];
  assert.equal(linea(activo(estaciones)), '◇ revisión ━━━━──── 2/4 · seguridad, pruebas · ✗ documentacion · 519k');
  assert.equal(linea(activo([estacion({ estado: 'pendiente', tokens: 0 }), estacion({ estado: 'pendiente', tokens: 0 })])), '◇ revisión ──────── 0/2 · en cola');
});

test('un encargo enseña qué IA y modelo lo hacen', () => {
  assert.equal(linea(activo([estacion({ estacion: 'encargo', ia: 'antigravity', modelo: 'gemini-4', esfuerzo: null, tokens: 72_000 })])), '◇ encargo · agy gemini-4 · 72k');
});

test('la línea desaparece cuando todo terminó, aunque el archivo siga ahí', () => {
  assert.equal(linea(activo([estacion({ estado: 'ok' }), estacion({ estado: 'fallida' })])), null);
  assert.equal(linea(activo([])), null);
});

test('la revisión de un proyecto no sale en las sesiones de otro', () => {
  const a = activo([estacion()]);
  for (const cwd of ['j:\\proyectos\\bot\\src', 'J:/Proyectos', RAIZ]) assert.ok(linea(a, cwd), cwd);
  for (const cwd of ['J:\\Proyectos\\bot-dos', 'J:\\otra', '', undefined]) assert.equal(linea(a, cwd ?? null), null, String(cwd));
  assert.equal(linea({ ...a, raiz: '/otra/copia' }), null);
  assert.notEqual(linea({ ...a, raiz: '/otra/copia', proyecto: RAIZ }), null, 'una copia del proyecto cuenta como él');
  assert.equal(linea({ ...a, raiz: undefined }), null, 'sin saber de qué proyecto es, no se enseña');
  assert.equal(mismoProyecto('/casa/Bot', '/casa/bot'), false, 'fuera de Windows las mayúsculas cuentan');
});

test('un activo inválido, viejo, futuro o con texto raro no da nada ni falla', () => {
  for (const actualizado of ['2026-11-15T09:49:00Z', '2026-11-15T10:02:00Z', 'no es fecha']) assert.equal(linea(activo([estacion()], { actualizado })), null, actualizado);
  assert.ok(linea(activo([estacion()], { actualizado: '2026-11-15T09:51:00Z' })));
  for (const malo of [null, undefined, 3, 'x', {}, activo('x'), activo([null, 5])]) assert.equal(actividadDeFabrica(malo, RAIZ, ahoraF), null);
  assert.equal(linea(activo([estacion({ ia: 'constructor' }), estacion({ estado: 'constructor' }), estacion({ ia: '__proto__' }), estacion({ estacion: 'buena' })])), '◇ buena · codex m low · 1,0k');
  assert.doesNotMatch(linea(activo([estacion({ estacion: 'x\x1b]0;titulo\x07y', modelo: '\x1b[2Jm\u009b' })])), /[\u0000-\u001f\u007f-\u009f]/u);
  assert.equal(activoDeTexto('{roto'), null);
  assert.equal(activoDeTexto('[]'), null);
  assert.equal(activoDeTexto(`{"estaciones":[],"x":"${'a'.repeat(70 * 1024)}"}`), null);
  assert.deepEqual(activoDeTexto('{"estaciones":[]}'), { estaciones: [] });
});

test('mientras hay algo en marcha se redibuja solo, al terminar deja de hacerlo y sin barra se para', async () => {
  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js?reloj');
  const hooks = new Map();
  register((event, ...rest) => { hooks.set(rest[0]?.component ? `${event}:${rest[0].component}` : event, rest.at(-1)); });
  let agentes = [agente({ hasRow: false })];
  let relojes = 0;
  let parados = 0;
  let tic;
  let redibujos = 0;
  const api = {
    session: { model: async () => 'claude-opus-5-5', usage: async () => null }, agent: { list: async () => agentes }, tool: { register: async () => {} },
    clock: { every: (_ms, fn) => { relojes += 1; tic = fn; return { cancel: () => { parados += 1; } }; } },
    ui: { invalidate() { redibujos += 1; }, resolve: () => ({ Box: 'Box', Text: 'Text' }) },
  };
  const pinta = async (props = {}) => JSON.stringify(await hooks.get('ui.render:AbovePrompt')(api, { props: { hasSurvey: false, ...props } }, async () => 'engine'));
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    assert.match(await pinta(), /revisor-de-calidad/);
    await pinta();
    assert.deepEqual([relojes, parados], [1, 0], 'un solo reloj');
    redibujos = 0;
    await tic();
    assert.equal(redibujos, 1);
    agentes = [agente({ hasRow: false, status: 'completed' })];
    assert.doesNotMatch(await pinta(), /revisor-de-calidad/);
    await tic();
    assert.equal(redibujos, 1, 'sin nada en marcha solo mira, no redibuja');
    assert.deepEqual([relojes, parados], [1, 0]);
    assert.equal(await pinta({ view: { agentId: 'a1' } }), '"engine"', 'dentro de un agente no se pinta la barra de la sesión');
    assert.deepEqual([relojes, parados], [1, 1]);
  } finally {
    delete globalThis.h;
  }
});

test('en una ventana estrecha cae el adorno y los límites de uso siguen a la vista', () => {
  const ahora = Date.now();
  const estado = {
    model: 'claude-opus-5-6', effort: 'high', recommendation: { model: 'opus', effort: 'high' }, cache: { read: 83, creation: 17, input: 0, turnos: 2 }, ahora,
    usage: { context: { percent: 5 }, rateLimits: [{ kind: 'five_hour', percentUsed: 85, resetsAt: new Date(ahora + 3_600_000).toISOString() }, { kind: 'seven_day', percentUsed: 15 }] },
  };
  const en = (columnas) => barraTexto({ ...estado, columnas });
  const entera = en(undefined);
  for (const t of [/▁▂▄▆█/u, /contexto ╸/u, /caché 83%/u, /↻/u, /semana ━───── 15%/u]) assert.match(entera, t);
  const justo = entera.length + 1; // con sitio, los dos grupos van a tres espacios
  assert.equal(en(justo), entera, 'si cabe, no se quita nada');
  const corta = en(justo - 1);
  assert.match(corta, /ctx ╸.*5h ━.*sem ━/u, 'primero se acortan los nombres y los medidores');
  const sinLimites = en(corta.length - 1);
  assert.match(sinLimites, /ctx ╸───── 5% {2}5h 85%/u, 'luego caen los medidores de los límites');
  for (const ancho of [200, 120, 95, 80, 70, 65, 55, 45, 40]) {
    const linea = en(ancho);
    assert.ok(linea.length <= ancho, `${ancho}: ${linea}`);
    assert.match(linea, /^▐Opus 5\.6▌ .*high.*5h .*85%.*sem.* 15%/u, String(ancho));
  }
  const propone = (columnas) => barraTexto({ ...estado, effort: 'medium', columnas });
  assert.match(propone(60), /▐→ Opus · high▌.*sem 15%/u);
  assert.match(propone(40), /^▐Opus 5\.6▌ ▁▂▄▆█ medium {2}5h 85% {2}sem 15%$/u, 'antes el límite que la propuesta');
});

test('si al quitar algo grande vuelve a haber sitio, vuelve lo que quepa', () => {
  const estado = { model: 'claude-opus-5-6', effort: 'high', usage: { context: { percent: 47 }, rateLimits: [{ kind: 'five_hour', percentUsed: 85 }, { kind: 'seven_day', percentUsed: 63 }] }, cache: { read: 91, creation: 9, input: 0, turnos: 3 } };
  const linea = barraTexto({ ...estado, columnas: 57 });
  assert.match(linea, /▁▂▄▆█ high/u, 'la señal cabe sin la caché');
  assert.doesNotMatch(linea, /caché/u);
});

test('el esfuerzo se dibuja como barras de cobertura, y uno desconocido solo se escribe', () => {
  const encendidas = (e) => senal(e, 'claude').filter((t) => t.color === 'claude').map((t) => t.text).join('');
  assert.deepEqual(['low', 'medium', 'high', 'xhigh', 'max'].map(encendidas), ['▁', '▁▂', '▁▂▄', '▁▂▄▆', '▁▂▄▆█']);
  for (const e of ['low', 'max']) assert.equal(texto(senal(e, 'claude')), '▁▂▄▆█', 'siempre ocupa lo mismo');
  assert.deepEqual(senal('raro', 'claude'), []);
  assert.match(barraTexto({ model: 'claude-opus-5-6', effort: 'raro' }), /^▐Opus 5\.6▌ raro$/u);
  assert.deepEqual(pastilla('X', 'claude')[1], { text: 'X', color: 'inverseText', bg: 'claude', bold: true });
});

test('el esfuerzo se conoce al abrir por la cabecera, y después manda el de cada paso', async () => {
  assert.deepEqual(esfuerzoDeCabecera('Opus 5.6 with high effort'), { model: 'Opus 5.6', effort: 'high' });
  assert.deepEqual(esfuerzoDeCabecera('Sonnet 5.6 (1M context) with xhigh effort'), { model: 'Sonnet 5.6 (1M context)', effort: 'xhigh' });
  for (const t of ['', 'Haiku 5.5', 'Opus with raro effort', undefined]) assert.equal(esfuerzoDeCabecera(t), null);

  const { register } = await import('../plugins/nexakit-modelo/hooks/register.js?cabecera');
  const hooks = new Map();
  register((event, ...rest) => { hooks.set(rest.length > 1 && rest[0]?.component ? `${event}:${rest[0].component}` : event, rest.at(-1)); });
  let invalidaciones = 0;
  let model = 'claude-opus-5-6';
  const api = { session: { model: async () => model, usage: async () => null }, tool: { register: async () => {} }, ui: { status() {}, invalidate() { invalidaciones += 1; }, resolve: () => ({ Box: 'Box', Text: 'Text' }) } };
  const cabecera = (model, extra = {}) => hooks.get('ui.render:Welcome')(api, { props: { model, isLive: true, ...extra } }, async () => 'cabecera del motor');
  const barra = async () => JSON.stringify(await hooks.get('ui.render:AbovePrompt')(api, { props: { hasSurvey: false } }, async () => 'engine'));
  globalThis.h = (tag, props, ...children) => ({ tag, props, children });
  try {
    await hooks.get('session.start')(api, {}, async (e) => e);
    assert.doesNotMatch(await barra(), /esfuerzo/, 'sin saberlo no escribe nada');
    await cabecera('Opus 5.6 with max effort', { isLive: false });
    assert.doesNotMatch(await barra(), / max/, 'una copia de la cabecera no cuenta');
    assert.equal(await cabecera('Opus 5.6 with high effort'), 'cabecera del motor', 'la cabecera no se toca');
    assert.match(await barra(), /" high"/);
    const antes = invalidaciones;
    await cabecera('Opus 5.6 with high effort');
    assert.equal(invalidaciones, antes, 'si no cambia, no redibuja: no hay bucle');
    model = 'claude-sonnet-5-6';
    await cabecera('Sonnet 5.6 with low effort');
    assert.match(await barra(), /Sonnet 5\.6.*" low"/, 'otro modelo antes del primer mensaje: cambian los dos');
    model = 'claude-haiku-5-5';
    await cabecera('Haiku 5.5');
    assert.doesNotMatch(await barra(), / low|Sonnet/, 'sin esfuerzo en la cabecera no se arrastra el anterior');
    for await (const _ of hooks.get('turn.step')(api, { model: 'claude-opus-5-6', effort: 'medium' }, async function* () {})) { /* nada */ }
    await cabecera('Opus 5.6 with high effort');
    assert.match(await barra(), /" medium"/);
  } finally {
    delete globalThis.h;
  }
});
