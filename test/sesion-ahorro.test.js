import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONSERVAR_AL_COMPACTAR, nivelDeCuota, notaDeCuota } from '../plugins/nexakit-sesion/hooks/aviso.js';

// Lo que lee el modelo: el mensaje y, aparte, las notas que la persona no ve.
const visto = (e) => [e.text, ...(e.context ?? [])].join('\n\n');
const uso = (cinco) => ({ context: { percent: 10 }, rateLimits: [{ kind: 'five_hour', percentUsed: cinco }, { kind: 'seven_day', percentUsed: 99 }] });

test('la nota de cuota solo informa del porcentaje: no ordena serializar ni rebajar niveles', () => {
  assert.equal(nivelDeCuota(uso(69)), 0);
  assert.equal(nivelDeCuota(uso(70)), 1);
  assert.equal(nivelDeCuota(uso(90)), 2);
  assert.equal(nivelDeCuota({ rateLimits: [] }), 0);
  assert.equal(nivelDeCuota(undefined), 0);
  assert.equal(notaDeCuota(1, 72), '[nexakit: cuota de 5 h al 72 %.]');
  assert.equal(notaDeCuota(2, 93), '[nexakit: cuota de 5 h al 93 %.]');
  for (const n of [1, 2]) assert.doesNotMatch(notaDeCuota(n, 95), /serie|ligero|normal|subagente|avisa/u);
  assert.equal(notaDeCuota(0, 10), undefined);
});

test('al compactar se pide conservar lo necesario para seguir la tarea', () => {
  for (const clave of ['rama', 'archivos', 'decisiones', 'pendiente', 'comprobaci', 'corrección']) assert.match(CONSERVAR_AL_COMPACTAR, new RegExp(clave, 'u'));
});

test('el mod añade la nota de cuota una vez por nivel y orienta la compactación de la sesión principal', async () => {
  const { register } = await import('../plugins/nexakit-sesion/hooks/register.js');
  const hooks = new Map();
  register((event, ...rest) => hooks.set(event, rest.at(-1)));
  let cinco = 50;
  const avisos = [];
  const api = { session: { usage: async () => uso(cinco) }, ui: { toast: (t) => avisos.push(t), status() {} } };
  const enviar = async (text) => { let enviado; await hooks.get('prompt.submit')(api, { text }, async (e) => { assert.equal(e.text, text); enviado = visto(e); return e; }); return enviado; };
  assert.equal(await enviar('hola'), 'hola');
  cinco = 75;
  assert.match(await enviar('sigue'), /^sigue\n\n\[nexakit: cuota de 5 h al 75 %\.\]$/su);
  assert.equal(await enviar('otra'), 'otra', 'no repite la nota en el mismo nivel');
  cinco = 95;
  assert.equal(await enviar('más'), 'más\n\n[nexakit: cuota de 5 h al 95 %.]');

  let instrucciones;
  await hooks.get('session.compact')(api, { trigger: 'auto', messages: [] }, async (e) => { instrucciones = e.instructions; return { messages: [] }; });
  assert.match(instrucciones, /rama/u);
  await hooks.get('session.compact')(api, { trigger: 'manual', instructions: 'el plan', messages: [] }, async (e) => { instrucciones = e.instructions; return { messages: [] }; });
  assert.match(instrucciones, /^el plan\n\n/u);
  assert.ok(avisos.some((t) => /traspaso/u.test(t)));
  await hooks.get('session.compact')(api, { trigger: 'auto', agentId: 'a1', messages: [] }, async (e) => { instrucciones = e.instructions; return { messages: [] }; });
  assert.equal(instrucciones, undefined, 'la compactación de un subagente no se toca');
});
