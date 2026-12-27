// Órdenes que borran datos o infraestructura. Casi nunca hay vuelta atrás, así que el aviso pide una copia y el visto
// bueno de la persona. Solo se mira lo que está escrito en la orden: el contenido de un `.sql` o de un script no se lee.

const CLIENTES_SQL = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'duckdb', 'cockroach', 'invoke-sqlcmd']);
const CLIENTES_MONGO = new Set(['mongosh', 'mongo']);
const CONTENEDORES = new Set(['docker', 'podman', 'kubectl', 'docker-compose']);

// Programas que ejecutan a otro: se saltan ellos, su suborden y sus opciones.
const LANZADORES = new Map([
  ['npx', []], ['bunx', []], ['pnpx', []], ['pnpm', ['exec', 'dlx']], ['yarn', ['exec', 'dlx']], ['npm', ['exec', 'x']],
  ['bun', ['x']], ['bundle', ['exec']], ['poetry', ['run']], ['uv', ['run']], ['uvx', []], ['pipenv', ['run']], ['winpty', []],
]);

const TAREAS_QUE_BORRAN = /^(?:db:(?:drop|reset|wipe)(?::all)?|db:migrate:(?:reset|undo:all)|migrate:(?:fresh|refresh|reset)|schema:drop)$/u;
const EJECUTAN_TAREAS = new Set(['rails', 'rake', 'php', 'artisan', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'sequelize', 'sequelize-cli', 'typeorm']);

const DATOS = 'Se perderían datos o tablas de una base de datos';
const INFRAESTRUCTURA = 'Se borraría infraestructura o almacenamiento con sus datos';

export function borradoEnSql(texto) {
  // Un borrado entre comillas simples o en un comentario es solo texto.
  const limpio = texto.replace(/--\s[^\n]*/gu, ' ').replace(/\/\*.*?\*\//gsu, ' ').replace(/'(?:[^']|'')*'/gu, "''");
  return /\bdrop\s+(?:table|database|schema|column|tablespace)\b/iu.test(limpio) ||
    /(?:^|[;\n])\s*truncate\s+[\w"`[]/iu.test(limpio) ||
    limpio.split(';').some((sentencia) => /\bdelete\s+from\s/iu.test(`${sentencia} `) && !/\bwhere\b/iu.test(sentencia));
}

function quitarLanzador(palabras, nombre) {
  let resto = palabras;
  while (resto.length > 1) {
    const subordenes = LANZADORES.get(nombre(resto[0]));
    if (!subordenes) break;
    let i = 1;
    while (resto[i]?.startsWith('-')) i += 1;
    if (subordenes.length > 0 && subordenes.includes(resto[i])) {
      i += 1;
      while (resto[i]?.startsWith('-')) i += 1;
    } else if (subordenes.length > 0 && !['pnpm', 'yarn', 'bun'].includes(nombre(resto[0]))) {
      break;
    }
    if (i >= resto.length) break;
    // `pnpm prisma …` funciona sin `exec`, pero `pnpm run x` y `pnpm db:reset` son del propio pnpm.
    if (resto[i] === 'run' || TAREAS_QUE_BORRAN.test(resto[i])) break;
    resto = resto.slice(i);
  }
  return resto;
}

/**
 * Motivo por el que la orden perdería datos, o `null`.
 * `entrada` es el texto que recibe por un heredoc o por una tubería; `nombre` reduce una ruta al nombre del programa.
 */
export function perdidaDeDatos(valores, entrada, nombre) {
  let palabras = quitarLanzador(valores, nombre);
  if (palabras.some((p) => p === '--help' || /^--dry-?run(?:=|$)/u.test(p))) return null;

  if (CONTENEDORES.has(nombre(palabras[0] ?? '')) && palabras.some((p) => p === 'exec' || p === 'run')) {
    const dentro = palabras.findIndex((p, i) => i > 0 && (CLIENTES_SQL.has(nombre(p)) || CLIENTES_MONGO.has(nombre(p)) || nombre(p) === 'redis-cli'));
    if (dentro > 0) palabras = palabras.slice(dentro);
  }

  const programa = nombre(palabras[0] ?? '');
  const args = palabras.slice(1);
  const texto = [...args, entrada].join('\n');
  const ordenes = args.filter((a) => !a.startsWith('-'));
  const opcion = (...nombres) => args.some((a) => nombres.includes(a.split('=')[0]));
  /** Las palabras aparecen seguidas entre los argumentos, sin contar las opciones. */
  const sigue = (...patrones) => ordenes.some((_, i) => patrones.every((p, j) =>
    p instanceof RegExp ? p.test(ordenes[i + j] ?? '') : ordenes[i + j] === p));

  if (CLIENTES_SQL.has(programa)) return borradoEnSql(texto) ? DATOS : null;
  if (CLIENTES_MONGO.has(programa)) {
    return /\.dropDatabase\(|\.drop\(|\.deleteMany\(\s*(?:\{\s*\})?\s*\)/u.test(texto) ? DATOS : null;
  }
  if (EJECUTAN_TAREAS.has(programa) && ordenes.some((o) => TAREAS_QUE_BORRAN.test(o))) return DATOS;

  switch (programa) {
    case 'dropdb':
      return DATOS;
    case 'mysqladmin':
      return sigue('drop') ? DATOS : null;
    case 'redis-cli':
      return ordenes.some((o) => /^flush(?:all|db)$/iu.test(o)) ? DATOS : null;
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
    case 'docker': case 'podman': case 'docker-compose':
      return sigue('volume', /^(?:rm|remove|prune)$/u) || (sigue('system', 'prune') && opcion('--volumes')) ||
        ((programa === 'docker-compose' || ordenes.includes('compose')) && ordenes.includes('down') && opcion('-v', '--volumes'))
        ? INFRAESTRUCTURA : null;
    case 'kubectl':
      return sigue('delete', /^(?:ns|namespaces?|pvc?|persistentvolume(?:claim)?s?)(?:\/|$)/u) || (sigue('delete') && opcion('--all'))
        ? INFRAESTRUCTURA : null;
    case 'aws':
      return (sigue('s3', 'rb') && opcion('--force')) || (sigue('s3', 'rm') && opcion('--recursive')) && !opcion('--dryrun') ||
        sigue('rds', /^delete-db-(?:instance|cluster)$/u) || sigue('dynamodb', 'delete-table') || sigue('cloudformation', 'delete-stack')
        ? INFRAESTRUCTURA : null;
    case 'gcloud':
      return sigue('sql', /^(?:instances|databases)$/u, 'delete') || sigue('projects', 'delete') ? INFRAESTRUCTURA : null;
    case 'az':
      return sigue('group', 'delete') || sigue('sql', 'db', 'delete') ? INFRAESTRUCTURA : null;
    case 'railway':
      return sigue('volume', 'delete') || sigue('delete') ? INFRAESTRUCTURA : null;
    case 'fly': case 'flyctl':
      return sigue(/^(?:apps|volumes?)$/u, /^(?:destroy|delete)$/u) ? INFRAESTRUCTURA : null;
    case 'gh':
      return sigue('repo', 'delete') ? 'Se borraría un repositorio de GitHub' : null;
    default:
      return null;
  }
}
