// Actualización automática de nexakit al abrir sesión, solo si la persona la activó (`nexakit actualizar --activar`).
// La orden decide si toca (una vez al día, sin trabajo en marcha), sigue en un proceso aparte y sale enseguida.

export async function leerJson($, ruta) {
  try {
    if (!(await $.fs.exists(ruta))) return null;
    return JSON.parse(await $.fs.read(ruta));
  } catch {
    return null;
  }
}

export async function actualizarAlAbrir($) {
  const windows = await $.env.get('USERPROFILE');
  const home = windows ?? (await $.env.get('HOME'));
  if (!home) return;
  const base = `${home}/.nexakit`;
  if ((await leerJson($, `${base}/preferencias.json`))?.actualizar !== true) return;
  const ultima = await leerJson($, `${base}/actualizacion.json`);
  if (typeof ultima?.version === 'string' && /^\d+\.\d+\.\d+$/u.test(ultima.version) && (await $.store.get('version')) !== ultima.version) {
    await $.store.set('version', ultima.version);
    $.ui.toast(`nexakit se actualizó a la ${ultima.version}.`, { timeoutMs: 8000 });
  }
  // En Windows la orden es un .cmd, que no se puede ejecutar sin una consola: se llama a node.
  const orden = windows ? ['node', `${base}/actual/bin/nexakit.js`] : [`${base}/nexakit`];
  await $.process.run([...orden, 'actualizar', '--auto'], { cwd: base, timeoutMs: 20000 });
}
