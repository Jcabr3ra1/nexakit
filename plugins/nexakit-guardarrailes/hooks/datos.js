// Órdenes que borran datos o infraestructura. Casi nunca hay vuelta atrás, así que el aviso pide una copia y el visto
// bueno de la persona. Solo se mira lo que está escrito en la orden: el contenido de un `.sql` o de un script no se lee.

const CLIENTES_SQL = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'duckdb', 'cockroach', 'invoke-sqlcmd']);
const CLIENTES_MONGO = new Set(['mongosh', 'mongo']);

// Programas que ejecutan a otro: sus subórdenes y las opciones que consumen la palabra siguiente.
const LANZADORES = new Map([
  ['npx', { valor: ['-p', '--package', '-w', '--workspace'] }],
  ['bunx', { valor: ['-p', '--package'] }],
  ['pnpx', { valor: ['-p', '--package'] }],
  ['npm', { subordenes: ['exec', 'x'], valor: ['--prefix', '-C', '-w', '--workspace', '--package'] }],
  ['pnpm', { subordenes: ['exec', 'dlx'], valor: ['--dir', '-C', '--filter', '-F', '--package'], directo: true }],
  ['yarn', { subordenes: ['exec', 'dlx'], valor: ['--cwd', '-p', '--package'], directo: true }],
  ['bun', { subordenes: ['x'], valor: ['--cwd', '--filter', '-F'], directo: true }],
  ['bundle', { subordenes: ['exec'], valor: ['--gemfile'] }],
  ['poetry', { subordenes: ['run'], valor: ['-C', '--directory', '-P', '--project'] }],
  ['uv', { subordenes: ['run'], valor: ['-p', '--python', '--with', '--project', '--directory', '--package', '--extra', '--group', '--env-file'] }],
  ['uvx', { valor: ['-p', '--python', '--with', '--from'] }],
  ['pipenv', { subordenes: ['run'] }],
  ['winpty', {}],
]);

const TAREAS_QUE_BORRAN = /^(?:db:(?:drop|reset|wipe)(?::all)?|db:migrate:(?:reset|undo:all)|migrate:(?:fresh|refresh|reset)|schema:drop)$/u;
const GESTORES_DE_TAREAS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'deno']);
const UNA_TAREA = new Set(['artisan', 'sequelize', 'sequelize-cli', 'typeorm']);

const VALOR_EN_CONTENEDORES = [
  '-e', '--env', '--env-file', '-u', '--user', '-w', '--workdir', '--name', '-v', '--volume', '-p', '--publish', '--network', '--net',
  '--entrypoint', '-h', '--hostname', '-m', '--memory', '--cpus', '--mount', '--platform', '-l', '--label', '--link', '--add-host',
  '--restart', '--gpus', '--shm-size', '--ulimit', '--tmpfs', '--ip', '--device', '--cap-add', '--log-driver', '--pull', '--index', '--detach-keys',
];
const VALOR_EN_COMPOSE = ['-f', '--file', '-p', '--project-name', '--profile', '--env-file', '--project-directory'];
const VALOR_EN_KUBECTL = [
  '-n', '--namespace', '--context', '--cluster', '--user', '--kubeconfig', '-s', '--server', '-o', '--output', '-l', '--selector',
  '--field-selector', '--grace-period', '--timeout', '-f', '--filename',
];
const VALOR_EN_REDIS = ['-h', '-p', '-a', '-n', '-u', '-s', '-i', '-r', '-t', '-d', '-D', '--user', '--pass'];

const DATOS = 'Se perderían datos o tablas de una base de datos';
const INFRAESTRUCTURA = 'Se borraría infraestructura o almacenamiento con sus datos';

/** Las palabras sin las opciones ni los valores que estas consumen. */
function sinOpciones(palabras, conValor = []) {
  return palabras.filter((p, i) => !p.startsWith('-') && !conValor.includes(palabras[i - 1]));
}

/** El `DELETE` que empieza en `desde` lleva su propio `WHERE`, no el de una subconsulta ni el de lo que lo rodea. */
function tieneSuWhere(sentencia, desde) {
  let nivel = 0;
  for (const [signo] of sentencia.slice(desde).matchAll(/[()]|\bwhere\b/giu)) {
    if (signo === '(') nivel += 1;
    else if (signo === ')') nivel -= 1;
    else if (nivel === 0) return true;
    if (nivel < 0) return false;
  }
  return false;
}

