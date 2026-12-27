// Lee una orden de PowerShell y la parte en los mismos segmentos que `leerBash`: palabras, variables que la preceden,
// redirecciones y el signo que la separa de la siguiente. Los paréntesis y las llaves también separan, para ver lo que
// hay dentro de un `if` o de una expresión. Las variables no se resuelven: quedan como texto y marcan la palabra.

const REDIRECCION = /(?:[0-9*])?>>?(?:&[0-9])?/uy;
const OPERADOR = /&&|\|\||[;|&\n(){}]/uy;
const FIN_DE_PALABRA = /[\s;|&<>(){},]/u;
const ASIGNACION_ENTORNO = /^\$(?:env:(\w+)|\{env:(\w+)\})$/iu;
const FIN_DE_FRASE = new Set([';', '\n', '&&', '||']);

/** Quita `$x =` y `return`: lo que importa es la orden que viene después. */
function quitarAsignacion(palabras) {
  let resto = palabras;
  if (resto[0]?.literal.toLowerCase() === 'return' || resto[0]?.literal === '.') resto = resto.slice(1);
  if (/^\$[\w:]+$/u.test(resto[0]?.literal ?? '') && resto[1]?.literal === '=') return resto.slice(2);
  const pegada = /^\$[\w:]+=(.+)$/su.exec(resto[0]?.literal ?? '');
  return pegada ? [{ ...resto[0], valor: resto[0].valor.slice(resto[0].valor.indexOf('=') + 1), literal: pegada[1] }, ...resto.slice(1)] : resto;
}

/** `$env:NOMBRE = 'valor'` solo en su frase: el permiso que vale para la frase siguiente. */
function leerEntorno(palabras) {
  const texto = palabras.map(({ valor }) => valor).join('');
  const igual = texto.indexOf('=');
  const nombre = ASIGNACION_ENTORNO.exec(texto.slice(0, igual === -1 ? 0 : igual));
  return nombre ? [nombre[1] ?? nombre[2], texto.slice(igual + 1)] : null;
}

export function leerPowerShell(comando) {
  let posicion = 0;
  const segmentos = [];
  let frase = [];
  let variables = new Map();
  let palabras = [];
  let redirecciones = [];

  function cerrarSegmento(salida) {
    if (palabras.length || redirecciones.length) frase.push({ palabras, redirecciones, salida });
    palabras = [];
    redirecciones = [];
  }

  function cerrarFrase() {
    if (frase.length === 0) return;
    const entorno = frase.length === 1 && frase[0].redirecciones.length === 0 ? leerEntorno(frase[0].palabras) : null;
    if (entorno) {
      variables.set(...entorno);
    } else {
      for (const segmento of frase) {
        segmentos.push({ ...segmento, palabras: quitarAsignacion(segmento.palabras), variables, frase });
      }
      variables = new Map();
    }
    frase = [];
  }

  // `@'` y `@"` abren un texto que acaba en una línea que empieza por la misma comilla y una arroba.
  function leerTextoLargo() {
    const abre = /@(['"])[ \t]*\r?\n/uy;
    abre.lastIndex = posicion;
    const inicio = abre.exec(comando);
    if (!inicio) return null;
    const desde = posicion + inicio[0].length;
    const cierre = comando.indexOf(`\n${inicio[1]}@`, desde - 1);
    const hasta = cierre === -1 ? comando.length : cierre;
    posicion = cierre === -1 ? comando.length : cierre + 3;
    const valor = comando.slice(desde, Math.max(desde, hasta)).replace(/\r$/u, '');
    return { valor, literal: valor, dinamica: inicio[1] === '"' && /\$[\w{(]/u.test(valor) };
  }

  function leerPalabra() {
    const largo = leerTextoLargo();
    if (largo) return largo;
    const inicio = posicion;
    let valor = '';
    let comilla = '';
    let dinamica = false;
    while (posicion < comando.length) {
      const caracter = comando[posicion];
      const siguiente = comando[posicion + 1];
      if (!comilla && caracter === '$' && siguiente === '{') {
        const fin = comando.indexOf('}', posicion);
        const hasta = fin === -1 ? comando.length : fin + 1;
        valor += comando.slice(posicion, hasta);
        posicion = hasta;
        dinamica = true;
        continue;
      }
      if (!comilla && FIN_DE_PALABRA.test(caracter)) break;
      if (caracter === comilla) {
        if (siguiente === comilla) {
          valor += comilla;
          posicion += 1;
        } else {
          comilla = '';
        }
      } else if (!comilla && (caracter === "'" || caracter === '"')) {
        comilla = caracter;
      } else if (caracter === '`' && siguiente !== undefined && comilla !== "'") {
        valor += siguiente;
        posicion += 1;
      } else {
        if (caracter === '$' && comilla !== "'") dinamica = true;
        valor += caracter;
      }
      posicion += 1;
    }
    return { valor, literal: comando.slice(inicio, posicion), dinamica };
  }

  while (posicion < comando.length) {
    const caracter = comando[posicion];
    const continuacion = /`\r?\n/uy;
    continuacion.lastIndex = posicion;
    if (continuacion.test(comando)) {
      posicion = continuacion.lastIndex;
      continue;
    }
    if (comando.startsWith('<#', posicion)) {
      const fin = comando.indexOf('#>', posicion);
      posicion = fin === -1 ? comando.length : fin + 2;
      continue;
    }
    if (caracter === '#') {
      const salto = comando.indexOf('\n', posicion);
      posicion = salto === -1 ? comando.length : salto;
      continue;
    }

    REDIRECCION.lastIndex = posicion;
    const signo = REDIRECCION.exec(comando)?.[0];
    if (signo) {
      posicion += signo.length;
      if (signo.includes('&')) continue;
      while (comando[posicion] === ' ' || comando[posicion] === '\t') posicion += 1;
      const destino = leerPalabra();
      if (destino.literal) redirecciones.push({ tipo: signo.replace(/^[0-9*]/u, ''), destino, descriptor: 1 });
      continue;
    }

    OPERADOR.lastIndex = posicion;
    const operador = OPERADOR.exec(comando)?.[0];
    if (operador) {
      posicion += operador.length;
      // `& 'ruta con espacios'` llama a un programa; no separa nada.
      if (operador === '&' && palabras.length === 0) continue;
      cerrarSegmento(operador);
      if (FIN_DE_FRASE.has(operador)) cerrarFrase();
      continue;
    }

    if (/[\s,<]/u.test(caracter)) {
      posicion += 1;
      continue;
    }
    palabras.push(leerPalabra());
  }
  cerrarSegmento('');
  cerrarFrase();
  return segmentos;
}
