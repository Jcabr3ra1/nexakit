import { spawn } from 'node:child_process';
import { entornoSaneado } from '../encargo/worktree.js';
import { barrerGrupo, LANZAR_EN_GRUPO, terminarArbol } from '../jsonrpc.js';
import { limpiar } from '../sesion.js';

export const TIEMPO_COMPROBACION_MS = 20 * 60_000;
/** Lo que se guarda de la salida: el final, que es donde las pruebas dicen qué falló. */
const MAX_SALIDA = 12_000;
/** Margen para leer lo último que escribió la orden cuando ya acabó pero otro proceso retiene su salida. */
const GRACIA_SALIDA_MS = 2_000;

export interface ResultadoOrden {
  pasa: boolean;
  segundos: number;
  salida: string;
}

/** Ejecuta una comprobación en la copia y devuelve si salió con 0 y el final de su salida. Nunca lanza. */
export function comprobar(orden: string, dir: string, tiempoMs: number = TIEMPO_COMPROBACION_MS, entorno: NodeJS.ProcessEnv = entornoSaneado()): Promise<ResultadoOrden> {
  const inicio = Date.now();
  return new Promise((resolve) => {
    let salida = '';
    let agotado = false;
    const anotar = (trozo: Buffer): void => {
      salida = (salida + trozo.toString('utf8')).slice(-MAX_SALIDA);
    };
    const hijo = spawn(orden, {
      cwd: dir,
      shell: true,
      detached: LANZAR_EN_GRUPO,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // `CI` evita que una herramienta se quede en modo de vigilancia esperando teclas.
      env: { ...entorno, CI: '1' },
    });
    const reloj = setTimeout(() => {
      agotado = true;
      terminarArbol(hijo, 'SIGKILL');
      cerrarSinEsperar(null);
    }, tiempoMs);
    hijo.stdout.on('data', anotar);
    hijo.stderr.on('data', anotar);
    let cerrado = false;
    const terminar = (pasa: boolean, nota = ''): void => {
      if (cerrado) return;
      cerrado = true;
      clearTimeout(reloj);
      resolve({ pasa, segundos: Math.round((Date.now() - inicio) / 100) / 10, salida: limpiar(`${salida}${nota}`).trim() });
    };
    const acabar = (codigo: number | null): void =>
      terminar(codigo === 0 && !agotado, agotado ? `\n(cortada a los ${Math.round(tiempoMs / 60_000)} min)` : codigo === 0 ? '' : `\n(código de salida ${codigo})`);
    // `close` no llega mientras un proceso que la orden dejó suelto (un servidor, un vigilante) retenga su salida.
    function cerrarSinEsperar(codigo: number | null): void {
      setTimeout(() => {
        hijo.stdout.destroy();
        hijo.stderr.destroy();
        acabar(codigo);
      }, GRACIA_SALIDA_MS).unref();
    }
    hijo.on('error', (error) => terminar(false, `\n${error.message}`));
    hijo.on('exit', (codigo) => {
      clearTimeout(reloj);
      barrerGrupo(hijo);
      cerrarSinEsperar(codigo);
    });
    hijo.on('close', acabar);
  });
}