// Lo que va entre comillas o en un comentario es solo texto. Se recorre de una vez para que un `'-- '` no abra un
// comentario ni una comilla dentro de un comentario abra un texto. MySQL, además, escapa con la barra invertida.
const TEXTO_SQL = /'(?:[^']|'')*(?:'|$)|"[^"]*(?:"|$)|--[^\n]*|\/\*.*?(?:\*\/|$)/gsu;
const TEXTO_MYSQL = /'(?:[^'\\]|\\.|'')*(?:'|$)|"(?:[^"\\]|\\.)*(?:"|$)|--(?=\s)[^\n]*|\/\*.*?(?:\*\/|$)/gsu;

export function borradoEnSql(texto, esMysql = false) {
  const limpio = texto.replace(esMysql ? TEXTO_MYSQL : TEXTO_SQL, (trozo) => (trozo[0] === "'" ? "''" : trozo[0] === '"' ? '"x"' : ' '));
  return /\bdrop\s+(?:table|database|schema|column|tablespace)\b/iu.test(limpio) ||
    /(?:^|[;\n])[^\S\n]*truncate\s+[\w"`[]/iu.test(limpio) ||
    limpio.split(';').some((sentencia) => [...`${sentencia} `.matchAll(/\bdelete\s+from\s/giu)].some(({ index }) => !tieneSuWhere(sentencia, index)));
}

/** El SQL de un argumento: `DROP …`, `-cDROP …`, `--command=DROP …` o `-Query:DROP …`. */
function sqlDe(argumento) {
  if (!argumento.startsWith('-')) return argumento;
  const conSigno = /^--?[\w-]+[=:](.*)$/su.exec(argumento);
  return conSigno ? conSigno[1] : argumento.startsWith('--') ? '' : argumento.slice(2);
}

function saltarOpciones(palabras, desde, conValor = []) {
  let i = desde;
  while (palabras[i]?.startsWith('-')) i += conValor.includes(palabras[i]) ? 2 : 1;
  return i;
}

function quitarLanzador(palabras, nombre) {
  let resto = palabras;
  while (resto.length > 1) {
    const lanzador = LANZADORES.get(nombre(resto[0]));
    if (!lanzador) break;
    const { subordenes, valor, directo } = lanzador;
    let i = saltarOpciones(resto, 1, valor);
    if (nombre(resto[0]) === 'yarn' && resto[i] === 'workspace') i = saltarOpciones(resto, i + 2, valor);
    if (subordenes?.includes(resto[i])) i = saltarOpciones(resto, i + 1, valor);
    else if (subordenes && !directo) break;
    if (i >= resto.length) break;
    // `pnpm prisma …` funciona sin `exec`, pero `pnpm run x` y `pnpm db:reset` son del propio pnpm.
    if (resto[i] === 'run' || TAREAS_QUE_BORRAN.test(resto[i])) break;
    // `prisma@latest` es prisma; la arroba inicial de `@ambito/paquete` no separa una versión.
    resto = [resto[i].replace(/(?<=[^/])@[^/@]*$/u, ''), ...resto.slice(i + 1)];
  }
  return resto;
}

/** La orden que ejecuta `docker exec`, `docker run`, `docker compose exec` o `kubectl exec`, o `null`. */
export function ordenEnContenedor(valores, nombre) {
  const programa = nombre(valores[0] ?? '');
  if (!['docker', 'podman', 'docker-compose', 'kubectl'].includes(programa)) return null;
  const ejecuta = valores.findIndex((p, i) => i > 0 && (p === 'exec' || p === 'run'));
  if (ejecuta === -1) return null;
  const separador = valores.indexOf('--', ejecuta);
  if (programa === 'kubectl') return separador === -1 ? null : valores.slice(separador + 1);
  // Si una opción desconocida descuadra la cuenta, el cliente se reconoce por su nombre.
  const cliente = valores.findIndex((p, i) => i > ejecuta && (CLIENTES_SQL.has(nombre(p)) || CLIENTES_MONGO.has(nombre(p))));
  const orden = saltarOpciones(valores, ejecuta + 1, VALOR_EN_CONTENEDORES) + 1;
  const reconocida = /^(?:bash|sh|zsh|dash)$/u.test(nombre(valores[orden] ?? '')) || LANZADORES.has(nombre(valores[orden] ?? ''));
  return valores.slice(cliente > orden && !reconocida ? cliente : orden);
}

/** Las tareas que ejecuta `npm run x`, `rails x y` o `php artisan x`; los argumentos de la tarea no cuentan. */
function borraConUnaTarea(programa, args, entrada, nombre) {
  const ordenes = sinOpciones(args);
  if (GESTORES_DE_TAREAS.has(programa)) {
    const valor = LANZADORES.get(programa)?.valor;
    let i = saltarOpciones(args, 0, valor);
    if (args[i] === 'workspace') i += 2;
    if (['run', 'run-script', 'task'].includes(args[i])) i = saltarOpciones(args, i + 1, valor);
    if (i >= args.length) return null;
    if (TAREAS_QUE_BORRAN.test(args[i])) return DATOS;
    // `npm run typeorm -- schema:drop`: la tarea es otro programa conocido.
    return i > 0 && !GESTORES_DE_TAREAS.has(nombre(args[i])) ? perdidaDeDatos(args.slice(i).filter((a) => a !== '--'), entrada, nombre) : null;
  }
  if (programa === 'rails' || programa === 'rake') return ordenes.some((o) => TAREAS_QUE_BORRAN.test(o)) ? DATOS : null;
  const tarea = programa === 'php' ? ordenes[ordenes.findIndex((o) => nombre(o) === 'artisan') + 1] : UNA_TAREA.has(programa) ? ordenes[0] : '';
  return TAREAS_QUE_BORRAN.test(tarea ?? '') ? DATOS : null;
}

/**
 * Motivo por el que la orden perdería datos, o `null`.
 * `entrada` devuelve el texto que recibe por un heredoc o por una tubería; `nombre` reduce una ruta al nombre del programa.
 */
export function perdidaDeDatos(valores, entrada, nombre) {
  const palabras = quitarLanzador(valores, nombre);
  const programa = nombre(palabras[0] ?? '');
  const args = palabras.slice(1);

  // En estos clientes todo lo que no se reconoce es SQL: un `--help` suelto no los convierte en una consulta de ayuda.
  if (CLIENTES_SQL.has(programa)) {
    const esMysql = programa === 'mysql' || programa === 'mariadb';
    return [...args.map(sqlDe), entrada()].some((texto) => borradoEnSql(texto, esMysql)) ? DATOS : null;
  }
  if (CLIENTES_MONGO.has(programa)) {
    return /\.dropDatabase\(|\.drop\(|\.deleteMany\(\s*(?:\{\s*\})?\s*\)/u.test([...args, entrada()].join('\n')) ? DATOS : null;
  }

  const simulacion = args.findLast((a) => /^--dry-?run(?:=|$)/u.test(a));
  if (args.includes('--help') || args.includes('-help') || (simulacion && !/=(?:none|false|0)$/iu.test(simulacion))) return null;

  const ordenes = sinOpciones(args, programa === 'kubectl' ? VALOR_EN_KUBECTL : programa === 'redis-cli' ? VALOR_EN_REDIS : []);
  const opcion = (...nombres) => args.some((a) => nombres.includes(a.split('=')[0]));
  /** Las palabras aparecen seguidas entre los argumentos, sin contar las opciones. */
  const sigue = (...patrones) => ordenes.some((_, i) => patrones.every((p, j) =>
    p instanceof RegExp ? p.test(ordenes[i + j] ?? '') : ordenes[i + j] === p));

  switch (programa) {
    case 'npm': case 'pnpm': case 'yarn': case 'bun': case 'deno': case 'rails': case 'rake': case 'php':
    case 'artisan': case 'sequelize': case 'sequelize-cli': case 'typeorm':
      return borraConUnaTarea(programa, args, entrada, nombre);
    case 'dropdb':
      return DATOS;
    case 'mysqladmin':
      return sigue('drop') ? DATOS : null;
    case 'redis-cli':
      return /^flush(?:all|db)$/iu.test(ordenes[0] ?? '') || /(?:^|\n)[^\S\n]*flush(?:all|db)\b/iu.test(entrada()) ? DATOS : null;
    case 'prisma':
      return sigue('migrate', 'reset') || (sigue('db', 'push') && opcion('--accept-data-loss', '--force-reset')) ? DATOS : null;
    case 'drizzle-kit':
      return ordenes[0]?.startsWith('push') && opcion('--force') ? DATOS : null;
    case 'supabase':
      return sigue('db', 'reset') || sigue('projects', 'delete') ? DATOS : null;
    case 'alembic':
      return sigue('downgrade', 'base') ? DATOS : null;
    case 'flyway':
      return sigue('clean') ? DATOS : null;
    case 'dotnet':
      return sigue('ef', 'database', 'drop') ? DATOS : null;
    case 'heroku':
      return sigue(/^pg:reset$/u) || sigue(/^apps:destroy$/u) ? DATOS : null;
    case 'python': case 'python3': case 'py': case 'django-admin': case 'manage.py': {
      const orden = programa.startsWith('py') ? ordenes[ordenes.findIndex((o) => nombre(o) === 'manage.py') + 1] : ordenes[0];
      const esDjango = !programa.startsWith('py') || ordenes.some((o) => nombre(o) === 'manage.py');
      return esDjango && /^(?:flush|reset_db)$/u.test(orden ?? '') ? DATOS : null;
    }

    case 'terraform': case 'tofu': case 'terragrunt':
      return ordenes[0] === 'destroy' || (ordenes[0] === 'apply' && opcion('-destroy', '--destroy')) ||
        (ordenes[0] === 'run-all' && ordenes[1] === 'destroy') ? INFRAESTRUCTURA : null;
    case 'pulumi': case 'cdk':
      return ordenes[0] === 'destroy' ? INFRAESTRUCTURA : null;
    case 'docker': case 'podman': case 'docker-compose': {
      const compose = programa === 'docker-compose' ? args : args.includes('compose') ? args.slice(args.indexOf('compose') + 1) : [];
      const baja = compose[saltarOpciones(compose, 0, VALOR_EN_COMPOSE)] === 'down';
      return sigue('volume', /^(?:rm|remove|prune)$/u) || (sigue('system', 'prune') && opcion('--volumes')) || (baja && opcion('-v', '--volumes'))
        ? INFRAESTRUCTURA : null;
    }
    case 'kubectl':
      // Los pods y los trabajos se vuelven a crear; un espacio de nombres o un volumen, no.
      return sigue('delete', /^(?:.*,)?(?:ns|namespaces?|pvc?|persistentvolume(?:claim)?s?)(?:[/,]|$)/u) ||
        (sigue('delete', /^(?!(?:pods?|po|jobs?)$)/u) && opcion('--all')) ? INFRAESTRUCTURA : null;
    case 'aws':
      return (sigue('s3', 'rb') && opcion('--force')) || (sigue('s3', 'rm') && opcion('--recursive')) || sigue('s3api', 'delete-bucket') ||
        sigue('rds', /^delete-db-(?:instance|cluster)$/u) || sigue('dynamodb', 'delete-table') || sigue('cloudformation', 'delete-stack')
        ? INFRAESTRUCTURA : null;
    case 'gcloud':
      return sigue('sql', /^(?:instances|databases)$/u, 'delete') || sigue('projects', 'delete') || sigue('storage', 'buckets', 'delete') ||
        (sigue('storage', 'rm') && opcion('-r', '-R', '--recursive')) ? INFRAESTRUCTURA : null;
    case 'gsutil':
      return sigue('rb') || (sigue('rm') && opcion('-r', '-R')) ? INFRAESTRUCTURA : null;
    case 'az':
      return sigue('group', 'delete') || sigue('sql', /^(?:db|server)$/u, 'delete') || sigue('storage', /^(?:account|container)$/u, 'delete') ||
        sigue(/^(?:postgres|mysql)$/u, /^(?:flexible-)?server$/u, 'delete') || sigue('cosmosdb', 'delete') ? INFRAESTRUCTURA : null;
    case 'railway':
      return ordenes[0] === 'delete' || sigue('volume', 'delete') ? INFRAESTRUCTURA : null;
    case 'fly': case 'flyctl':
      return sigue(/^(?:apps|volumes?|postgres|pg|mpg)$/u, /^(?:destroy|delete)$/u) ? INFRAESTRUCTURA : null;
    case 'gh':
      return sigue('repo', 'delete') ? 'Se borraría un repositorio de GitHub' : null;
    default:
      return null;
  }
}
