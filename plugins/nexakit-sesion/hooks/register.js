import { avisoDeContexto, CONSERVAR_AL_COMPACTAR, mensajeDeAviso, nivelDeCuota, notaDeCuota } from './aviso.js';
import { actualizarAlAbrir } from './actualizar.js';
import { esDeLaPersona, NOTA_DIRECTOR, pareceTareaGrande } from './tarea.js';

export function register(on) {
  // Último nivel avisado: solo se vuelve a avisar al subir de nivel o tras bajar y volver a subir.
  let ultimoAviso = 0;
  let ultimaCuota = 0;

  on('session.start', async ($, e, next) => {
    const r = await next(e);
    // Aparte: abrir la sesión no espera a la actualización, y un fallo suyo no molesta.
    if (e.isInteractive) void actualizarAlAbrir($).catch(() => {});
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
    return next(e);
  });

  // Notas para el modelo junto al mensaje, que la persona no ve: que el encargo parece de varias piezas, y la cuota de 5 h cuando cruza un
  // nivel (solo el porcentaje, sin órdenes).
  on('prompt.submit', async ($, e, next) => {
    const notas = [];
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

  // Antes de compactar la conversación principal, el resumen sabe qué no puede perder.
  on('session.compact', async ($, e, next) => {
    if (e.agentId || (e.trigger !== 'auto' && e.trigger !== 'manual')) return next(e);
    const instructions = e.instructions ? `${e.instructions}\n\n${CONSERVAR_AL_COMPACTAR}` : CONSERVAR_AL_COMPACTAR;
    const r = await next({ ...e, instructions });
    if (r?.messages) $.ui.toast('Contexto compactado. Si la tarea es larga, pide actualizar el traspaso con project-handoff.', { timeoutMs: 10000 });
    return r;
  });

  on('session.end', async ($, e, next) => {
    ultimoAviso = 0;
    ultimaCuota = 0;
    // Limpia la línea de estado que dejaban versiones anteriores; el uso se ve ahora en la barra de nexakit-modelo.
    $.ui.status(undefined);
    return next(e);
  });
}
