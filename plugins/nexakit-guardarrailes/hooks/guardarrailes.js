import { leerCmd } from './cmd.js';
import { ordenEnContenedor, perdidaDeDatos } from './datos.js';
import { leerPowerShell } from './powershell.js';

const PELIGRO = 'NEXAKIT_PELIGRO';
const SECRETO = 'NEXAKIT_SECRETO';
const COMMIT = 'NEXAKIT_COMMIT';

const ASIGNACION = /^[a-zA-Z_][a-zA-Z_0-9]*=/u;
const REDIRECCION = /(?:[0-9]*(?:<<<|<<-|<<|>>|>\||>&|<&|<>|>|<)|&>>?)/uy;
const OPERADOR = /(?:&&|\|\||\|&|[;|&\n])/uy;
const FIN_DE_PALABRA = /[\s;|&<>]/u;
const HEREDOC = new Set(['<<', '<<-']);
const ESCRITURA = new Set(['>', '>>', '>|', '&>', '&>>']);
const TUBERIA = new Set(['|', '|&']);

/** El programa sin su ruta ni extensión, y en minúsculas: en Windows `GIT.EXE` también es Git. */
function nombre(ruta) {
  return ruta.split(/[/\\]/u).at(-1).replace(/\.(?:exe|cmd|bat)$/iu, '').toLowerCase();
}

