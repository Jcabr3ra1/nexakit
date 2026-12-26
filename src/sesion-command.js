import os from 'node:os';
import { claveDeProyecto, comoQuedo, cuando } from '../plugins/nexakit-sesion/hooks/hilo.js';
import { borrarHilos, raices, ultimoHilo } from './hilo.js';
import { guardarPreferencias, leerPreferencias } from './preferencias-globales.js';

const PARTES = {
  hilo: 'guarda lo que pides en cada proyecto y se lo devuelve a la IA al compactar y al volver',
  aviso: 'te avisa al terminar si llevas más de tres minutos esperando',
  freno: 'pide comprobar el código antes de darlo por terminado',
};
const USO = 'Uso: nexakit sesion [--activar hilo|aviso|freno | --desactivar hilo|aviso|freno | --borrar] [--json]\n';

export async function runSesionCommand(argv, { out, err }, options = {}) {
  const json = argv.includes('--json');
  const resto = argv.filter((a) => a !== '--json');
  const [accion, parte] = resto;
  const cambia = accion === '--activar' || accion === '--desactivar';
  if (cambia ? resto.length !== 2 || !Object.hasOwn(PARTES, parte) : resto.length > 1 || (accion !== undefined && accion !== '--borrar')) {
    await err(USO);
    return 2;
  }
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? Date.now();

  if (accion === '--borrar') {
    let borrados;
    try {
      borrados = await borrarHilos(cwd, { homeDirectory });
    } catch (error) {
      await err(`nexakit: no se pudieron borrar las sesiones: ${error.message}\n`);
      return 1;
    }
    await out(json ? `${JSON.stringify({ borrados }, null, 2)}\n` : `Sesiones borradas de este proyecto: ${borrados}.\n`);
    return 0;
  }
  if (cambia) {
    try {
      guardarPreferencias({ [parte]: accion === '--activar' }, { homeDirectory });
    } catch (error) {
      await err(`nexakit: no se pudo guardar la preferencia: ${error.message}\n`);
      return 1;
    }
  }
  const preferencias = leerPreferencias({ homeDirectory });
  const activo = Object.fromEntries(Object.keys(PARTES).map((p) => [p, preferencias[p] !== false]));
  const ultimo = cambia ? null : await ultimoHilo(cwd, { homeDirectory, now });
  if (json) {
    await out(`${JSON.stringify({ activo, ...(cambia ? {} : { ultimo: ultimo && { archivo: ultimo.ruta, ...ultimo.hilo } }) }, null, 2)}\n`);
    return 0;
  }
  for (const [p, que] of Object.entries(PARTES)) await out(`${p}: ${activo[p] ? 'activado' : 'desactivado'} — ${que}.\n`);
  if (cambia) {
    await out('Vale para las sesiones que abras desde ahora.\n');
    return 0;
  }
  if (!ultimo) {
    await out('\nNo hay ninguna sesión guardada de este proyecto en las dos últimas semanas.\n');
    return 0;
  }
  const { hilo } = ultimo;
  const [propia] = await raices(cwd);
  const arriba = claveDeProyecto(hilo.raiz) === claveDeProyecto(propia) ? '' : ` · abierta en ${hilo.raiz}`;
  await out(`\nÚltima sesión aquí: ${cuando(hilo.fecha, now)}${hilo.rama ? ` · rama ${hilo.rama}` : ''}${arriba}\n`);
  await out(`Lo que pediste:\n${hilo.peticiones.map((p) => `- ${p}`).join('\n')}\n`);
  if (hilo.archivos.length > 0) await out(`Archivos tocados: ${hilo.archivos.join(', ')}\n`);
  await out(`${comoQuedo(hilo, now)}\nGuardada en ${ultimo.ruta}\n`);
  return 0;
}
