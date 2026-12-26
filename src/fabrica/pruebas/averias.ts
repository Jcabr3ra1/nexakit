import { spawn } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';

/** Un cambio pequeño que estropea el código a propósito: si las pruebas no se enteran, esa línea puede estar sin vigilar. */
export interface Averia {
  archivo: string;
  linea: number;
  /** Trozo del archivo que se sustituye por `nuevo`. */
  desde: number;
  hasta: number;
  nuevo: string;
}

type Lenguaje = 'js' | 'py';

const lenguajeDe = (ruta: string): Lenguaje | null => (/\.[cm]?[jt]sx?$/iu.test(ruta) ? 'js' : /\.py$/iu.test(ruta) ? 'py' : null);

/**
 * Lo que borra, sobrescribe, ejecuta o envía algo fuera de la prueba. Estropear la condición que lo protege podría hacerlo de verdad, así que
 * no se toca nada de la función donde esté, ni las líneas de alrededor.
 */
const PELIGRO = new RegExp(
  [
    '\\b(?:rm|rmdir|rmSync|rmdirSync|rmtree|unlink\\w*|rimraf|truncate\\w*|execFile\\w*|execSync|execa\\w*|spawn\\w*|fork|kill\\w*|popen|subprocess|axios|requests|httpx|urllib|urlopen|smtplib|nodemailer|writeFile\\w*|copyFile\\w*|cpSync|createWriteStream|write_text|write_bytes|copytree|copy2)\\b',
    '\\bfs\\.(?:promises\\.)?cp\\s*\\(|\\bshutil\\.\\w+\\s*\\(|\\bos\\.(?:replace|link|symlink)\\s*\\(',
    '(?<![.\\w])exec\\s*\\(',
    '\\b(?:remove\\w*|delete\\w*|destroy\\w*|drop\\w*|move|rename\\w*|system|fetch|(?<!\\bres(?:ponse)?\\.)send\\w*|publish\\w*)\\s*\\(',
    '\\bhttps?\\.(?:request|get|post|put|patch)\\s*\\(',
    'borrar|eliminar|enviar',
  ].join('|'),
  'iu',
);
/** Con uno de estos módulos en el archivo, `cp.exec(…)`, `run(…)` y las plantillas `$` ejecutan órdenes; sin ellos, `exec` suele ser de una expresión regular. */
const EJECUTA = /child_process|\bsubprocess\b|['"](?:zx|execa|bun)\b|\bBun\b/u;
const PELIGRO_SI_EJECUTA = /\b(?:exec|run|call|check_call|check_output)\w*\s*\(|\$\s*`/u;
/** Va dentro de un texto: una consulta que borra o el modo de escritura de un archivo. */
const PELIGRO_EN_TEXTO = /\bopen\s*\([^\n]*,\s*(?:mode\s*=\s*)?['"][wax]|\b(?:DELETE\s+FROM|DROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW)|TRUNCATE\s+TABLE)\b/iu;
const LINEAS_ANTES = 1;
const LINEAS_DESPUES = 5;

/** Sin efecto en lo que hace el programa, o no son código que se ejecute en una prueba. */
const SIN_INTERES = /\b(?:console|logger|logging|log|debug)\s*[.(]|^\s*(?:import|from|export\s+\*|export\s*\{)|^\s*print\s*\(|__name__/u;

/** Copia de `texto`, del mismo largo, con los comentarios en blanco y el contenido de los textos tapado. */
function tapar(texto: string, lenguaje: Lenguaje): string {
  const salida = texto.split('');
  const tapa = (desde: number, hasta: number, con: string): void => {
    for (let i = desde; i < hasta && i < salida.length; i += 1) if (salida[i] !== '\n' && salida[i] !== '\r') salida[i] = con;
  };
  /** Llaves abiertas dentro de cada `${}` en curso. */
  const plantillas: number[] = [];
  let i = 0;
  const finDe = (cierre: string, desde: number, variasLineas: boolean): number => {
    for (let j = desde; j < texto.length; j += 1) {
      if (texto[j] === '\\') j += 1;
      else if (texto.startsWith(cierre, j)) return j;
      else if (texto[j] === '\n' && !variasLineas) return j;
    }
    return texto.length;
  };
  /** Tapa desde `desde` hasta el final de la plantilla o hasta su próximo `${`. */
  const plantilla = (desde: number): number => {
    for (let j = desde; j < texto.length; j += 1) {
      if (texto[j] === '\\') j += 1;
      else if (texto[j] === '`') {
        tapa(desde, j, '_');
        return j + 1;
      } else if (texto[j] === '$' && texto[j + 1] === '{') {
        tapa(desde, j, '_');
        plantillas.push(0);
        return j + 2;
      }
    }
    tapa(desde, texto.length, '_');
    return texto.length;
  };
  while (i < texto.length) {
    const c = texto[i] as string;
    if (lenguaje === 'py') {
      if (c === '#') {
        const fin = finDe('\n', i, true);
        tapa(i, fin, ' ');
        i = fin;
      } else if (c === '"' || c === "'") {
        const cierre = texto.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
        const fin = finDe(cierre, i + cierre.length, cierre.length === 3);
        tapa(i + cierre.length, fin, '_');
        i = fin + cierre.length;
      } else i += 1;
      continue;
    }
    if (texto.startsWith('//', i) || texto.startsWith('/*', i)) {
      const bloque = texto[i + 1] === '*';
      const cierre = texto.indexOf(bloque ? '*/' : '\n', i + 2);
      const fin = cierre === -1 ? texto.length : cierre + (bloque ? 2 : 0);
      tapa(i, fin, ' ');
      i = fin;
    } else if (c === '"' || c === "'") {
      const fin = finDe(c, i + 1, false);
      tapa(i + 1, fin, '_');
      i = fin + 1;
    } else if (c === '`') i = plantilla(i + 1);
    else if (c === '/' && /(?:^|[(,=:[!&|?{};\n]|=>|(?<!\+)\+|\b(?:return|typeof|case))\s*$/u.test(salida.slice(Math.max(0, i - 40), i).join(''))) {
      // Una expresión regular, y no una división: va donde empieza una expresión. Una `/` dentro de `[]` no la cierra.
      let j = i + 1;
      for (let clase = false; j < texto.length && texto[j] !== '\n'; j += 1) {
        if (texto[j] === '\\') j += 1;
        else if (texto[j] === '[') clase = true;
        else if (texto[j] === ']') clase = false;
        else if (texto[j] === '/' && !clase) break;
      }
      tapa(i + 1, j, '_');
      i = j + 1;
    } else {
      const abiertas = plantillas.length - 1;
      if (abiertas >= 0 && c === '{') plantillas[abiertas] = (plantillas[abiertas] as number) + 1;
      if (abiertas >= 0 && c === '}') {
        if (plantillas[abiertas] === 0) {
          plantillas.pop();
          i = plantilla(i + 1);
          continue;
        }
        plantillas[abiertas] = (plantillas[abiertas] as number) - 1;
      }
      i += 1;
    }
  }
  return salida.join('');
}

/** El código sin tipos, del mismo largo, o `null` si no se puede quitar (enums, JSX): ahí no se tocan los booleanos. */
function sinTipos(texto: string): string | null {
  const avisar = process.emitWarning;
  // Node avisa de que la función es experimental, y ese aviso saldría en medio de la respuesta.
  process.emitWarning = () => {};
  try {
    const limpio = stripTypeScriptTypes(texto, { mode: 'strip' });
    return limpio.length === texto.length ? limpio : null;
  } catch {
    return null;
  } finally {
    process.emitWarning = avisar;
  }
}

/** Si Node sabe leer ese código. Un enum es correcto, aunque no se le puedan quitar los tipos. */
function seLee(texto: string): boolean {
  const avisar = process.emitWarning;
  process.emitWarning = () => {};
  try {
    stripTypeScriptTypes(texto, { mode: 'strip' });
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX';
  } finally {
    process.emitWarning = avisar;
  }
}

/** Lo compila sin ejecutarlo. Sin Python no se sabe, y se da por bueno. */
const compilaPython = (texto: string, python: string): Promise<boolean> =>
  new Promise((resolve) => {
    const hijo = spawn(python, ['-I', '-c', 'import sys, warnings; warnings.simplefilter("ignore"); compile(sys.stdin.buffer.read(), "x", "exec")'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, timeout: 10_000 });
    hijo.on('error', () => resolve(true));
    hijo.on('exit', (codigo) => resolve(codigo !== 1));
    hijo.stdin.on('error', () => {});
    hijo.stdin.end(texto);
  });

/** Si el código estropeado sigue siendo código: uno que no se puede leer falla siempre, y parecería que las pruebas se enteran. */
export async function sintaxisValida(ruta: string, antes: string, ahora: string, python: string): Promise<boolean> {
  if (lenguajeDe(ruta) === 'py') return !(await compilaPython(antes, python)) || (await compilaPython(ahora, python));
  return !seLee(antes) || seLee(ahora);
}

/** Posición del paréntesis que cierra el que hay en `abre`, o -1. */
function cierreDe(texto: string, abre: number): number {
  let nivel = 0;
  for (let i = abre; i < texto.length; i += 1) {
    if (texto[i] === '(') nivel += 1;
    else if (texto[i] === ')' && (nivel -= 1) === 0) return i;
  }
  return -1;
}

const COMPARAR: Readonly<Record<string, string>> = { '===': '!==', '!==': '===', '==': '!=', '!=': '==', '<=': '<', '>=': '>', '<': '<=', '>': '>=' };
// `<` y `>` sueltos, solo entre espacios: pegados pueden ser una etiqueta o un genérico.
const RE_COMPARAR_CLARO = /(?<![=!<>])(?:===|!==|==|!=|<=|>=)(?![=>])/gu;
const RE_COMPARAR = new RegExp(`${RE_COMPARAR_CLARO.source}|(?<=\\s)[<>](?=\\s)`, 'gu');

const LOGICA: Readonly<Record<Lenguaje, { re: RegExp; otro: Readonly<Record<string, string>> }>> = {
  js: { re: /&&(?!=)|\|\|(?!=)/gu, otro: { '&&': '||', '||': '&&' } },
  py: { re: /\b(?:and|or)\b/gu, otro: { and: 'or', or: 'and' } },
};
const BOOLEANO: Readonly<Record<Lenguaje, { re: RegExp; otro: Readonly<Record<string, string>> }>> = {
  js: { re: /(?<![.\w$])(?:true|false)(?![\w$]|\s*:)/gu, otro: { true: 'false', false: 'true' } },
  py: { re: /\b(?:True|False)\b/gu, otro: { True: 'False', False: 'True' } },
};
const LLAMADA = /^\s*(?:await\s+)?(?!(?:super|if|for|while|switch|catch|return|function|with|elif|assert|raise|del|not)\b)[\w$][\w$.?]*\(/u;

/**
 * Por cada línea, si está en una función con algo peligroso. La función se reconoce por la sangría: lo que cuelga de una línea
 * sin sangrar o, en una clase, cada método.
 */
function enPeligro(visibles: readonly string[], originales: readonly string[]): boolean[] {
  const ejecuta = originales.some((l) => EJECUTA.test(l));
  const peligrosa = visibles.map((l, i) => PELIGRO.test(l) || PELIGRO_EN_TEXTO.test(originales[i] as string) || (ejecuta && PELIGRO_SI_EJECUTA.test(l)));
  const sangria = (l: string): number => l.length - l.trimStart().length;
  const resultado = visibles.map((_, i) => peligrosa.slice(Math.max(0, i - LINEAS_ANTES), i + LINEAS_DESPUES + 1).includes(true));
  let nivel = 0;
  let desde = 0;
  const cerrar = (hasta: number): void => {
    if (peligrosa.slice(desde, hasta).includes(true)) resultado.fill(true, desde, hasta);
    desde = hasta;
  };
  for (const [i, l] of visibles.entries()) {
    // Ni un cierre, ni la continuación de un `if`, ni el texto de una plantilla, que puede ir pegado al margen, empiezan nada.
    if (l.trim() === '' || /^\s*(?:[)\]}`]|(?:else|elif|except|catch|finally)\b)/u.test(l) || (l.startsWith('_') && !(originales[i] as string).startsWith('_'))) continue;
    if (sangria(l) > nivel) continue;
    cerrar(i);
    const siguiente = visibles.slice(i + 1).find((x) => x.trim() !== '') ?? '';
    nivel = /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\b/u.test(l) ? sangria(siguiente) : sangria(l) === 0 ? 0 : nivel;
  }
  cerrar(visibles.length);
  return resultado;
}

/** Las averías posibles en esas líneas (contando desde 1). Vacío en los lenguajes que no conoce. En `protegidas` apunta las que no toca por peligrosas. */
export function averiasDe(ruta: string, texto: string, lineas: ReadonlySet<number>, protegidas: Set<number> = new Set()): Averia[] {
  const lenguaje = lenguajeDe(ruta);
  if (lenguaje === null) return [];
  const conTipos = /\.[cm]?tsx?$/iu.test(ruta);
  const limpio = conTipos ? sinTipos(texto) : texto;
  const tapado = tapar(limpio ?? texto, lenguaje);
  // Con JSX no se puede comprobar después si sigue siendo código: ahí solo se hacen los cambios que nunca lo rompen.
  const comprobable = lenguaje === 'py' || seLee(texto);
  const originales = texto.split('\n');
  const visibles = tapado.split('\n');
  const peligro = enPeligro(visibles, originales);
  const averias: Averia[] = [];
  let inicio = 0;
  for (const [i, visible] of visibles.entries()) {
    const base = inicio;
    inicio += visible.length + 1;
    const linea = i + 1;
    if (!lineas.has(linea) || visible.trim() === '' || SIN_INTERES.test(visible)) continue;
    const anotar = (desde: number, hasta: number, nuevo: string): void => {
      averias.push({ archivo: ruta, linea, desde: base + desde, hasta: base + hasta, nuevo });
    };
    const cambiar = (re: RegExp, otro: Readonly<Record<string, string>>): void => {
      for (const m of visible.matchAll(re)) anotar(m.index, m.index + m[0].length, otro[m[0]] as string);
    };
    cambiar(comprobable ? RE_COMPARAR : RE_COMPARAR_CLARO, COMPARAR);
    cambiar(LOGICA[lenguaje].re, LOGICA[lenguaje].otro);
    if (limpio !== null) cambiar(BOOLEANO[lenguaje].re, BOOLEANO[lenguaje].otro);
    if (lenguaje === 'js') {
      const si = /\bif\s*\(/u.exec(visible);
      if (si !== null) {
        const abre = base + si.index + si[0].length;
        const cierra = cierreDe(tapado, abre - 1);
        if (cierra !== -1) averias.push({ archivo: ruta, linea, desde: abre, hasta: cierra, nuevo: `!(${texto.slice(abre, cierra)})` });
      }
    } else {
      const si = /^(\s*(?:el)?if\s+)(.+):\s*$/u.exec(visible);
      if (si !== null) {
        const desde = (si[1] as string).length;
        const hasta = desde + (si[2] as string).length;
        anotar(desde, hasta, `not (${(originales[i] as string).slice(desde, hasta)})`);
      }
    }
    // Quitar una llamada suelta, si ocupa la línea entera y no es la continuación de otra.
    const llamada = LLAMADA.exec(visible);
    if (llamada !== null && comprobable) {
      const cierra = cierreDe(visible, llamada[0].length - 1);
      const resto = cierra === -1 ? 'x' : visible.slice(cierra + 1).trim();
      const previa = visibles.slice(0, i).findLast((l) => l.trim() !== '')?.trim() ?? '';
      const siguiente = visibles.slice(i + 1).find((l) => l.trim() !== '')?.trim() ?? '';
      const sola = lenguaje === 'py'
        ? resto === '' && (previa === '' || !/[([{,\\=]$/u.test(previa))
        : (resto === ';' || resto === '') && (previa === '' || /[;{}]$/u.test(previa)) && !/^[.?:&|+)\]]/u.test(siguiente);
      if (sola) anotar(visible.length - visible.trimStart().length, visible.trimEnd().length, lenguaje === 'py' ? 'pass' : ';');
    }
  }
  return averias.filter((a) => {
    if (peligro[a.linea - 1] === true) protegidas.add(a.linea);
    return peligro[a.linea - 1] !== true;
  });
}

/** Un número que depende solo del texto: la muestra es la misma cada vez, y repetir la medida tras corregir se puede comparar. */
function huella(texto: string): number {
  let h = 2166136261;
  for (let i = 0; i < texto.length; i += 1) h = Math.imul(h ^ texto.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Como mucho `max`, por turnos entre archivos para que uno grande no se las lleve todas. Primero una de cada línea; si aún caben,
 * las demás de esas líneas.
 */
export function elegirAverias(porArchivo: readonly (readonly Averia[])[], max: number): Averia[] {
  const colas = porArchivo.map((lista) => {
    const orden = (a: Averia): number => huella(`${a.archivo}:${a.linea}:${a.nuevo}`);
    const vistas = new Set<number>();
    const primeras: Averia[] = [];
    const resto: Averia[] = [];
    for (const a of [...lista].sort((x, y) => orden(x) - orden(y) || x.desde - y.desde)) {
      (vistas.has(a.linea) ? resto : primeras).push(a);
      vistas.add(a.linea);
    }
    return [...primeras, ...resto];
  });
  const elegidas: Averia[] = [];
  for (let i = 0; elegidas.length < max && colas.some((c) => i < c.length); i += 1) {
    for (const cola of colas) {
      const a = cola[i];
      if (a !== undefined && elegidas.length < max) elegidas.push(a);
    }
  }
  return elegidas;
}

/** Cuántas líneas admiten alguna avería. */
export const lineasConAverias = (porArchivo: readonly (readonly Averia[])[]): number => porArchivo.reduce((n, lista) => n + new Set(lista.map((a) => a.linea)).size, 0);
