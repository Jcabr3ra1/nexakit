// Lee una orden de PowerShell y la parte en los mismos segmentos que `leerBash`: palabras, variables que la preceden,
// redirecciones y el signo que la separa de la siguiente. Las llaves también separan, para ver lo que hay dentro de un
// `if`. Lo que va entre paréntesis se lee como orden propia (`nivel` dice a qué profundidad) y además deja su valor en la
// orden que lo recibe. Las variables no se resuelven: quedan como texto y marcan la palabra.

const REDIRECCION = /(?:[0-9*])?>>?(?:&[0-9])?/uy;
const OPERADOR = /&&|\|\||[;|&\n{}]/uy;
const FIN_DE_PALABRA = /[\s;|&<>(){},]/u;
const ASIGNACION_ENTORNO = /^\$(?:env:(\w+)|\{env:(\w+)\})$/iu;
const FIN_DE_FRASE = new Set([';', '\n', '&&', '||']);
const GRUPOS_MAXIMOS = 50;
// Texto, variable o número: PowerShell lo toma como valor. Cualquier otra palabra al principio es una orden.
const ES_VALOR = /^(?:['"$]|@['"]|-?\d)/u;
const CARPETA_ACTUAL = new Set(['get-location', 'gl', 'pwd']);
const LISTAN = new Set(['get-childitem', 'gci', 'ls', 'dir']);
const DEVUELVEN_SU_RUTA = new Set(['resolve-path', 'rvpa', 'convert-path', 'cvpa', 'get-item', 'gi']);

/** Quita `return`, el punto que llama a un programa y `$x =`: lo que importa es la orden que viene después. */
function quitarAsignacion(palabras) {
  let resto = palabras;
  if (resto[0]?.literal.toLowerCase() === 'return' || resto[0]?.literal === '.') resto = resto.slice(1);
  if (/^\.['"]/u.test(resto[0]?.literal ?? '')) {
    resto = [{ ...resto[0], valor: resto[0].valor.slice(1), literal: resto[0].literal.slice(1) }, ...resto.slice(1)];
  }
  for (let i = 0; i < resto.length; i += 1) {
    const { valor, literal } = resto[i];
    // `$x`, `[string]$x` o `$a, $b`, y después el signo, pegado o suelto.
    if (!/^[$[]/u.test(literal) && !(i > 0 && /^[-+*/%?]{0,2}=/u.test(literal))) return resto;
    const igual = literal.indexOf('=');
    if (igual === -1) continue;
    if (/['"]/u.test(literal.slice(0, igual))) return resto;
    const pegado = { ...resto[i], valor: valor.slice(valor.indexOf('=') + 1), literal: literal.slice(igual + 1) };
    return [...(pegado.literal ? [pegado] : []), ...resto.slice(i + 1)];
  }
  return resto;
}

/** `$env:NOMBRE = 'valor'` solo en su frase: el permiso que vale para la frase siguiente. */
function leerEntorno({ palabras, redirecciones }) {
  // Entre comillas es un texto que se imprime, no una asignación.
  if (redirecciones.length > 0 || !palabras[0]?.literal.startsWith('$')) return null;
  const texto = palabras.map(({ valor }) => valor).join('');
  const igual = texto.indexOf('=');
  const nombre = ASIGNACION_ENTORNO.exec(texto.slice(0, igual === -1 ? 0 : igual));
  // `$env:X = git …` ejecuta la orden para guardar lo que devuelve.
  if (!nombre || !ES_VALOR.test(quitarAsignacion(palabras)[0]?.literal ?? '""')) return null;
  return [nombre[1] ?? nombre[2], texto.slice(igual + 1)];
}

/** Lo que un paréntesis entrega a la orden de fuera: sus valores, la ruta que resuelve o, si no se sabe, su texto. */
function valoresDelGrupo(segmentos) {
  const enUna = (palabras, separador) => {
    const valor = palabras.map((p) => p.valor).join(separador);
    return [{ valor, literal: valor, dinamica: true }];
  };
  const valores = segmentos.some(({ salida }) => salida === '|')
    ? enUna(segmentos.flatMap(({ palabras }) => palabras), ' ')
    : segmentos.flatMap(({ palabras }) => {
      if (palabras.length === 0) return [];
      if (palabras.every(({ literal }) => ES_VALOR.test(literal))) return palabras;
      const programa = palabras[0].literal.toLowerCase();
      const argumentos = palabras.slice(1).filter(({ literal }) => !literal.startsWith('-'));
      if (DEVUELVEN_SU_RUTA.has(programa)) return argumentos;
      if (CARPETA_ACTUAL.has(programa)) return [{ valor: '.', literal: '.', dinamica: true }];
      // Sin filtro, un listado entrega todo lo que hay en su ruta.
      const filtra = argumentos.length > 1 || palabras.some(({ literal }) => /^-(?:fi(?!le$)|i|ex)/iu.test(literal));
      if (LISTAN.has(programa) && !filtra) return argumentos.length > 0 ? argumentos : [{ valor: '.', literal: '.', dinamica: true }];
      return programa === 'join-path' ? enUna(argumentos, '/') : enUna(palabras, ' ');
    });
  return valores.map((palabra, i) => ({ ...palabra, lista: i > 0 }));
}

export function leerPowerShell(comando) {
  let posicion = 0;
  const segmentos = [];
  const grupos = [];
  let frase = [];
  let variables = new Map();
  let palabras = [];
  let redirecciones = [];
  let trasComa = false;

  function cerrarSegmento(salida) {
    if (palabras.length || redirecciones.length) {
      const segmento = { palabras, redirecciones, salida, nivel: grupos.length };
      frase.push(segmento);
      grupos.at(-1)?.segmentos.push(segmento);
    }
    palabras = [];
    redirecciones = [];
  }

  function cerrarFrase() {
    if (frase.length === 0) return;
    // Al empezar un bloque (`if (…) { $env:X='1'; …`) la asignación comparte frase con lo que abre la llave.
    const sola = frase.length === 1 || ['{', '}'].includes(frase.at(-2).salida);
    const entorno = sola ? leerEntorno(frase.at(-1)) : null;
    if (entorno) frase.pop();
    for (const segmento of frase) {
      const sinAsignar = quitarAsignacion(segmento.palabras);
      const variable = sinAsignar === segmento.palabras ? null : /^(?:\[[^\]]*\])*\$\{?([\w:]+)/u.exec(segmento.palabras[0].literal);
      segmentos.push({ ...segmento, palabras: sinAsignar, variables, frase, asigna: variable?.[1] });
    }
    if (frase.length > 0) variables = new Map();
    if (entorno) variables.set(...entorno);
    frase = [];
  }

  function abrirGrupo() {
    // El `$` de `$(…)` y la arroba de `@(…)` son parte del paréntesis.
    if (['$', '@'].includes(palabras.at(-1)?.literal)) palabras.pop();
    grupos.push({ palabras, redirecciones, segmentos: [] });
    palabras = [];
    redirecciones = [];
  }

  function cerrarGrupo() {
    cerrarSegmento(')');
    const { segmentos: dentro, ...fuera } = grupos.pop();
    palabras = [...fuera.palabras, ...valoresDelGrupo(dentro)];
    redirecciones = fuera.redirecciones;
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
    return { valor, dinamica: inicio[1] === '"' && /\$[\w{(]/u.test(valor) };
  }

  function leerPalabra() {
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
      // También pegado a lo anterior: `$x=@'…`.
      const largo = !comilla && caracter === '@' ? leerTextoLargo() : null;
      if (largo) {
        valor += largo.valor;
        dinamica ||= largo.dinamica;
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
      if (destino.literal) redirecciones.push({ tipo: signo.replace(/^[0-9*]/u, ''), destino, descriptor: Number(/^[0-9]/u.exec(signo)?.[0] ?? 1) });
      continue;
    }

    if (caracter === '(' || caracter === ')') {
      posicion += 1;
      if (caracter === '(' && grupos.length < GRUPOS_MAXIMOS) abrirGrupo();
      else if (caracter === ')' && grupos.length > 0) cerrarGrupo();
      else cerrarSegmento(caracter);
      continue;
    }

    OPERADOR.lastIndex = posicion;
    const operador = OPERADOR.exec(comando)?.[0];
    if (operador) {
      posicion += operador.length;
      // `& 'ruta con espacios'` llama a un programa; no separa nada.
      if (operador === '&' && palabras.length === 0) continue;
      cerrarSegmento(operador);
      if (FIN_DE_FRASE.has(operador) && grupos.length === 0) cerrarFrase();
      continue;
    }

    if (/[\s,<]/u.test(caracter)) {
      if (caracter === ',') trasComa = true;
      posicion += 1;
      continue;
    }
    palabras.push({ ...leerPalabra(), lista: trasComa });
    trasComa = false;
  }
  while (grupos.length > 0) cerrarGrupo();
  cerrarSegmento('');
  cerrarFrase();
  return segmentos;
}