// Programas que solo anteponen algo a otro comando: se saltan para analizar el comando real.
// Las opciones de cada uno que consumen la palabra siguiente se listan para no confundirla con el comando.
const ENVOLTORIOS = new Map([
  ['sudo', new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U'])],
  ['doas', new Set(['-u', '-C'])],
  ['env', new Set(['-u', '-C', '-S'])],
  ['nice', new Set(['-n'])],
  ['nohup', new Set()],
  ['time', new Set()],
  ['command', new Set()],
  ['exec', new Set()],
]);

function guardarAsignacion(variables, valor) {
  const igual = valor.indexOf('=');
  variables.set(valor.slice(0, igual), valor.slice(igual + 1));
}

function prepararSegmento(palabras, redirecciones, salida) {
  const variables = new Map();
  let inicio = 0;
  while (inicio < palabras.length && ASIGNACION.test(palabras[inicio].literal)) {
    guardarAsignacion(variables, palabras[inicio].valor);
    inicio += 1;
  }

  while (inicio < palabras.length && ENVOLTORIOS.has(nombre(palabras[inicio].valor))) {
    const conValor = ENVOLTORIOS.get(nombre(palabras[inicio].valor));
    inicio += 1;
    while (inicio < palabras.length) {
      const { valor, literal } = palabras[inicio];
      if (ASIGNACION.test(literal)) {
        guardarAsignacion(variables, valor);
        inicio += 1;
      } else if (valor.startsWith('-') && valor !== '-') {
        inicio += conValor.has(valor) ? 2 : 1;
      } else {
        break;
      }
    }
  }

  return { palabras: palabras.slice(inicio), variables, redirecciones, salida };
}

// Lee palabras, operadores y redirecciones de comandos simples. Conserva los datos
// literales de los heredocs y trata las expansiones como texto sin resolver.
function leerBash(comando) {
  let posicion = 0;
  const redireccion = new RegExp(REDIRECCION);
  const operador = new RegExp(OPERADOR);

  function leerCuerpo({ destino, tipo }) {
    const lineas = [];
    while (posicion < comando.length) {
      const salto = comando.indexOf('\n', posicion);
      const fin = salto === -1 ? comando.length : salto;
      let linea = comando.slice(posicion, fin);
      posicion = salto === -1 ? fin : fin + 1;
      if (tipo === '<<-') linea = linea.replace(/^\t+/u, '');
      if (linea === destino.valor) break;
      lineas.push(linea);
    }
    return lineas.join('\n');
  }

  function leerPalabra(cierre, esDelimitador = false) {
    const inicio = posicion;
    let valor = '';
    let comilla = '';
    let dinamica = false;
    while (posicion < comando.length) {
      const caracter = comando[posicion];
      const siguiente = comando[posicion + 1];
      if (!comilla && (caracter === cierre || FIN_DE_PALABRA.test(caracter))) break;

      if (caracter === comilla) {
        comilla = '';
      } else if (!comilla && (caracter === "'" || caracter === '"')) {
        comilla = caracter;
      } else if (caracter === '\\' && siguiente && comilla !== "'" &&
                 (!comilla || ['$', '`', '"', '\\', '\n'].includes(siguiente))) {
        if (siguiente !== '\n') valor += siguiente;
        posicion += 1;
      } else if (!esDelimitador && comilla !== "'" && caracter === '$' && siguiente === '(') {
        const inicioSustitucion = posicion;
        posicion += 2;
        const segmentos = leerSegmentos(')');
        const contenido = leerCatConHeredoc(segmentos);
        if (contenido === null) {
          dinamica = true;
          valor += comando.slice(inicioSustitucion, posicion);
        } else {
          valor += contenido.replace(/\n+$/u, '');
        }
        continue;
      } else if (!esDelimitador && comilla !== "'" && caracter === '`') {
        const inicioSustitucion = posicion;
        posicion += 1;
        while (posicion < comando.length && comando[posicion] !== '`') {
          posicion += comando[posicion] === '\\' && comando[posicion + 1] ? 2 : 1;
        }
        if (comando[posicion] === '`') posicion += 1;
        dinamica = true;
        valor += comando.slice(inicioSustitucion, posicion);
        continue;
      } else {
        if (!esDelimitador && comilla !== "'" && caracter === '$' && /[\w{?*@!#$-]/u.test(siguiente ?? '')) {
          dinamica = true;
        }
        valor += caracter;
      }
      posicion += 1;
    }
    return { valor, literal: comando.slice(inicio, posicion), dinamica };
  }

  function leerSegmentos(cierre) {
    const segmentos = [];
    const pendientes = [];
    let palabras = [];
    let redirecciones = [];

    while (posicion < comando.length) {
      const caracter = comando[posicion];
      if (caracter === cierre) {
        posicion += 1;
        break;
      }
      if (comando.startsWith('\\\n', posicion)) {
        posicion += 2;
        continue;
      }
      if (caracter === '#') {
        const salto = comando.indexOf('\n', posicion);
        posicion = salto === -1 ? comando.length : salto;
        continue;
      }

      redireccion.lastIndex = posicion;
      const signo = redireccion.exec(comando)?.[0];
      if (signo) {
        posicion += signo.length;
        while (comando[posicion] === ' ' || comando[posicion] === '\t') posicion += 1;
        const tipo = signo.replace(/^[0-9]+/u, '');
        const destino = leerPalabra(cierre, HEREDOC.has(tipo));
        if (destino.literal) {
          const descriptor = Number(signo.slice(0, -tipo.length) || (tipo.startsWith('<') ? 0 : 1));
          const entrada = { tipo, destino, descriptor };
          redirecciones.push(entrada);
          if (HEREDOC.has(tipo)) pendientes.push(entrada);
        }
        continue;
      }

      operador.lastIndex = posicion;
      const salida = operador.exec(comando)?.[0];
      if (salida) {
        if (palabras.length || redirecciones.length) {
          segmentos.push(prepararSegmento(palabras, redirecciones, salida));
          palabras = [];
          redirecciones = [];
        }
        posicion += salida.length;
        if (salida === '\n') {
          for (const entrada of pendientes) entrada.cuerpo = leerCuerpo(entrada);
          pendientes.length = 0;
        }
        continue;
      }

      if (/\s/u.test(caracter)) {
        posicion += 1;
        continue;
      }
      palabras.push(leerPalabra(cierre));
    }

    if (palabras.length || redirecciones.length) {
      segmentos.push(prepararSegmento(palabras, redirecciones, ''));
    }
    return segmentos;
  }

  return leerSegmentos();
}

function cuerpoHeredoc(entrada) {
  if (entrada?.cuerpo === undefined) return null;
  const { destino, cuerpo } = entrada;
  const expande = destino.valor === destino.literal;
  return expande && /[\x60$]/u.test(cuerpo) ? null : cuerpo;
}

function leerCatConHeredoc(segmentos) {
  if (segmentos.length !== 1) return null;
  const [{ palabras, redirecciones }] = segmentos;
  if (palabras.length !== 1 || nombre(palabras[0].valor) !== 'cat' || redirecciones.length !== 1) {
    return null;
  }
  return cuerpoHeredoc(ultimaEntrada(redirecciones));
}

function ultimaEntrada(redirecciones) {
  return redirecciones.findLast(({ descriptor }) => descriptor === 0);
}

// Una opción corta con valor consume lo que le sigue en el mismo grupo o la
// palabra siguiente. Las palabras después de -- siempre son argumentos.
function leerOpciones(palabras, cortasConValor = '', largasConValor = [], equivalentes = {}) {
  const opciones = new Map();
  const argumentos = [];
  let finDeOpciones = false;

  function agregar(opcion, valor) {
    const clave = equivalentes[opcion] ?? opcion;
    if (!opciones.has(clave)) opciones.set(clave, []);
    opciones.get(clave).push(valor);
  }

  for (let i = 0; i < palabras.length; i += 1) {
    const palabra = palabras[i];
    const { valor } = palabra;
    if (finDeOpciones || !valor.startsWith('-') || valor === '-') {
      argumentos.push(valor);
    } else if (valor === '--') {
      finDeOpciones = true;
    } else if (valor.startsWith('--')) {
      const igual = valor.indexOf('=');
      const opcion = igual === -1 ? valor : valor.slice(0, igual);
      const valorOpcion = igual === -1
        ? (largasConValor.includes(opcion) ? palabras[++i] : undefined)
        : { valor: valor.slice(igual + 1), dinamica: palabra.dinamica };
      agregar(opcion, valorOpcion);
    } else {
      for (let j = 1; j < valor.length; j += 1) {
        const letra = valor[j];
        if (cortasConValor.includes(letra)) {
          const pegado = valor.slice(j + 1);
          agregar(`-${letra}`, pegado ? { valor: pegado, dinamica: palabra.dinamica } : palabras[++i]);
          break;
        }
        agregar(`-${letra}`, undefined);
      }
    }
  }

  return { opciones, argumentos };
}

const GIT_GLOBALES_CON_VALOR = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env',
]);

function inicioSubcomandoGit(palabras) {
  let i = 1;
  while (i < palabras.length && palabras[i].valor.startsWith('-')) {
    if (GIT_GLOBALES_CON_VALOR.has(palabras[i].valor)) i += 1;
    i += 1;
  }
  return i;
}

// La raíz, un disco, la carpeta personal, las del sistema, la actual y las que la contienen, con o sin `/*` al final.
const CARPETA_POR_VARIABLE = '(?:env:)?(?:HOME|USERPROFILE|PWD|SystemDrive|SystemRoot)';
const RUTA_AMPLIA = new RegExp(`^(?:${[
  '\\*(?:\\.\\*)?', '~', '\\.\\.?(?:/\\.\\.?)*', '(?:[a-z]:)?(?:/\\.\\.)+',
  `\\$${CARPETA_POR_VARIABLE}`, `\\$\\{${CARPETA_POR_VARIABLE}\\}`, '%(?:USERPROFILE|SystemDrive|SystemRoot|CD)%',
  '(?:[a-z]:|/(?:mnt/)?[a-z])(?:/(?:Users(?:/[^/]+)?|Windows|Program Files(?: \\(x86\\))?|ProgramData))?',
  '/(?:home|Users)(?:/[^/]+)?', '/(?:etc|usr|var|bin|lib|opt|boot|root)',
].join('|')})$`, 'iu');

const TODO_LO_DE_DENTRO = new Set(['', '.', '*', '*.*']);

function esRutaAmplia(ruta) {
  if (!ruta) return false;
  const partes = ruta.replaceAll('\\', '/').split('/');
  while (partes.length > 1 && TODO_LO_DE_DENTRO.has(partes.at(-1))) partes.pop();
  const limpia = partes.join('/');
  return limpia === '' || RUTA_AMPLIA.test(limpia);
}

function peligroGit(subcomando, palabras) {
  switch (subcomando) {
    case 'push': {
      const { opciones } = leerOpciones(palabras, 'o', ['--push-option', '--receive-pack', '--repo', '--exec']);
      return opciones.has('-f') || opciones.has('--force') ? 'El push forzaría la actualización remota' : null;
    }
    case 'reset':
      return leerOpciones(palabras).opciones.has('--hard') ? 'El reset descartaría cambios locales' : null;
    case 'clean': {
      const { opciones } = leerOpciones(palabras, 'e', ['--exclude']);
      return opciones.has('-f') && opciones.has('-d') && !opciones.has('-n') && !opciones.has('--dry-run')
        ? 'La limpieza eliminaría archivos y directorios sin seguimiento'
        : null;
    }
    case 'checkout':
    case 'restore': {
      const { opciones, argumentos } = leerOpciones(
        palabras, subcomando === 'checkout' ? 'bB' : 's', ['--source', '--pathspec-from-file', '--conflict'],
      );
      const creaRama = subcomando === 'checkout' && (opciones.has('-b') || opciones.has('-B'));
      // Con --staged y sin --worktree, restore solo saca del área de preparación y no toca los archivos.
      const soloPreparacion = subcomando === 'restore' && (opciones.has('--staged') || opciones.has('-S')) &&
        !opciones.has('--worktree') && !opciones.has('-W');
      return !creaRama && !soloPreparacion && argumentos.includes('.')
        ? 'La operación restauraría todo el árbol de trabajo'
        : null;
    }
    case 'branch': {
      const { opciones, argumentos } = leerOpciones(palabras, '', ['--format', '--sort']);
      return opciones.has('-D') && argumentos.some((rama) => rama === 'main' || rama === 'master')
        ? 'Se eliminaría por la fuerza la rama main o master'
        : null;
    }
    default:
      return null;
  }
}

function peligroPosix({ palabras, salida }, siguiente) {
  const [programa, ...args] = palabras;
  switch (nombre(programa?.valor ?? '')) {
    case 'rm': {
      const { opciones, argumentos } = leerOpciones(args);
      const recursivo = opciones.has('-r') || opciones.has('-R') || opciones.has('--recursive');
      const forzado = opciones.has('-f') || opciones.has('--force');
      return recursivo && forzado && argumentos.some(esRutaAmplia)
        ? 'El borrado recursivo y forzado afectaría una ruta amplia'
        : null;
    }
    case 'git': {
      const inicio = inicioSubcomandoGit(palabras);
      return peligroGit(palabras[inicio]?.valor, palabras.slice(inicio + 1));
    }
    case 'chmod': {
      const { opciones, argumentos } = leerOpciones(args, '', ['--reference']);
      return (opciones.has('-R') || opciones.has('--recursive')) && argumentos[0] === '777'
        ? 'El cambio recursivo daría todos los permisos a cualquier usuario'
        : null;
    }
    case 'curl': {
      const interprete = nombre(siguiente?.palabras[0]?.valor ?? '');
      return TUBERIA.has(salida) && (interprete === 'sh' || interprete === 'bash')
        ? 'La descarga se ejecutaría directamente en la shell'
        : null;
    }
    default:
      return null;
  }
}

const BORRAN_EN_POWERSHELL = new Set(['remove-item', 'ri', 'rm', 'rd', 'rmdir', 'del', 'erase']);
const LISTAN = new Set(['get-childitem', 'gci', 'ls', 'dir', 'get-item', 'gi']);
const DESCARGAN = new Set(['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'curl', 'wget']);
const EJECUTAN_TEXTO = new Set(['invoke-expression', 'iex']);
const SHELLS_POSIX = new Set(['bash', 'sh', 'zsh', 'dash']);
const BORRAN_DISCOS = new Set(['format-volume', 'clear-disk', 'remove-partition']);
const TEXTO_CON_DESCARGA = /\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b|\.Download(?:String|Data)/iu;
const BORRA_UN_DISCO = 'La operación borraría un disco o una partición';
const BORRA_RUTA_AMPLIA = 'El borrado recursivo afectaría una ruta amplia';
const EJECUTA_DESCARGA = 'La descarga se ejecutaría directamente en la shell';

// Los parámetros sin valor; de los demás, el valor es la palabra siguiente o lo que va tras los dos puntos.
const INTERRUPTOR = /^-(?:r|re\w*|f|fo\w*|w|wh\w*|wi|conf\w*|cf|verb\w*|vb|deb\w*|db|di\w*|h\w*|no\w*|app\w*|pas\w*|asb\w*|file|s|sy\w*|a[dfhrs])$/iu;
const DESTINO = /^-(?:p|pa|pat|path|pspath|lit\w*|lp|filep\w*)$/iu;

/** Los argumentos de un cmdlet: `{ parametro, valor }`, y en los sueltos `posicion`. */
function leerParametros(palabras) {
  const leidos = [];
  let abierto = null;
  let posicion = -1;
  for (const { valor, literal, lista } of palabras.slice(1)) {
    const parametro = /^(-[a-z]\w*)(?::(.*))?$/isu.exec(literal.startsWith('-') ? valor : '');
    if (parametro) {
      const [, nombreParametro, pegado] = parametro;
      const completo = pegado || (pegado === undefined && INTERRUPTOR.test(nombreParametro));
      if (completo) leidos.push({ parametro: nombreParametro, valor: pegado ?? '' });
      abierto = completo ? null : nombreParametro;
    } else if (lista && leidos.length > 0) {
      leidos.push({ ...leidos.at(-1), valor });
    } else if (abierto) {
      leidos.push({ parametro: abierto, valor });
      abierto = null;
    } else {
      posicion += 1;
      leidos.push({ parametro: null, posicion, valor });
    }
  }
  return leidos;
}

const activo = (parametros, patron) => parametros.some(({ parametro, valor }) => patron.test(parametro ?? '') && !/^\$?false$/iu.test(valor));
const rutasDe = (parametros) => parametros.filter(({ parametro }) => parametro === null || DESTINO.test(parametro)).map(({ valor }) => valor);
const conFiltro = (parametros) => parametros.some(({ parametro, valor }) => /^-(?:i|in\w*|fi|filt\w*)$/iu.test(parametro ?? '') && !/^\*(?:\.\*)?$/u.test(valor));

/** El segmento de al lado en la misma tubería, sin contar lo que va dentro de paréntesis. */
function vecino(segmentos, i, paso) {
  const nivel = segmentos[i].nivel ?? 0;
  let j = i + paso;
  while (segmentos[j] && (segmentos[j].nivel ?? 0) > nivel) j += paso;
  const izquierdo = paso < 0 ? segmentos[j] : segmentos[i];
  return segmentos[j] && (segmentos[j].nivel ?? 0) === nivel && TUBERIA.has(izquierdo.salida) ? segmentos[j] : undefined;
}

const programaDe = (segmento) => nombre(segmento?.palabras[0]?.valor ?? '');

/** Un motivo, `''` si es una simulación con -WhatIf y `null` si PowerShell no tiene nada propio que decir. */
function peligroPowerShell(segmentos, i) {
  const { palabras, frase } = segmentos[i];
  const programa = programaDe(segmentos[i]);
  const siguiente = programaDe(vecino(segmentos, i, 1));
  if (programa === 'format') return peligroCmd(segmentos, i);
  if (DESCARGAN.has(programa) && (SHELLS_POSIX.has(siguiente) || siguiente === 'powershell' || siguiente === 'pwsh')) return EJECUTA_DESCARGA;

  if (EJECUTAN_TEXTO.has(programa)) {
    const enLaFrase = frase.some((s) => DESCARGAN.has(programaDe(s)) || s.palabras.some(({ valor }) => TEXTO_CON_DESCARGA.test(valor)));
    // `$s = irm …; iex $s`: la descarga quedó antes en esa variable.
    const descargadas = new Set(segmentos.slice(0, i).filter((s) => s.asigna &&
      (DESCARGAN.has(programaDe(s)) || s.palabras.some(({ valor }) => TEXTO_CON_DESCARGA.test(valor)))).map(({ asigna }) => asigna.toLowerCase()));
    const enVariable = palabras.slice(1).some(({ valor }) => [...valor.matchAll(/\$\{?([\w:]+)/gu)].some(([, v]) => descargadas.has(v.toLowerCase())));
    return enLaFrase || enVariable ? EJECUTA_DESCARGA : null;
  }

  const borraDisco = BORRAN_DISCOS.has(programa);
  if (!borraDisco && !BORRAN_EN_POWERSHELL.has(programa)) return null;
  const parametros = leerParametros(palabras);
  if (activo(parametros, /^-(?:wh\w*|wi)$/iu)) return '';
  if (borraDisco) return BORRA_UN_DISCO;
  if (!activo(parametros, /^-r(?:e(?:c(?:u(?:r(?:se?)?)?)?)?)?$/iu)) return null;

  let rutas = rutasDe(parametros);
  let filtrado = conFiltro(parametros);
  const lista = vecino(segmentos, i, -1);
  if (rutas.length === 0 && LISTAN.has(programaDe(lista))) {
    // El segundo argumento suelto de Get-ChildItem es su filtro.
    const listados = leerParametros(lista.palabras).map((p) => (p.posicion === 1 ? { ...p, parametro: '-Filter' } : p));
    rutas = rutasDe(listados);
    if (rutas.length === 0) rutas = ['.'];
    filtrado ||= conFiltro(listados);
  }
  // `-Include *.log` en la carpeta actual o la personal borra solo esos archivos; en un disco entero sigue siendo demasiado.
  const cercana = /^(?:(?:\.{1,2}|~|\$(?:env:)?(?:HOME|USERPROFILE|PWD))(?:[/\\]\*?)?|\*(?:\.\*)?)$/iu;
  return rutas.some((ruta) => esRutaAmplia(ruta) && !(filtrado && cercana.test(ruta))) ? BORRA_RUTA_AMPLIA : null;
}

function peligroCmd(segmentos, i) {
  const programa = programaDe(segmentos[i]);
  const args = segmentos[i].palabras.slice(1).map(({ valor }) => valor);
  if (programa === 'format' && args.some((a) => /^[a-z]:(?:\/|$)/iu.test(a))) return BORRA_UN_DISCO;
  if (!['rd', 'rmdir', 'del', 'erase'].includes(programa)) return null;
  // Las opciones pueden ir pegadas: `/s/q`.
  const esOpcion = (a) => /^(?:\/[a-z](?:[:-]\w*)?)+$/iu.test(a);
  return args.some((a) => esOpcion(a) && /\/s(?:\/|$)/iu.test(a)) && args.some((a) => !esOpcion(a) && esRutaAmplia(a)) ? BORRA_RUTA_AMPLIA : null;
}

const IMPRIMEN = new Set(['echo', 'printf', 'write-output', 'write']);

/** Lo que escribe una orden que solo imprime, o un texto suelto de PowerShell. Lo que saque cualquier otra no se sabe. */
function textoQueImprime({ palabras, nivel }) {
  if (IMPRIMEN.has(nombre(palabras[0]?.valor ?? ''))) return [palabras.slice(1).map(({ valor }) => valor).join(' ')];
  return nivel !== undefined && /^(?:['"$]|@['"])/u.test(palabras[0]?.literal ?? '') ? palabras.map(({ valor }) => valor) : [];
}

/** El texto que una orden recibe: su heredoc o lo que imprimen las anteriores de la misma tubería. */
function entradaDe(segmentos, i) {
  const textos = segmentos[i].redirecciones.map(({ tipo, destino, cuerpo }) => cuerpo ?? (tipo === '<<<' ? destino.valor : ''));
  const nivel = segmentos[i].nivel ?? 0;
  for (let j = i - 1; j >= 0; j -= 1) {
    if ((segmentos[j].nivel ?? 0) > nivel) continue;
    if ((segmentos[j].nivel ?? 0) < nivel || !TUBERIA.has(segmentos[j].salida)) break;
    textos.push(...textoQueImprime(segmentos[j]), ...segmentos[j].redirecciones.map(({ cuerpo }) => cuerpo ?? ''));
  }
  return textos.join('\n');
}

// Cada shell se lee a su manera y se le explica el permiso como ella lo escribe.
const SHELLS = {
  bash: { leer: leerBash, propio: () => null, permiso: (variable, donde = 'del comando') => `pon ${variable}=1 delante ${donde}` },
  powershell: { leer: leerPowerShell, propio: peligroPowerShell, permiso: (variable) => `pon $env:${variable}='1'; justo delante del comando` },
  cmd: { leer: leerCmd, propio: peligroCmd, permiso: (variable) => `pon ${variable}=1 delante del comando` },
};

const VALOR_EN_BASH = new Set(['-o', '-O', '+o', '+O', '--rcfile', '--init-file']);
const VALOR_EN_POWERSHELL = /^-(?:ex\w*|ep|w|wi\w*|v|ve\w*|in\w*|if|o|of|ou\w*|config\w*|ps\w*|wd|wo\w*|cu\w*|se\w*)$/iu;

/** `bash -c "…"`, `powershell -Command …` y `cmd /c …`: la shell y la orden que ejecuta por dentro. */
function ordenInterior([ruta = '', ...args]) {
  const programa = nombre(ruta);
  if (SHELLS_POSIX.has(programa)) {
    let conOrden = false;
    for (let i = 0; i < args.length; i += 1) {
      if (!/^[-+]./u.test(args[i])) return conOrden ? ['bash', args[i]] : null;
      if (/^-[a-z]*c[a-z]*$/iu.test(args[i])) conOrden = true;
      if (VALOR_EN_BASH.has(args[i])) i += 1;
    }
    return null;
  }
  if (programa === 'powershell' || programa === 'pwsh') {
    for (let i = 0; i < args.length; i += 1) {
      if (/^-c(?:o(?!nf)\w*)?$/iu.test(args[i])) return ['powershell', args.slice(i + 1).join(' ')];
      // Sin -Command, `powershell` ejecuta el texto; `pwsh` lo toma como el nombre de un archivo.
      if (!args[i].startsWith('-')) return programa === 'powershell' ? ['powershell', args.slice(i).join(' ')] : null;
      if (/^-f(?:i\w*)?$/iu.test(args[i])) return null;
      if (VALOR_EN_POWERSHELL.test(args[i])) i += 1;
    }
    return null;
  }
  if (programa === 'su' || programa === 'runuser') {
    const i = args.findIndex((a) => a === '-c' || a === '--command');
    return i !== -1 && args[i + 1] ? ['bash', args[i + 1]] : null;
  }
  if (programa === 'cmd') {
    const i = args.findIndex((a) => /^\/{1,2}[ck]$/iu.test(a));
    if (i === -1) return null;
    const orden = args.slice(i + 1);
    // Windows vuelve a poner las comillas a los argumentos con espacios.
    return ['cmd', orden.length === 1 ? orden[0] : orden.map((a) => (/\s/u.test(a) ? `"${a}"` : a)).join(' ')];
  }
  return null;
}

/** Lo que perdería la orden, también si va dentro de un contenedor o de la shell que este abre. */
function perdidaDe(segmentos, i) {
  // PowerShell entrega `deploy,pvc` a un programa como un solo argumento.
  const valores = [];
  for (const { valor, lista } of segmentos[i].palabras) {
    if (lista && valores.length > 0) valores.push(`${valores.pop()},${valor}`);
    else valores.push(valor);
  }
  const entrada = () => entradaDe(segmentos, i);
  const perdida = perdidaDeDatos(valores, entrada, nombre);
  if (perdida) return perdida;
  const enContenedor = ordenEnContenedor(valores, nombre);
  if (!enContenedor) return null;
  const sola = prepararSegmento(enContenedor.map((valor) => ({ valor, literal: valor, dinamica: false })), [], '');
  const interior = ordenInterior(sola.palabras.map(({ valor }) => valor));
  const dentro = interior ? SHELLS[interior[0]].leer(interior[1]) : [sola];
  for (let j = 0; j < dentro.length; j += 1) {
    const perdidaInterior = perdidaDeDatos(dentro[j].palabras.map(({ valor }) => valor), () => entradaDe(dentro, j) || entrada(), nombre) ??
      // `rm -rf /*` dentro alcanza también las carpetas y los volúmenes montados.
      (programaDe(dentro[j]) === 'rm' ? peligroPosix(dentro[j]) : null);
    if (perdidaInterior) return perdidaInterior;
  }
  return null;
}

const ESCRIBEN_EN_POWERSHELL = new Set(['set-content', 'sc', 'add-content', 'ac', 'out-file', 'tee-object', 'tee', 'new-item', 'ni']);

/** Dónde escribe un cmdlet: el parámetro de la ruta o, si no lo lleva, el primer argumento suelto. Lo demás es contenido. */
function destinosPowerShell(palabras) {
  const parametros = leerParametros(palabras);
  const conNombre = parametros.filter(({ parametro }) => DESTINO.test(parametro ?? ''));
  const nombres = ['new-item', 'ni'].includes(nombre(palabras[0].valor)) ? parametros.filter(({ parametro }) => /^-na\w*$/iu.test(parametro ?? '')) : [];
  const sueltos = conNombre.length > 0 ? [] : parametros.filter(({ posicion }) => posicion === 0);
  return [...conNombre, ...nombres, ...sueltos].map(({ valor }) => valor);
}

function secretoPowerShell(segmentos, i, shell) {
  const { palabras, variables } = segmentos[i];
  if (variables.get(SECRETO) === '1') return null;
  // `2>$null` y `> $null` no guardan nada.
  const redirecciones = segmentos[i].redirecciones.filter(({ destino, descriptor }) => descriptor === 1 && !/^(?:\$null|nul)$/iu.test(destino.valor));
  const escribe = shell === 'powershell' && ESCRIBEN_EN_POWERSHELL.has(programaDe(segmentos[i]));
  if (!escribe && redirecciones.length === 0) return null;
  const destinos = escribe ? destinosPowerShell(palabras) : [];
  if ([...destinos, ...redirecciones.map(({ destino }) => destino.valor)].some(esRutaSensible)) {
    return 'La operación escribiría en un archivo reservado para credenciales';
  }
  const textos = [...(escribe ? palabras.map(({ valor }) => valor) : textoQueImprime({ nivel: 0, ...segmentos[i] })), entradaDe(segmentos, i)];
  return textos.some(contieneSecreto) ? 'La escritura incluye contenido con apariencia de secreto' : null;
}

const PATRON_SECRETO = /\b(?:sk-[\w-]{10,}|AKIA[A-Z0-9]{12,}|ghp_\w{20,}|xox[bp]-[\w-]{10,})\b|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/u;

function esRutaSensible(ruta) {
  if (typeof ruta !== 'string') return false;
  const archivo = ruta.split(/[/\\]/u).at(-1);
  return archivo.toLowerCase() !== '.env.example' && (/^(?:\.env(?:\..*)?|.*\.(?:pem|key)|id_rsa.*)$/iu.test(archivo) || /^credentials/u.test(archivo));
}

function contieneSecreto(texto) {
  return typeof texto === 'string' && PATRON_SECRETO.test(texto);
}

function escribeTextoSensible({ palabras, redirecciones }) {
  const programa = nombre(palabras[0]?.valor ?? '');
  const imprime = programa === 'printf' || programa === 'echo';
  return (imprime && palabras.slice(1).some(({ valor }) => contieneSecreto(valor))) ||
    redirecciones.some(({ tipo, destino, cuerpo }) => contieneSecreto(cuerpo) ||
      (tipo === '<<<' && contieneSecreto(destino.valor)));
}

function secretoBash(segmentos, i) {
  const segmento = segmentos[i];
  if (segmento.variables.get(SECRETO) === '1') return null;
  const escrituras = segmento.redirecciones.filter(({ tipo }) => ESCRITURA.has(tipo));
  if (escrituras.length === 0) return null;
  if (escrituras.some(({ destino }) => esRutaSensible(destino.valor))) {
    return 'La redirección escribiría en un archivo reservado para credenciales';
  }

  for (let origen = i; origen >= 0; origen -= 1) {
    if (origen !== i && !TUBERIA.has(segmentos[origen].salida)) break;
    if (escribeTextoSensible(segmentos[origen])) {
      return 'La escritura incluye contenido con apariencia de secreto';
    }
  }
  return null;
}

function secretoEdicion(ruta, textos) {
  if (esRutaSensible(ruta)) return 'La operación escribiría en un archivo reservado para credenciales';
  if (textos.some(contieneSecreto)) return 'La operación incluye contenido con apariencia de secreto';
  return null;
}

const ENCABEZADO = /^(?:feat|fix|docs|style|refactor|test|chore|perf|ci|revert)(?:\([^\s():]+\))?: \S.*$/u;
const COAUTORIA = /\bco-authored-by\b/iu;
// Solo las firmas de autoría ("Generado con X", "Generated by X", 🤖). Nombrar una herramienta en el
// mensaje es legítimo: este proyecto trabaja con Claude, Codex y Gemini.
const FIRMA_HERRAMIENTA = /\b(?:generad[oa]s?|generated|cread[oa]s?|created|escrit[oa]s?|written|hech[oa]s?|made)\s+(?:con|por|with|by)\s+\W*(?:chatgpt|claude|codex|copilot|gemini|antigravity|windsurf|openai)\b|🤖/iu;

function mensajeDeCommit({ palabras, redirecciones }) {
  if (nombre(palabras[0]?.valor ?? '') !== 'git') return null;
  const inicio = inicioSubcomandoGit(palabras);
  if (palabras[inicio]?.valor !== 'commit') return null;

  const { opciones } = leerOpciones(palabras.slice(inicio + 1), 'mFCct', [
    '--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date',
    '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file',
  ], { '--message': '-m', '--file': '-F' });
  const mensajes = opciones.get('-m') ?? [];
  if (mensajes.length) {
    if (mensajes.some((mensaje) => !mensaje || mensaje.dinamica)) return null;
    // Git separa cada -m con una línea en blanco. La primera determina el encabezado.
    return mensajes.map(({ valor }) => valor).join('\n\n');
  }

  const archivo = opciones.get('-F')?.at(-1)?.valor;
  if (archivo !== '-' && archivo !== '/dev/stdin') return null;
  return cuerpoHeredoc(ultimaEntrada(redirecciones));
}

function formatoCommit(segmento) {
  if (segmento.variables.get(COMMIT) === '1') return null;
  const mensaje = mensajeDeCommit(segmento);
  if (mensaje === null) return null;

  // Todos los motivos a la vez, para corregirlos en un solo intento. El estilo (mayúsculas, punto final, largo) no bloquea.
  const [encabezado] = mensaje.split(/\r?\n/u, 1);
  const motivos = [];
  if (!ENCABEZADO.test(encabezado.trimEnd())) motivos.push('El encabezado debe seguir el formato tipo(alcance opcional): descripción');
  if (COAUTORIA.test(mensaje)) motivos.push('El mensaje incluye un tráiler Co-Authored-By');
  if (FIRMA_HERRAMIENTA.test(mensaje)) motivos.push('El mensaje lleva la firma de una herramienta externa');
  return motivos.length > 0 ? motivos.join('. ') : null;
}

// `heredadas` son las variables de la orden que abre otra shell: `NEXAKIT_PELIGRO=1 bash -c "…"` también vale dentro.
function motivo(comando, shell, heredadas = new Map(), profundidad = 0) {
  if (typeof comando !== 'string') return null;
  const { leer, propio, permiso } = SHELLS[shell];
  const segmentos = leer(comando).map((s) => ({ ...s, variables: new Map([...heredadas, ...s.variables]) }));
  for (let i = 0; i < segmentos.length; i += 1) {
    const segmento = segmentos[i];
    if (segmento.variables.get(PELIGRO) !== '1') {
      const motivoPeligro = propio(segmentos, i) ?? peligroPosix(segmento, vecino(segmentos, i, 1));
      if (motivoPeligro) {
        return `nexakit: comando peligroso. ${motivoPeligro}. Si quieres continuar, ${permiso(PELIGRO)}.`;
      }
      const perdida = perdidaDe(segmentos, i);
      if (perdida) {
        // En una tubería el permiso va delante de quien borra, no al principio.
        const donde = vecino(segmentos, i, -1) ? `de ${programaDe(segmento)}` : undefined;
        return `nexakit: comando peligroso. ${perdida}. Haz antes una copia y confírmalo con la persona; después, para continuar, ${permiso(PELIGRO, donde)}.`;
      }
    }

    // El permiso se pone fuera, delante de la orden que abre la otra shell: se explica como lo escribe esta.
    const interior = profundidad < 3 ? ordenInterior(segmento.palabras.map(({ valor }) => valor)) : null;
    const motivoInterior = interior && motivo(interior[1], interior[0], segmento.variables, profundidad + 1);
    if (motivoInterior) return motivoInterior.replace(/pon (?:\$env:)?(NEXAKIT_\w+)=.*(?=\.$)/u, (_, variable) => permiso(variable));

    const motivoSecreto = shell === 'bash' ? secretoBash(segmentos, i) : secretoPowerShell(segmentos, i, shell);
    if (motivoSecreto) {
      return `nexakit: protección de secretos. ${motivoSecreto}. Si quieres continuar, ${permiso(SECRETO)} que escribe el archivo.`;
    }

    const motivoCommit = formatoCommit(segmento);
    if (motivoCommit) {
      return `nexakit: formato del commit. ${motivoCommit}. Si quieres continuar, ${permiso(COMMIT)}.`;
    }
  }
  return null;
}

export const motivoBash = (comando) => motivo(comando, 'bash');
export const motivoPowerShell = (comando) => motivo(comando, 'powershell');

export function motivoEscritura(ruta, textos) {
  const secreto = secretoEdicion(ruta, textos);
  return secreto ? `nexakit: protección de secretos. ${secreto}. Antes de continuar, confirma con la persona.` : null;
}
