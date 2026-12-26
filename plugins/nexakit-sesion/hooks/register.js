import { avisoDeContexto, CONSERVAR_AL_COMPACTAR, mensajeDeAviso, nivelDeCuota, notaDeCuota } from './aviso.js';
import { actualizarAlAbrir, leerJson } from './actualizar.js';
import { avisoFinal, compruebaAlgo, daPorHechoSinComprobar, esCodigo, pedirComprobacion, pendientesDe } from './cierre.js';
import { abrirHilo, apuntarArchivo, apuntarFinal, apuntarPeticion, devolverPeticiones, hiloGuardado, sinClavesDichas } from './guardar.js';
import { esOrdenCorta } from './hilo.js';
import { esDeLaPersona, NOTA_DIRECTOR, pareceTareaGrande } from './tarea.js';

const EDITAN = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SONIDO = '[System.Media.SystemSounds]::Asterisk.Play(); Start-Sleep -Milliseconds 800';

// Solo con una persona delante; cada parte se apaga en ~/.nexakit/preferencias.json (`nexakit sesion`).
let activo = { hilo: false, aviso: false, freno: false };
let windows = false;
// Lo que ha pasado desde el último mensaje de la persona.
const mensajeNuevo = (desde = null) => ({ desde, sinComprobar: [], frenado: false, avisado: false, enSegundoPlano: 0 });
let mensaje = mensajeNuevo();

async function preparar($) {
  const deWindows = await $.env.get('USERPROFILE');
  windows = Boolean(deWindows);
  const home = deWindows ?? (await $.env.get('HOME'));
  if (!home) return;
  const p = await leerJson($, `${home}/.nexakit/preferencias.json`);
  activo = { hilo: p?.hilo !== false, aviso: p?.aviso !== false, freno: p?.freno !== false };
  if (activo.hilo) await abrirHilo($, home);
}

async function avisar($, e) {
  const m = mensaje;
  if (m.desde === null || m.avisado) return;
  const esperaMs = (await $.clock.now()) - m.desde;
  const texto = avisoFinal({ reason: e.reason, answer: await sinClavesDichas($, e.answer), esperaMs, enSegundoPlano: m.enSegundoPlano });
  if (texto === null || m.avisado) return;
  m.avisado = true;
  const r = await $.ui.notify(texto, { title: 'Claude Code' });
  // La terminal de Windows no suele tener canal de avisos: al menos, que suene. Si la persona los apagó, silencio.
  if (!r.isSent && r.reason === 'no-channel' && windows) {
    await $.process.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', SONIDO], { timeoutMs: 10000 });
  }
}

