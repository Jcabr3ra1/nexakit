// Lee una orden de cmd.exe en los mismos segmentos que los otros lectores. En cmd solo entrecomillan las comillas dobles y
// el acento circunflejo escapa el carácter siguiente. No se resuelven las variables.

const REDIRECCION = /[0-9]?>>?(?:&[0-9])?/uy;
const OPERADOR = /&&|\|\||[|&\n()]/uy;
const FIN_DE_PALABRA = /[\s,;|&<>()]/u;
// `rd/s/q C:\` vale igual que `rd /s /q C:\`.
const OPCION_PEGADA = /^(rd|rmdir|del|erase|format)(\/.*)$/iu;

export function leerCmd(comando) {
  let posicion = 0;
  const segmentos = [];
  let palabras = [];
  let redirecciones = [];

  function cerrarSegmento(salida) {
    if (palabras.length || redirecciones.length) {
      // `@orden` solo evita que cmd la repita en pantalla.
      if (palabras[0]?.valor.startsWith('@')) palabras[0] = { ...palabras[0], valor: palabras[0].valor.slice(1) };
      const pegada = OPCION_PEGADA.exec(palabras[0]?.valor ?? '');
      if (pegada) palabras.splice(0, 1, ...pegada.slice(1).map((valor) => ({ valor, literal: valor, dinamica: false })));
      segmentos.push({ palabras, redirecciones, salida, variables: new Map(), frase: [] });
    }
    palabras = [];
    redirecciones = [];
  }

  function leerPalabra() {
    const inicio = posicion;
    let valor = '';
    let entreComillas = false;
    while (posicion < comando.length) {
      const caracter = comando[posicion];
      if (!entreComillas && FIN_DE_PALABRA.test(caracter)) break;
      if (caracter === '"') {
        entreComillas = !entreComillas;
      } else if (caracter === '^' && !entreComillas) {
        posicion += 1;
        valor += comando[posicion] ?? '';
      } else {
        valor += caracter;
      }
      posicion += 1;
    }
    const literal = comando.slice(inicio, posicion);
    return { valor, literal, dinamica: /%[^%\s]+%/u.test(valor) };
  }

  while (posicion < comando.length) {
    REDIRECCION.lastIndex = posicion;
    const signo = REDIRECCION.exec(comando)?.[0];
    if (signo) {
      posicion += signo.length;
      if (signo.includes('&')) continue;
      while (comando[posicion] === ' ' || comando[posicion] === '\t') posicion += 1;
      const destino = leerPalabra();
      if (destino.literal) redirecciones.push({ tipo: signo.replace(/^[0-9]/u, ''), destino, descriptor: Number(/^[0-9]/u.exec(signo)?.[0] ?? 1) });
      continue;
    }

    OPERADOR.lastIndex = posicion;
    const operador = OPERADOR.exec(comando)?.[0];
    if (operador) {
      posicion += operador.length;
      cerrarSegmento(operador);
      continue;
    }
    if (/[\s,;<]/u.test(comando[posicion])) {
      posicion += 1;
      continue;
    }
    palabras.push(leerPalabra());
  }
  cerrarSegmento('');
  return segmentos;
}