export function register(on) {
  // Último nivel avisado: solo se vuelve a avisar al subir de nivel o tras bajar y volver a subir.
  let ultimoAviso = 0;
  let ultimaCuota = 0;
  let preparado = Promise.resolve();

  on('session.start', async ($, e, next) => {
    const r = await next(e);
    // Aparte: abrir la sesión no espera al disco ni a la actualización, y un fallo suyo no molesta.
    if (e.isInteractive) {
      preparado = preparar($).catch(() => {});
      void actualizarAlAbrir($).catch(() => {});
    }
    return r;
  });

  on('turn.complete', async ($, e, next) => {
    try {
      if (!e.agentId) {
        const usage = await $.session.usage();
        const percent = usage?.context?.percent;
        const nivel = avisoDeContexto(percent);
        if (nivel > ultimoAviso) $.ui.toast(mensajeDeAviso(nivel, percent), { timeoutMs: 10000 });
        ultimoAviso = nivel;
      }
    } catch {
      // Medir nunca debe romper el turno.
    }
    const r = await next(e);
    if (!e.agentId) {
      if (activo.hilo) apuntarFinal($, e);
      if (activo.aviso) void avisar($, e).catch(() => {});
    }
    return r;
  });

  // Lo tocado y lo comprobado, de la conversación y de sus subagentes.
  on('tool.call', async ($, e, next) => {
    const r = await next(e);
    if (r?.deny) return r;
    if (EDITAN.has(e.tool) && !r?.isError) {
      const ruta = e.file_path ?? e.notebook_path;
      if (typeof ruta === 'string') {
        if (activo.hilo) apuntarArchivo($, ruta);
        if (esCodigo(ruta) && !mensaje.sinComprobar.includes(ruta)) mensaje.sinComprobar.push(ruta);
      }
    } else if (!r?.isError && compruebaAlgo(e)) mensaje.sinComprobar = [];
    return r;
  });

  // Una sola vez por mensaje: si Claude da por hecho un cambio de código que nadie ejecutó, se le pide comprobarlo.
  on('classic.Stop', async ($, e, next) => {
    const r = await next(e);
    const m = mensaje;
    m.enSegundoPlano = pendientesDe(e.background_tasks);
    if (!activo.freno || m.frenado || m.desde === null || e.stop_hook_active || r?.block || m.enSegundoPlano > 0 || m.sinComprobar.length === 0) return r;
    if (!daPorHechoSinComprobar(e.last_assistant_message ?? '')) return r;
    m.frenado = true;
    return { ...r, block: pedirComprobacion(m.sinComprobar) };
  });

  // Notas para el modelo junto al mensaje, que la persona no ve: el hilo de la sesión anterior, que el encargo parece de varias piezas, y
  // la cuota de 5 h cuando cruza un nivel (solo el porcentaje, sin órdenes).
  on('prompt.submit', async ($, e, next) => {
    const notas = [];
    if (!e.isMeta && esDeLaPersona({ ...e, command: undefined })) {
      try {
        await preparado;
        // Lo escrito con el turno en marcha se suma al mismo trabajo.
        const desde = await $.clock.now();
        const corta = esOrdenCorta(e.text);
        if (corta) mensaje = { ...mensajeNuevo(desde), sinComprobar: mensaje.sinComprobar };
        else mensaje = e.turnId === undefined ? mensajeNuevo(desde) : { ...mensaje, desde };
        // `/model` no lleva el hilo a ninguna parte: la nota espera al primer mensaje de verdad.
        const nota = activo.hilo && !corta ? await apuntarPeticion($, e.text) : null;
        if (nota) notas.push(nota);
      } catch {
        // Sin hilo el mensaje entra igual.
      }
    }
    if (esDeLaPersona(e) && pareceTareaGrande(e.text)) notas.push(NOTA_DIRECTOR);
    try {
      const usage = await $.session.usage();
      const nivel = nivelDeCuota(usage);
      const anterior = ultimaCuota;
      ultimaCuota = nivel;
      if (nivel > anterior) {
        const cinco = usage.rateLimits.find((l) => l.kind === 'five_hour').percentUsed;
        notas.push(notaDeCuota(nivel, cinco));
      }
    } catch {
      // Sin datos de uso, no hay nota de cuota.
    }
    return next(notas.length ? { ...e, context: [...(e.context ?? []), ...notas] } : e);
  });

  // Antes de compactar la conversación principal, el resumen sabe qué no puede perder; después, la IA recupera lo que pidió la
  // persona. `precompute` prepara el resumen que usará la siguiente compactación.
  on('session.compact', async ($, e, next) => {
    if (e.agentId || e.trigger === 'plugin') return next(e);
    const instructions = e.instructions ? `${e.instructions}\n\n${CONSERVAR_AL_COMPACTAR}` : CONSERVAR_AL_COMPACTAR;
    const r = await next({ ...e, instructions });
    if (!r?.messages) return r;
    const definitivo = e.trigger !== 'precompute';
    if (definitivo) $.ui.toast('Contexto compactado. Si la tarea es larga, pide actualizar el traspaso con project-handoff.', { timeoutMs: 10000 });
    return activo.hilo ? devolverPeticiones($, r, definitivo).catch(() => r) : r;
  });

  on('session.end', async ($, e, next) => {
    ultimoAviso = 0;
    ultimaCuota = 0;
    mensaje = mensajeNuevo();
    await hiloGuardado();
    // Limpia la línea de estado que dejaban versiones anteriores; el uso se ve ahora en la barra de nexakit-modelo.
    $.ui.status(undefined);
    return next(e);
  });
}
