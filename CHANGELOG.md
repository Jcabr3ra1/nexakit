# Cambios

## 0.24.1

- **Los guardarraíles de Codex ya funcionan en Windows.** Codex puede lanzar los ganchos con PowerShell, y la orden que preparaba NexaKit solo valía en `cmd`: el gancho fallaba y la orden seguía. Si lo pusiste con la 0.24.0, vuelve a preparar el paquete, sustituye la entrada y apruébala de nuevo con `/hooks`.

## 0.24.0

- **Los guardarraíles llegan a Codex.** Con el gancho `PreToolUse` de `nexakit codex preparar`, Codex frena lo mismo que Claude y Antigravity: órdenes que borran trabajo, datos o infraestructura, secretos (también en sus parches) y mensajes de commit fuera de formato. Se combina con tu `hooks.json` y se aprueba una vez con `/hooks`. [Cómo activarlos](docs/guias/codex-ahorro.md#guardarraíles).
- **Los ganchos de Codex y Antigravity ya no se quedan en una versión vieja.** Los paquetes preparados con la copia instalada (`~/.nexakit/nexakit`) apuntan a la versión en uso, así que siguen valiendo al actualizar. Si los preparaste antes, vuelve a generarlos.

## 0.23.0

- **Panel nuevo sobre el prompt.** Una tarjeta con una columna para el contexto, el límite de 5 horas y el semanal, cada una con su cifra, su medidor y lo que importa saber: cuándo se reinicia o, si gastas deprisa, a qué hora se acabaría. El borde se pone ámbar o rojo cuando algo aprieta. En ventanas pequeñas sigue la línea de antes.

## 0.22.0

- **Los guardarraíles también miran PowerShell.** Antes solo leían Bash, así que en Windows un `git reset --hard` o un borrado de disco pasaba sin aviso. Antigravity también se lee ya como PowerShell en Windows. Para permitir algo a propósito: `$env:NEXAKIT_PELIGRO='1'; <orden>`.
- **Freno a lo que borra datos.** `DROP TABLE`, `DELETE` sin `WHERE`, `prisma migrate reset`, `terraform destroy`, `docker compose down -v` y parecidos piden antes una copia y tu visto bueno.
- **Más rutas amplias reconocidas.** `rm -rf /*`, `./*`, un disco de Windows o tu carpeta personal escrita con su ruta, y lo que va dentro de `bash -c`, `powershell -Command`, `cmd /c` o un contenedor.

## 0.21.0

- **El hilo ya no se pierde.** Claude Code guarda solo, en tu equipo, lo que pides en cada proyecto, los archivos tocados y cómo quedó. Al compactar, Claude recupera tus palabras literales; al abrir otra sesión ves tres líneas con lo último y Claude ya lo sabe. `nexakit sesion` lo enseña, también a Codex y Antigravity. Tapa las claves que reconoce, no mezcla proyectos y borra lo de más de 30 días.
- **Aviso al terminar.** Si llevas más de tres minutos esperando, NexaKit avisa al acabar o cuando hace falta tu respuesta.
- **Freno al «ya está».** Si se da por hecho un cambio de código sin ninguna comprobación que terminara bien, Claude tiene que comprobarlo o decir que no lo hizo. Cada parte se apaga con `nexakit sesion --desactivar hilo|aviso|freno`.
- **Los cambios pequeños llevan una revisión corta.** Hasta 40 líneas de código sin nada delicado, la fábrica propone la revisión de Claude y una sola externa, la más barata que baste, en vez de cuatro o cinco. Si toca hooks se suma la de seguridad. Dependencias, configuración, CI, permisos, contraseñas, dinero, SQL, borrados, rutas críticas, archivos movidos y pruebas quitadas siguen con el recorrido completo, que también se pide con `--completa` (`completa: true` en `fabrica_proponer`).
- **El freno de comandos repetidos reconoce los demás avisos de revisión pendiente.** Cuando el modo automático de Claude Code no llega a revisar un comando y pide repetirlo igual, NexaKit ya no bloquea esa repetición, aunque el aviso venga con otro texto. Los rechazos se siguen frenando.
- **En Windows, el director ya no se queda sin la copia de una pieza.** Git rechazaba a veces un enlace al copiar el repositorio y la pieza volvía a ti sin motivo.

## 0.20.0

- **El reparto tiene en cuenta lo difícil que es cada pieza.** `--dificultad facil|normal|dificil` (o `dificultad` en el plan del director y en `fabrica_encargar`) baja o sube un nivel el esfuerzo y la calidad que se le exige al modelo. Sin indicarla, la pieza es normal.
- **Repetir una pieza la trata como más difícil.** Si el director devuelve una pieza cuyo diff no servía, el siguiente intento lleva más esfuerzo o un modelo más capaz, si lo hay.
- **Los modelos nuevos entran solos.** Se usa la versión más nueva que ofrezca cada IA, y el historial de una versión sirve para la siguiente. Antes solo competían los pares de modelo y esfuerzo ya medidos.
- **El esfuerzo lo decide la tarea, no lo que se midió primero.** Solo cambia si ese nivel falló más de lo que acertó, o si uno menor ya demostró que basta.
- **GPT-6.3 Astra, GPT-6.2 Sol y Gemini Helium** en el reparto. Depurar y refactorizar parten de `high` en vez de `xhigh`, que queda para lo difícil; `max` y `ultra` solo se usan si los pides o si el modelo no ofrece otro.

## 0.19.0

- **NexaKit comprueba si tus pruebas sirven.** `nexakit pruebas` quita el cambio en una copia y mira si sus pruebas fallan; después estropea hasta 20 de las líneas cambiadas, de una en una, y enseña las que no nota ninguna de las pruebas consultadas. Solo informa, tarda como mucho unos minutos y entiende JavaScript, TypeScript y Python.
- **El director lo hace solo** al cerrar la última pieza, a tiempo de añadir la prueba que falte, y lo cuenta en el resumen.
- **El director avisa si no pudo guardar la nota de una pieza.** Antes seguía sin decir nada y la corrección se perdía.
- **Codex ya puede pasar las pruebas en Windows.** Windows suele bloquear `npm` en PowerShell y Codex entregaba el código sin probarlo; ahora se le pide `npm.cmd`.
- **Codex ya puede leer el proyecto al revisarlo en Windows.** Pide permiso hasta para abrir un archivo y se le negaba siempre, así que opinaba viendo solo el diff. Ahora se aprueban las lecturas sencillas dentro del proyecto revisado y de las carpetas de skills; escribir, salir de ahí o pedir archivos de claves se sigue rechazando.
- **Una pieza del director espera su turno aunque falte una IA.** Si una no estaba disponible y la otra estaba ocupada, la pieza volvía a la sesión; ahora espera a que la ocupada termine. Lo mismo si una falla a medias.

## 0.18.0

- **NexaKit aprende de los fallos que se repiten.** Si las revisiones encuentran el mismo tipo de fallo en tres trabajos de un proyecto, activa sola una lección para ese proyecto y se la da a la IA antes de programar. Hay como mucho tres a la vez.
- **Una lección que no ayuda se retira sola.** Tras cinco trabajos revisados se compara si el fallo sale menos que antes. `nexakit lecciones` enseña las activas, las retiradas y los números, y `nexakit lecciones retirar <id>` quita cualquiera.
- **Recuerda qué hubo que corregir en cada encargo.** `encargar valorar`, `director aceptar` y `director repetir` admiten una nota, y la reciben los siguientes encargos parecidos del mismo proyecto.
- **El reparto distingue código, pruebas, pantallas y documentación.** Un modelo puede ser bueno en una cosa y malo en otra; antes contaba solo la media.
- **El panel enseña un encargo aunque empiece con Claude quieto.** Antes la línea no salía hasta que escribías o Claude volvía a trabajar; ahora aparece sola en un par de segundos.
- **El panel ya no desaparece al usar `/clear` o `/resume`.** Antes no volvía hasta enviar un mensaje, y entonces salía sin los límites de uso.
- **Un encargo o una revisión larga no desaparece del panel.** Si la otra IA pasaba más de 10 minutos sin dar señales, se daba por terminada aunque siguiera trabajando.

## 0.17.2

- **La barra de Antigravity se ajusta al ancho de la ventana.** Antes se cortaba por la derecha; ahora quita primero lo menos importante y conserva siempre el modelo, el esfuerzo y la cuota.

## 0.17.1

- **El freno de comandos repetidos ya no bloquea un reintento que pide Claude Code.** Si el modo automático no llega a revisar un comando, pide repetirlo igual; antes se contaba como un fallo. Los fallos y los rechazos se siguen frenando.
- **NexaKit se entera de que a Antigravity le reiniciaron la cuota.** Antes recordaba el último «sin cuota» hasta su fecha y dejaba de usarla aunque ya estuviera libre. Ahora `nexakit cuotas`, `fabrica proponer` y `encargar` se lo preguntan, sin gastar cuota.
- **Antigravity ya no se queda callada al revisar las pruebas.** El encargo le ofrecía ejecutar `npm test`, que luego se le negaba; ahora se le dice desde el principio que revise leyendo.

## 0.17.0

- **Panel nuevo en Claude Code.** El modelo va en una pastilla de color, el esfuerzo se ve como las barras de cobertura de un móvil, y el contexto y los límites de uso tienen medidores finos alineados a la derecha. Enseña lo mismo que antes y se ajusta al ancho de la ventana.
- **La propuesta de subir de modelo o de esfuerzo destaca** en su propia pastilla, y la revisión en curso enseña su avance.
- **La barra de Antigravity usa el mismo estilo**, también con medidor para la cuota.
- **`nexakit comprobar` ya no espera dos minutos si Codex no responde.** Consultar los plugins de una IA tiene un límite de 30 segundos; instalar conserva el suyo.

## 0.16.1

- **La barra enseña el esfuerzo desde que abres la sesión.** Antes decía «esfuerzo ?» hasta el primer mensaje.
- **En una ventana estrecha los límites de uso siguen a la vista.** Se quita antes el adorno: la barrita del contexto, la caché y la hora de reinicio.
- **Las notas para Claude ya no aparecen dentro de tu mensaje** (el aviso del director, la cuota y las lecciones). Claude las lee igual.
- **`nexakit --version`** dice la versión instalada; antes enseñaba la ayuda.
- **Dependencias al día en el repositorio**, por un aviso crítico de `cross-spawn`. Quien instala desde npm ya recibía la versión corregida.
- Las pruebas del mod `nexakit-ahorro` pasan también en Windows.

## 0.16.0

Cuatro pasos que aún te tocaban a ti. Los dos que salen de tu equipo o lo cambian vienen apagados y se activan una vez. [Subir y actualizar solo](docs/agentes/coordinacion/subir-y-actualizar.md)

### Sin escribir `/director`

- **Claude recibe un aviso cuando tu encargo parece de varias piezas** y valora llevarlo con el director. No sale en preguntas ni en órdenes, y procura no salir por un texto pegado. Decide Claude tras mirar el código, y la nota le pide respetar los proyectos que excluyen repartir trabajo.

### Subir y fusionar

- **`nexakit subir --activar`, una vez por proyecto.** Desde ahí los cambios se suben, se abre el PR y se fusiona solo si pasan las pruebas de GitHub. Sin activarlo, todo sigue igual: te pregunta una vez.
- **Nunca fusiona** con una prueba fallida, sin pruebas, con conflictos o si GitHub exige una revisión; nunca fuerza un push. Borrar archivos, cambiar los workflows y subir a una rama compartida siguen pidiendo tu sí, con la lista delante.
- **El permiso vive en tu equipo**, no en el repo, y vale solo para ese repo y ese destino.

### Actualizar

- **`nexakit actualizar`** pone la última versión sin tocar tus proyectos ni crear memorias, y renueva solo lo que nexakit ya tenía en cada IA.
- **`nexakit actualizar --activar`** lo hace al abrir Claude Code, una vez al día como mucho y nunca con un encargo o un director en marcha.
- **Las skills nuevas se enlazan a `~/.nexakit/actual`** también al instalar con la orden `nexakit`; antes quedaban atadas a la carpeta de una versión y no se actualizaban.

### Publicar

- **GitHub publica en npm al crear una versión**, sin claves guardadas y solo si el código está en `main`.

## 0.15.7

### Las correcciones son solo las tuyas

- **Los informes de subagentes, los avisos automáticos y lo que pegas (cuando Claude Code lo marca como pegado) ya no se apuntan como correcciones tuyas.** Traían frases como «te dije que…» y se confundían contigo: en un equipo real eran 14 de 24. Si escribes algo junto a lo pegado, cuentan tus palabras.
- **Lo que ya se apuntó por error deja de contar** en `nexakit lecciones` y no se recuerda al empezar una sesión. El registro no se borra.

### El director aguanta un archivo ocupado en Windows

- **Guardar el estado reintenta unos instantes.** Si otro proceso (quien lo consulta, el antivirus) tenía el archivo abierto justo entonces, Windows no dejaba reemplazarlo y la pieza se cortaba. Vale también para la fábrica y los encargos.

## 0.15.6

### El director: una tarea entera, de principio a fin

- **Nueva skill `director` y orden `nexakit director`.** Le das una tarea y Claude la planea con Superpowers, la reparte entre Codex y Antigravity, revisa cada pieza, ejecuta las pruebas y deja una rama nueva con un resumen de quién hizo qué, qué falló y cuánto costó. No sube ni fusiona nada. [Guía](docs/agentes/coordinacion/director.md)
- **Tu repo queda libre.** Trabaja en un clon propio: puedes seguir con la aplicación abierta y haciendo commits sin anular nada.
- **Sobrevive a cierres y cortes de luz.** El estado está en disco; `director estado` enseña lo que quedó a medias y `director continuar` lo retoma sin repetir lo integrado.
- **Una pieza no puede romper lo que otra arregló.** Si una comprobación pasó alguna vez, al empezar o tras cualquier pieza, que falle ahora frena la integración. `cancelar` nunca borra trabajo sin aceptar, y lo que se quita al repetir o descartar una pieza queda en un respaldo.

### Menos permisos

- **Una sola autorización para subir.** push, PR y fusión se piden juntos, una vez, al final.
- **Las notas en la memoria del proyecto ya no piden permiso**: son locales y reversibles. Las órdenes extra de un encargo tampoco: no amplían lo que la IA puede hacer.
- **El guardarraíl de commits deja de bloquear por estilo** (mayúsculas, punto final, más de 72 caracteres) y dice todos los problemas de una vez. Sigue frenando comandos destructivos, secretos, un encabezado sin tipo y las firmas de herramientas.

### Instrucciones que estorban menos

Revisión de lo que nexakit mete en cada sesión, siguiendo la guía de Anthropic [«Unhobbling agent harnesses»](https://claude.dev/blog/unhobbling-agent-harnesses/): las instrucciones de más, los pasos obligatorios y las revisiones repetidas encarecen el trabajo sin mejorarlo.

- **El proceso, a medida de la tarea.** Superpowers se usa cuando hay algo que diseñar, varios pasos o un fallo difícil; un cambio pequeño va directo, con sus pruebas. Y encargar una tarea ya aprueba su diseño: no se para a confirmar cada documento.
- **Cada cosa en un solo sitio.** El reparto y la revisión se explicaban a la vez en el bloque global, en el servidor MCP y en la skill, y se contradecían (uno pedía lanzar la revisión sin preguntar y otro enseñártela antes). El bloque y el servidor dicen cuándo; el cómo está en las skills `fabrica` y `director`, que se cargan solo al usarlas. La skill `fabrica` baja a la mitad.
- **Una comprobación final, no una por paso.** `quality-gate` reutiliza lo ya ejecutado sobre el mismo código en vez de repetirlo.
- **No cambia ningún límite:** push, PR y fusión con autorización, no borrar código sin acuerdo, y aprobación tuya para las órdenes que traiga el repo revisado y para el banco de modelos.

### Lecciones que sí llegan

Las lecciones se guardaban, pero casi nunca llegaban a quien debía aplicarlas.

- **Las de un proyecto se enseñan al empezar.** Hasta ahora solo las veían las estaciones de la fábrica. Claude las recibe con el primer mensaje (y otra vez tras compactar) y Codex al abrir la sesión, también desde una subcarpeta. Antigravity aún no las recibe.
- **Las globales llegan al momento** a `CLAUDE.md`, `AGENTS.md` y `GEMINI.md` al registrarlas, aceptarlas o retirarlas; antes había que volver a pasar el asistente. Solo se tocan los archivos donde ya aceptaste las reglas de nexakit.
- **Una copia de `git worktree` es el mismo proyecto.** Sus lecciones y las de su repo son las mismas.
- **El error repetido se reconoce por lo que falló**, no por «Exit code 1», que juntaba fallos sin relación: de 29 repeticiones apuntadas en un equipo real, 27 eran eso. Las antiguas ya no proponen lecciones.

### Un panel que no estorba

- **Una línea en vez de cinco.** Bajo la barra solo sale lo que está en marcha (`◇ revisión 1/4 · seguridad, pruebas · 520k`), se refresca solo y desaparece al terminar. Antes, lo acabado se quedaba flotando hasta el siguiente mensaje.
- **Cada revisión, en su proyecto.** El estado vivo es uno para todo el equipo y salía en las sesiones de cualquier otro proyecto.
- **Los agentes ya no se repiten.** Su modelo y sus tokens van en la fila que Claude Code ya pinta bajo el prompt.

### Revisiones que no se tiran

- **Vite y Python ya no anulan la fábrica.** Que cambien `__pycache__/*.pyc` ignorados o `.vite`, `.vite-temp` y `.cache` dentro de `node_modules` es ahora un aviso aparte: era el único motivo en 8 de 10 revisiones fallidas. En un encargo, donde la IA sí escribe, siguen anulando.

### Encargos que no se caen

De 43 encargos reales, 19 murieron sin entregar nada. Los que llegaron al final sirvieron todos (13 tal cual y 11 con retoques), así que el problema era el camino, no las IA.

- **Antigravity ya no se queda parado.** `agy` termina el turno en silencio en cuanto se le niega un permiso, por ejemplo para listar archivos con la terminal. Ahora nexakit le explica qué se negó y por qué, y le pide seguir (hasta 6 veces). No se aprueba nada nuevo. Las instrucciones avisan además de que un paso que pida ejecutar órdenes se salta y se anota como pendiente, y las rutas del repo real que traiga el texto se cambian por las de la copia.
- **Relevo automático.** Con `ia: auto`, si una IA falla, se queda sin cuota, se para o la bloquea el entorno, la otra lo intenta desde cero en una copia limpia, con el mismo id y el tiempo que quede. El informe lo cuenta en `intentos` y el fracaso queda en la evidencia de la primera. No hay relevo si fijaste la IA o el modelo, si cancelaste, si se agotó el tiempo, si el encargo es inválido o si la IA explicó que no había nada que cambiar.
- **La app en marcha no anula el encargo.** Los registros (`*.log`), las bases SQLite y las notas `.md` de `.superpowers/` que git ignora pasan a ser un aviso. Todo lo demás sigue anulando, también borrar una base de datos.
- **Cuota de Antigravity.** Su aviso «Individual quota reached… Resets in 10h35m40s» llegaba como si fuera la respuesta y el encargo salía «sin cambios». Ahora es un fallo de cuota, con su hora de reinicio.
- **«Sin cambios» siempre dice por qué** cuando la IA no lo explicó.
- **Pruebas en Windows.** Las de la fábrica ya no leen el `~/.gemini` real, y las que necesitan enlaces simbólicos se saltan sin Modo de desarrollador en vez de fallar.

## 0.15.5

### Instrucciones sin trabas y encargos que dicen qué les falta

Auditoría del bloque de CLAUDE.md, AGENTS.md y GEMINI.md, de la skill `fabrica` y de las instrucciones del servidor MCP con la guía de Anthropic para modelos actuales (`/claude-api prompt-audit`): los modelos de hoy siguen las instrucciones al pie de la letra, así que el énfasis y los mandatos pensados para modelos anteriores los hacen trabajar de más.

- **Delegar cuando compensa, no por norma.** El bloque, la skill y el servidor ya no piden encargar toda la implementación independiente: piden encargar una pieza cuando puede avanzar en paralelo mientras Claude hace otra cosa, y hacerla él si es pequeña o depende de su trabajo en curso, porque preparar el encargo, esperarlo y revisar el diff cuesta más que escribirla.
- **Reglas con su porqué, sin énfasis.** Fuera «(obligatorio)» y «Trabaja a plena capacidad… entrega… completos» (también en los avisos de inicio de sesión de Codex y Antigravity); se mantiene la prioridad («la calidad del resultado va antes que ahorrar tokens») y cada regla dice por qué existe: push, PR, fusión y memoria salen de la máquina; el encargo parte de HEAD y se anula si el repo cambia; las órdenes del repo revisado las escribe quien lo controla; la revisión cruzada es la comprobación final, no una por paso.
- **Sin contradicciones.** La skill `fabrica` decía «No hagas commit, push ni PR por tu cuenta», en contra de los commits locales sin permiso del bloque; ahora coincide. También aclara que la propia revisión de Claude cuenta como la de «otra IA» sobre un diff de Codex o Antigravity. El detalle de cómo puntúa el banco pasa de la skill a la guía de la fábrica.
- **Tiempo visible en los encargos.** Las instrucciones del encargo dicen a la IA cuántos minutos tiene, para que reparta el tiempo y deje los archivos coherentes antes del corte.
- **Problemas del entorno, a la vista.** La IA del encargo puede informar de lo que le impide trabajar (sandbox, dependencias, red) con líneas `ENTORNO:` al final de su resumen. El informe las guarda en `problemasEntorno` y la CLI las destaca bajo «PROBLEMAS DEL ENTORNO», en vez de que el encargo acabe «sin-cambios» sin explicación.

## 0.15.4

### Encargos inválidos que no tiran el trabajo

- **El trabajo se conserva.** Un encargo `invalido` sigue sin `cambios.diff` y solo admite la valoración `descartado`, pero ahora guarda el diff de la copia en `~/.nexakit/encargos/<id>/cambios-invalido.diff` (`rutaDiffNoFiable` en el informe), con el motivo y un aviso claro de que no es fiable y no se aplica sin revisarlo a mano. `fabrica_resultado` y la CLI nunca lo ofrecen como listo para `git apply`. No se conserva si la escritura de fuera tocó la configuración, los hooks o `info/` de git (git podría ejecutar código fuera del sandbox) ni con un repo anidado.
- **Escrituras en carpetas ignoradas, explicadas.** El informe separa `escriturasIgnoradas` (archivos que git ignora: `.superpowers/`, `data/`, `.venv/`...) de `escriturasFuera` (archivos versionados, `node_modules` enlazado y metadatos de git). Las dos siguen anulando el encargo, porque no se puede saber si escribió la sesión o la IA y lo ignorado puede ejecutarse después, pero el motivo lo explica y apunta a la causa habitual: la sesión escribiendo en el repo mientras corre el encargo.

## 0.15.3

### Encargos que avisan al terminar y Codex que trabaja en Windows

- **Aviso al terminar.** Nueva orden `nexakit encargar esperar --id <id> [--tiempo <min>]` (y `nexakit fabrica esperar --id <id>` para los recorridos). Espera a que termine un encargo o un recorrido lanzado desde el servidor MCP, aunque corra en otro proceso, e imprime el estado y la ruta de `cambios.diff` o de `consolidado.md`. Sale con 0 si terminó bien, 1 si falló o si el proceso que lo ejecutaba murió sin terminar, y 3 si se agotó la espera. `fabrica_encargar` y `fabrica_lanzar` devuelven ahora `{ id, esperar, siguiente }` con esa orden lista, y las instrucciones del servidor, la skill `fabrica` y el bloque de CLAUDE.md, AGENTS.md y GEMINI.md piden lanzarla en segundo plano justo después. Así la sesión revisa y aplica el diff por su cuenta al terminar, sin que la persona escriba nada. Los recorridos guardan el `pid` de su proceso para detectar uno huérfano.
- **Codex en encargos en Windows.** El `CODEX_HOME` aislado del encargo no tenía la configuración del sandbox nativo de Windows ni sus carpetas `.sandbox` y `.sandbox-secrets`, así que Codex bloqueaba la lectura, la escritura en la copia y la ejecución de Python y de las pruebas, y el encargo acababa «sin-cambios». Ahora hereda la tabla `[windows]` y `prefer_mxc` de `~/.codex/config.toml` y enlaza esas carpetas (sin tocar el home real).
- **Python en la copia.** Además de `node_modules`, se enlazan en la copia los entornos virtuales `.venv` y `venv` ignorados por git, para que Codex pueda ejecutar `pytest` sin instalar nada.
- **Skill sin restos del suelo.** La skill `fabrica` ya no dice que un encargo nunca baje de `high`: nexakit elige entre todos los modelos y esfuerzos el que pide la tarea.

## 0.15.2

### Codex en Windows sin Modo de desarrollador

- **Encargos de Codex en Windows.** El home aislado de un encargo compartía la sesión de Codex (`auth.json`) con un enlace simbólico, que Windows solo permite con el Modo de desarrollador. Sin él el enlace fallaba en silencio, Codex arrancaba sin sesión y OpenAI respondía 401, así que Claude acababa haciendo el trabajo solo. Ahora, si el enlace simbólico no se puede crear, se usa un enlace duro (NTFS lo permite sin privilegios); y si tampoco se puede, una copia privada que, al terminar, devuelve al home real el token renovado (salvo que otra sesión de Codex lo haya cambiado mientras tanto). Ya no hace falta activar el Modo de desarrollador.

## 0.15.1

### Todos los modelos, el adecuado para cada tarea

La 0.15.0 impuso un suelo de «plena capacidad» que vetaba las familias ligeras (Luna, Hydrogen, Flash, Haiku) y los esfuerzos por debajo de `high`. No era lo que se pedía: se pedía no limitar los modelos y saber cuál elegir en cada momento. Esta versión quita el suelo.

- **Fábrica y banco, como en la 0.14.0.** Las estaciones y la revisión cruzada vuelven a elegir entre todo el catálogo, también los modelos ligeros, por la calidad medida y el riesgo: el más barato que alcanza el umbral del riesgo (0,6, 0,75 u 0,85). El banco vuelve a medir el esfuerzo más bajo de cada modelo en la fase 1 y `medium` y `high` en la fase 2, y la tabla manual recupera sus valores anteriores.
- **Encargos sin vetos.** La tabla por tipo es el punto de partida sin datos y su esfuerzo sigue a la tarea: `xhigh` en `depurar` y `refactor`, `high` en `implementar`, `pruebas` e `interfaz`, `medium` en `documentar` (`gemini-4-neon-medium` en Antigravity). Con encargos valorados, la evidencia elige entre la tabla y cualquier otro modelo o esfuerzo ya medido de las mismas familias, y con el criterio `barato` exige la calidad del riesgo del tipo (bajo en `documentar`, medio en `implementar`, `pruebas` e `interfaz`, alto en `depurar` y `refactor`).
- **Lo pedido manda.** `--esfuerzo` se aplica aunque sea `low` o `medium` si el modelo lo admite, y la recomendación de nivel normal se usa sea cual sea su esfuerzo. Si un modelo de la tabla no está en el catálogo, el respaldo de la misma familia toma el esfuerzo de la tabla o el más cercano que admita.
- **Instrucciones.** El bloque de CLAUDE.md, AGENTS.md y GEMINI.md dice que nexakit elige entre todos los modelos y esfuerzos el que pide cada tarea; las instalaciones con el bloque de la 0.15.0 se actualizan al volver a ejecutar `npx nexakit`.

## 0.15.0

### Colaboración plena entre IA

Codex y Antigravity pasan a trabajar como equipo autónomo junto a Claude, a plena capacidad, con reparto por tipo de tarea, encargos en paralelo y revisión cruzada antes de cada PR.

- **Reparto autónomo por tipo de tarea.** Claude reparte sin pedir permiso: se queda con el diseño, lo difícil y la seguridad, y encarga la implementación independiente con `fabrica_encargar` o `nexakit encargar --tipo <tipo>` (`implementar`, `pruebas`, `depurar`, `refactor`, `interfaz` o `documentar`; si se omite, se deduce del texto). El informe (`informe.json`) guarda `tipo`.
- **Tabla de reparto a plena capacidad.** `implementar` y `pruebas` van primero a Codex (`gpt-6.2-sol` `high`; Antigravity `gemini-4-neon-high`), porque ejecuta pruebas; `depurar` va primero a Codex (`gpt-6.2-astra` `high`; Antigravity `gemini-4-carbon-high`); `refactor` va primero a Antigravity (`claude-opus-5-5-high` o `gemini-4-carbon-high`; Codex `gpt-6.2-astra` `xhigh`); `interfaz` va primero a Antigravity (`claude-sonnet-5-5-high` o `gemini-4-neon-high`; Codex `gpt-6.1-terra` `high`); `documentar` va primero a Codex (`gpt-6.2-sol` `high`; Antigravity `gemini-4-neon-high`). Nunca se baja de esfuerzo `high` ni se usan familias rebajadas (Luna, Hydrogen, Flash, Haiku); si un modelo no está en el catálogo vivo, se toma el siguiente o uno más nuevo de la misma familia con esfuerzo pleno. La evidencia de encargos valorados elige solo entre candidatos de la tabla.
- **Encargos en paralelo (uno por IA).** Un candado por IA (`~/.nexakit/encargos/.candado-codex` y `.candado-antigravity`) permite correr a la vez un encargo de Codex y otro de Antigravity, nunca dos de la misma IA. El servidor MCP admite hasta dos encargos a la vez. En `--ia auto`, si la IA preferida está ocupada, sin cuota o no disponible, el encargo pasa a la otra con un aviso. Los recorridos de la fábrica siguen siendo exclusivos frente a los encargos.
- **Copia propia sin tocar el repo real.** La instantánea de cada encargo vigila archivos, configuración, hooks e info de Git y todas las referencias (`git for-each-ref`), de modo que un commit en cualquier rama o una rama nueva —aunque sea desde otra copia— invalida el encargo. Antes de lanzar, Claude hace commit y crea su copia (`git worktree add` fuera de la carpeta del repo, en una rama propia), trabaja ahí sin commits ni ramas nuevas mientras corren y, al terminar, aplica cada diff con `git apply --3way`, prueba, commitea en su rama y adelanta la rama de trabajo (`git merge --ff-only`).
- **Revisión cruzada antes de cada PR.** Claude pasa el cambio por la fábrica sin esperar a que se lo pidan (una vez por PR, no al cerrar cada tarea pequeña), con las IA que tengan cuota (`nexakit cuotas`), además de cuando la persona la pide con `/fabrica`.
- **Esfuerzo por defecto e instrucciones.** Al indicar a mano un `--modelo` de Codex sin `--esfuerzo`, el esfuerzo por defecto es `high` (antes `medium`). El bloque global de `CLAUDE.md`, `AGENTS.md` y `GEMINI.md` (actualizable al volver a ejecutar `npx nexakit`), la skill `fabrica`, el servidor MCP y la documentación reflejan este flujo.

## 0.14.0

### Modo completo por defecto; el ahorro es opcional

Las medidas para ahorrar tokens hacían que las IA trabajaran peor y más lento: entregas cortas, diseños sin sentido y vueltas de más. Desde esta versión nexakit no recorta, no limita y no fuerza delegaciones. Lo que ahorra pasa a ser opcional y está apagado salvo que lo actives. Se conservan las protecciones (guardarraíles, aislamiento de encargos, seguridad) y la información útil (barra con modelo, contexto y límites; `nexakit cuotas`).

- **Recorte de salidas, apagado.** El mod `nexakit-ahorro` (0.3.0) y los hooks de Codex y Antigravity ya no recortan la salida de los comandos. Para reactivarlo: `nexakit ahorro --activar` (guarda `{ "ahorro": true }` en `~/.nexakit/preferencias.json`); para volver al modo completo, `nexakit ahorro --desactivar`. `nexakit ahorro` dice si está activo.
- **Codex sin topes.** `nexakit codex preparar` ya no fija `tool_output_token_limit` ni `max_concurrent_threads_per_session`, y la auditoría deja de proponer un tope de salida. Si copiaste esos valores de un paquete anterior a tu `config.toml`, puedes quitarlos.
- **Agentes con capacidad completa.** Los niveles pasan a `sonnet · medium` (ligero), `sonnet · high` (normal), `opus · high` (exigente) y `opus · xhigh` (alto); los especialistas, a `opus · high` (investigador y revisor de calidad) o `sonnet · high`. Sin `maxTurns`, sin límites de palabras, sin presupuestos de pasos y sin la regla de «una orden por llamada al shell», en Claude (`niveles` 0.4.0), Codex (`nexakit codex agentes`, con `xhigh` o `high` si el catálogo no lo ofrece) y Antigravity (`flash` y `pro`, nunca `flash_lite`). Para que Codex y Antigravity usen los perfiles nuevos, actualízalos con `nexakit codex agentes --apply --actualizar` y `nexakit antigravity agentes --apply --actualizar`.
- **Barra informativa.** `nexakit-modelo` 0.6.0 muestra modelo, esfuerzo, caché, contexto, límites y subagentes. Ya no veta el subagente `niveles:nivel-normal`, no tiene botón de delegar y no propone bajar de modelo o de esfuerzo, abrir una sesión nueva para ahorrar ni rebajar por el límite de uso; solo propone subir cuando el mensaje lo pide. Las recomendaciones de Codex y Antigravity siguen el mismo criterio.
- **Cuota sin órdenes.** `nexakit-sesion` 0.3.0 (y el hook de Antigravity) solo informan del porcentaje de la cuota de 5 h; ya no piden lanzar subagentes en serie ni limitarse a los niveles ligero o normal.
- **Instrucciones a plena capacidad.** El bloque de CLAUDE.md, AGENTS.md y GEMINI.md pide calidad antes que ahorro, deja los subagentes como opción para trabajo en paralelo o largo, y deja los encargos a Codex o Antigravity y la fábrica solo para cuando la persona los pide (`/fabrica`, «pásalo por la fábrica», «encárgalo a Codex»). Se mantienen el proceso de Superpowers, las reglas de commits y de autorización y no preguntar de más. Las instalaciones con el bloque anterior se actualizan al volver a ejecutar `npx nexakit`. La skill `fabrica`, las instrucciones del servidor `nexakit-fabrica` y la guía dicen lo mismo.
- **Gemini 4 Neon.** Neon, el modelo intermedio de Gemini 4 y predeterminado de Antigravity, es el recomendado para los niveles normal y exigente; Carbon queda para el alto, Hydrogen para el ligero, y Argon y Flash solo como respaldo para catálogos antiguos. `analizar` e `investigar` usan `gemini-4-neon-medium` y las estaciones de la fábrica con Antigravity, `gemini-4-neon-high`.
- Se mantienen `nexakit-lecciones` (el freno a un comando que acaba de fallar igual se salta con `NEXAKIT_REPETIR=1`) y `nexakit-guardarrailes`. Para recuperar el comportamiento anterior del recorte, actívalo con `nexakit ahorro --activar`; el resto de cambios no tiene interruptor.

## 0.13.2

- `nexakit cuotas [--json]` consulta las ventanas de 5 h y semanal de Codex sin iniciar turnos y muestra los agotamientos registrados de Codex y Antigravity. La fábrica guarda las notificaciones de Codex y los errores de cuota de ambas IA.
- La barra de Antigravity guarda la cuota de sus cubos en `~/.nexakit/fabrica/cuotas.json` cuando cambia o cada 60 s, con caducidad de 6 h. `nexakit cuotas`, `proponer` y `encargar` usan ese dato igual que el de Codex.
- Las propuestas y los encargos automáticos saltan a Codex si una ventana llega al 95 % y a Antigravity si todos sus cubos llegan al 95 %. Desde el 80 % avisan de cuota baja. Los avisos indican cuándo se reinicia la cuota.

## 0.13.1

- Antigravity ya puede editar de verdad en un encargo: el conector rechazaba toda escritura de agy 1.5.16 porque su lista cerrada de claves se diseñó sin ver peticiones reales. Ahora admite las observadas (`write_file`: `Path`, `Content`, `Overwrite`; `edit_file`: `Path`, `Target` —el fragmento que se reemplaza, no una ruta— y `Replacement`) con el tipo comprobado y la ruta validada igual que antes, exige que `args` repita `rawInput` y, con `NEXAKIT_DEPURAR_ACP=<ruta absoluta>`, anota la forma de cada petición de permiso (textos recortados, archivo 0o600).

## 0.13.0

### Encargos a Codex y Antigravity y revisión cruzada

- `nexakit encargar` (herramienta MCP `fabrica_encargar`) delega una tarea de programación en Codex o Antigravity. La IA trabaja en una copia aislada (un `git worktree` de `HEAD` en `~/.nexakit/encargos/<id>/repo`, que se borra siempre) y devuelve `cambios.diff` listo para `git apply` e `informe.json`. Si `node_modules` está ignorado, se enlaza en solo lectura. Los encargos caducan a los 90 días.
- Los encargos automáticos eligen IA y modelo según la evidencia de encargos previos y el criterio global `calidad` o `barato`. El informe y la CLI explican cada elección. Los fallos con tokens se registran automáticamente y el orquestador puede valorar la integración con `fabrica_valorar_encargo` o `nexakit encargar valorar`.
- Límites: Codex solo escribe en la copia y en su carpeta temporal `~/.nexakit/encargos/<id>/tmp` (que exporta como `TMPDIR`), sin red y sin las reglas de `~/.codex/rules` (con un `CODEX_HOME` temporal). En macOS también se acota su lectura con el perfil de permisos `nexakit-encargo` de ese `CODEX_HOME`: de la carpeta personal solo lee el camino hasta la copia, el `node_modules` enlazado, el `.git` del repo y las instalaciones de node y Codex (dentro de la carpeta personal, solo la carpeta del ejecutable o del paquete y su `lib`, no `~/.cargo` ni `~/.bun` enteros; no `~/.ssh`, `~/.aws`, `~/.codex/auth.json`, `~/.claude`, otros proyectos ni el resto del repo), y sus órdenes ven `HOME` = la carpeta temporal; si Codex no activa el perfil, el encargo falla sin empezar. En Linux y Windows sigue en `workspace-write`. Codex no pide aprobaciones, así que su frontera real es el sandbox: las órdenes por defecto y las de `--ordenes` se le comunican como guía, no se hacen cumplir. Antigravity solo escribe dentro de la copia y no ejecuta órdenes: están desactivadas en todas las plataformas y las pruebas las ejecuta el orquestador. Con agy 1.5.14 y 1.5.16 en macOS, `agy acp --sandbox` monta la carpeta de la sesión en solo lectura para las órdenes, esté donde esté (bajo `~/.nexakit`, en una carpeta no oculta y bajo el `TMPDIR`, en worktree y en repo normal, y con `--add-dir`, `additionalDirectories` o un proyecto que la declara), así que las que generan archivos fallan; en 11 sesiones reales el modelo omitió `BypassSandbox` y se rechazaban igualmente; y las órdenes con sandbox pueden escribir en `/tmp` y en el `TMPDIR`, donde vive la carpeta aislada de `--gemini-dir` (configuración de agy): un riesgo sin contrapartida. La lógica de lista exacta, `BypassSandbox: false`, versión y plataforma sigue en el conector detrás de la opción inyectable `ordenesActivas`, para pruebas y para reactivarla. Riesgo conocido menor: agy 1.5.16 carga las skills de `~/.agents/skills` aunque se use `--gemini-dir` (son skills de la propia persona). Una petición con la misma clave repetida con otra capitalización (`cwd` y `Cwd`) se rechaza. Las órdenes extra se pasan solo con aprobación de la persona.
- Riesgo residual: en macOS, fuera de la carpeta personal Codex lo lee todo (`TMPDIR`, `/tmp`, `/Volumes`) y lo creado en ella después de arrancar no queda vetado; una entrada con `* ? [ ] { }` o `\` en el camino hasta la copia impide el encargo. En Linux y Windows el sandbox acota la escritura, no la lectura: puede leer todo el disco. Revisa el diff y el resumen antes de aplicarlo o compartirlo.
- El encargo queda `invalido` si hay escrituras fuera de la copia (no edites el repo mientras corre), un repo git anidado (`.git` dentro de la copia: no se ejecuta git sobre ella), gitlinks, enlaces que salen del repo o cambios en `.git`, `.claude`, `.codex`, `.gemini`, `.agents`, `.nexakit`, `.vscode`, `.husky` o `.github/workflows`. Enlaces y rutas se analizan sobre el propio `cambios.diff`, no sobre el disco. Los cambios en `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.envrc`, `.npmrc`, `.devcontainer/`, `.cursor/` o `.idea/` no lo invalidan, pero salen en `alertas` para revisarlos a mano. Las IA corren en su propio grupo de procesos y al cerrar se termina todo el árbol. Un trabajo a la vez (un encargo o recorrido), con el mismo candado que la fábrica.
- La vigilancia del repo real durante un encargo (y durante un recorrido de la fábrica) cubre también `.git/config` y `config.worktree`, los hooks (los de `core.hooksPath` y los de la carpeta común, con su contenido y su modo) y `.git/info/` (si alguno es un enlace se anota su destino y se vigila el destino resuelto, sin seguir los enlaces de dentro), y en `node_modules` la fecha de cada entrada de primer nivel (y de los paquetes con ámbito), el `package.json` de cada paquete y los archivos como `.package-lock.json`: escribir ahí invalida el encargo.
- `nexakit fabrica preferencias [--criterio calidad|barato] [--revision-cruzada sí|no] [--json]` guarda cómo se elige el modelo de cada estación (por defecto, barato) y si la revisión cruzada está activa (por defecto, sí).
- La estación `codigo` se revisa con Claude, Codex y Antigravity; un hallazgo que señalan varias IA aparece como «coinciden N IA» y sube su confianza.
- Regla de orquestación nueva en CLAUDE.md, AGENTS.md y GEMINI.md: las tareas ligeras o normales con diseño claro se delegan primero con `fabrica_encargar`; el orquestador revisa el diff, lo aplica, ejecuta las pruebas e integra, y si falla lo resuelve con Claude. La revisión del diff incluye al menos una IA distinta de la que lo escribió. Las instalaciones con el bloque anterior se actualizan solas al volver a ejecutar `npx nexakit`.
- La skill `fabrica`, el README, la guía de comandos y la guía de la fábrica documentan los encargos, las preferencias y la revisión cruzada.
- Escrituras en archivos ignorados: un recorrido de solo lectura ya no queda `fallido` porque otra herramienta escriba en un archivo que Git ignora (`.gitignore`, `.git/info/exclude` o el global), por ejemplo la caché `.impeccable/hook.cache.json` del hook de impeccable. Se informa como aviso «escrituras en archivos ignorados (probablemente de otra herramienta): …». Siguen invalidando: archivos seguidos o sin ignorar, `.git/config`, `.git/hooks`, `.git/info/` (también `exclude`), enlaces simbólicos y, aunque estén ignorados, `.env*`, `.envrc`, `.npmrc`, `.venv/`, `venv/`, `__pycache__/`, `*.pyc`, cualquier `.gitignore` (también en subcarpetas) y todo lo que esté bajo `.claude`, `.codex`, `.gemini`, `.agents`, `.nexakit`, `.vscode`, `.husky` o `.github/workflows` (sin distinguir mayúsculas ni puntos finales). La huella `.git/status` ya no incluye los archivos ignorados. En un encargo la regla es más estricta: solo se tolera, con aviso, una lista blanca corta de cachés de herramientas (`CACHES_DE_HERRAMIENTAS`: `.impeccable` y `.DS_Store`); cualquier otro archivo ignorado que cambie, se cree o se borre invalida el encargo.
- Antigravity ya no se lanza con más de 2 estaciones a la vez (`PARALELISMO_POR_IA`), además del tope global de 4; configurable con `paralelismoPorIa` en `.nexakit/fabrica.json` (por ejemplo `{ "paralelismoPorIa": { "antigravity": 1 } }`). La espera de turno no ocupa una plaza global, de modo que Codex no espera por Antigravity; si una sesión no responde a la cancelación, su plaza de IA se retiene hasta que la llamada se asiente o pasen otros 30 segundos (sin retrasar el recorrido), para no acumular sesiones colgadas; y el tiempo máximo de cada estación (15 minutos) cuenta desde que arranca de verdad, no mientras espera su turno. Motivo: en un recorrido real con cuatro sesiones de Antigravity a la vez, dos terminaron en menos de un minuto y las otras dos agotaron los 15 minutos sin respuesta.
- `nexakit-modelo` 0.5.9: en la app de escritorio, cuando la barra sugiere delegar, `→ delega: nivel-x` es un botón que envía a la sesión la instrucción de delegar tu mensaje anterior (ligero y normal, con un encargo a Codex o Antigravity; exigente y alto, directo al subagente de nivel). Solo aparece en el escritorio, sin turno en curso de la sesión principal y con la caja vacía o con ese mismo texto; no se puede pulsar dos veces, vuelve si se aborta el turno de la delegación y, si el envío falla, avisa para reintentar. En la terminal sigue siendo texto.
- `nexakit-modelo` 0.5.9 también veta el subagente `niveles:nivel-normal` lanzado por la sesión principal (no el de los subagentes) cuando existe `fabrica_encargar`: responde «Primero encarga esta implementación con fabrica_encargar (Codex o Antigravity)…» y solo lo deja pasar si la descripción o el prompt llevan `[sin encargo]` (encargo imposible o ya fallido). Ligero, exigente, alto y los demás agentes no se vetan.
- El bloque de instrucciones deja de mandar «normal para implementar» a subagentes de Claude: implementar con diseño claro y los cambios mecánicos de código se hacen primero con `fabrica_encargar`; `niveles:nivel-normal` solo si el encargo no es posible (repo sin commits, otro encargo o recorrido en marcha, sin conector) o ya falló. Los encargos van de uno en uno y no se sustituyen por subagentes para paralelizar (mientras corre uno, se prepara el siguiente o se revisa). Las instalaciones con el bloque anterior se actualizan solas al volver a ejecutar `npx nexakit`.

- Los encargos completados con tokens quedan pendientes hasta su valoración. La elección automática exige suficientes valoraciones, explora con el modelo normal al ejecutar y limita el historial de cada modelo.
- Gemini 4 Argon queda como respaldo en recomendaciones para catálogos antiguos. Arquitectura, análisis e investigación usan Hydrogen por defecto.
- `nexakit fabrica banco planificar --ia codex|antigravity` limita el plan a esa IA y guarda el filtro como parte de la huella.
- La evidencia de encargos caduca los pendientes expulsados, admite valoraciones de informes nuevos tras el recorte y limita su tamaño y número de modelos. Los encargos cancelados conservan el turno de exploración y el nivel Alto de Antigravity usa Carbon o Argon.

## 0.12.3

### La fábrica se usa por su cuenta

- La fábrica (revisión por estaciones con Claude, Codex y Antigravity) ya no espera a que la persona la pida: el orquestador la lanza al cerrar una tarea con cambios de código y siempre antes de proponer o crear un PR, con `fabrica_proponer` y `fabrica_lanzar` con la huella de esa propuesta. Después lee el resultado, corrige los hallazgos reales y registra los veredictos. Si el diff es trivial la omite; si no hay servidor ni orden, o falla, lo dice en una línea y sigue. Sigue siendo de solo lectura, con huella obligatoria y un recorrido a la vez, sin encadenar recorridos para el mismo diff. Si el recorrido trae órdenes de `.nexakit/fabrica.json` del repo revisado, pide aprobación antes de lanzar. `/fabrica` sigue valiendo.
- El bloque de instrucciones de CLAUDE.md, AGENTS.md y GEMINI.md cambia con ella; las instalaciones con el bloque anterior se actualizan solas al volver a ejecutar `npx nexakit`.
- La skill `fabrica`, el README, la guía de comandos y la documentación de la fábrica ya no dicen que sea opcional ni que solo corra a petición.

## 0.12.2

### Subagentes con una orden por llamada

- Los subagentes de nexakit encadenaban varias órdenes en una sola llamada a Bash (`cd`, `;`, paréntesis, subshells). Claude Code no puede analizarlas y pedía permiso cada vez. Ahora todos los agentes con shell llevan la regla: una orden por llamada, rutas absolutas en lugar de `cd`, sin `;`, `&&`, `||` ni subshells, un `|` solo hacia `head`, `tail` o `grep`, herramientas de lectura y búsqueda en lugar de `cat`, `grep` o `ls`, y llamadas independientes en paralelo.
- La regla está en los diez agentes del plugin `niveles` (0.3.1, que también usa Antigravity) y en los cuatro niveles y los seis especialistas de Codex, desde un texto común en `src/regla-ordenes-simples.js`. Para actualizar los de Codex: `nexakit codex agentes --apply --actualizar`.

## 0.12.1

### Arreglos de seguimiento del enrutador

- El aviso de evidencia caducada ya no da por sin medir los modelos de Antigravity que el banco mide a propósito con otro esfuerzo: un modelo cuenta como medido si su base tiene alguna fila.
- Los finalistas de la fase 2 de cada estación son el mejor par de cada IA medida, más los mejores restantes hasta llegar a 3 (o a tantas IA como haya, si son más de 3); un empate ya no deja a Codex sin finalistas.
- La nota de error repetido, en Claude y en Antigravity, remite a `~/.nexakit/nexakit lecciones registrar --regla … --porque …` en vez de a la memoria persistente (plugin `nexakit-lecciones` 0.3.6).
- `lecciones registrar --help` o `-h` ya no marca como guardadas las correcciones pendientes.
- `nexakit fabrica banco` sin subcomando o con `--help` muestra la ayuda en vez de «Orden desconocida».
- `nexakit fabrica banco ejecutar` atiende Ctrl+C: aborta la ejecución en curso, borra su repo temporal y no lanza las siguientes; un segundo Ctrl+C sale con 130.

## 0.12.0

### El enrutador inteligente

La fábrica elige cada modelo con datos medidos, enseña por qué y aprende de lo que ocurre en el uso real.

- La barra de estado muestra las estaciones de la fábrica en curso, también las de Codex y Antigravity, con su estado y sus tokens.
- Evidencia por modelo y estación (`~/.nexakit/fabrica/evidencia.json`): aciertos y fallos medidos, tokens y tiempo. Caduca a los 30 días o cuando aparece un modelo nuevo en el catálogo; en ambos casos solo se avisa, nunca se relanza nada solo.
- Decisión por riesgo: el enrutador elige el modelo más barato que basta, comparando el cuantil del 5 % de la calidad medida con el umbral del riesgo (bajo 0,6, medio 0,75, alto 0,85). Sin datos, manda la tabla manual y avisa de que conviene medir.
- Cada estación de la propuesta explica por qué se eligió su modelo y con qué calidad medida.
- `elegir-modelo` usa la misma evidencia con el mismo criterio que el enrutador (el cuantil del 5 %, sin las filas de Claude), y reconoce los modelos `hydrogen` y `carbon`.
- Aprendizaje por veredictos: `nexakit fabrica resultado --id <id> --veredictos <archivo.json>` suma a la evidencia los hallazgos que la persona o Claude verificaron como reales o falsos, con tope por estación y sin contar dos veces el mismo.

### Banco de pruebas de modelos

- Casos con fallos sembrados en `bench/casos/<estacion>/<caso>/` para seguridad, arquitectura, pruebas, rendimiento y documentación, con casos limpios para medir los falsos positivos. Cada caso con fallo siembra al menos 5 fallos de su estación, así una medición perfecta de la fase 2 (2 casos con fallo y 1 limpio) supera el umbral del riesgo medio. El validador rechaza los fallos repetidos, los del mismo archivo a menos de 7 líneas (para que un hallazgo no case con dos) y las claves que faltan, se repiten, no están normalizadas, son cortas o son genéricas o raíz de una genérica («error», «seguridad», «prueb», «readme», «cobertura»...), y exige a cada fallo de documentación una clave propia.
- La medición cuenta por fallo sembrado, no por caso: cada fallo encontrado es un acierto y cada fallo no encontrado o falso positivo es un fallo, con un tope de 3 falsos positivos por ejecución. Un hallazgo acierta si señala el archivo del fallo, una línea de su rango con 3 líneas de margen y nombra alguna de sus claves en su categoría, en su descripción o en su evidencia. Las claves están en `esperado.json` (`claves`: de 2 a 8 raíces por fallo, de 4 caracteres o más salvo siglas como `tls` o `xss`, que casan como palabra completa); se comparan sin tildes ni mayúsculas, separando camelCase y saltando palabras vacías («acceso a los datos» casa con `acceso-datos`). La categoría no tiene que coincidir, porque el revisor la escribe con sus palabras; las claves evitan que otro defecto a pocas líneas cuente como el fallo sembrado. En los casos de documentación, un hallazgo sobre un documento del caso (donde no se mira la línea) encuentra un fallo solo si nombra una clave propia de ese fallo, que no compartan los demás.
- Lo medido se suma a `~/.nexakit/fabrica/evidencia.json` por IA, modelo, esfuerzo y estación, como observaciones de fuente `banco` (los veredictos reales pesan más). El enrutador elige con esa evidencia el modelo más barato cuyo cuantil del 5 % alcanza el umbral del riesgo, y la fase 2 toma de ella los tres finalistas de cada estación.
- `nexakit fabrica banco planificar [--fase 1|2] [--estacion e]` calcula las llamadas, los tokens estimados y la huella, y guarda el plan; no ejecuta nada. La fase 1 mide cada modelo con su esfuerzo más bajo (en Antigravity, donde el esfuerzo va dentro del id, la variante más baja de cada modelo base); la fase 2 mide los tres finalistas por estación (en Antigravity, las variantes `-medium` y `-high` de su base) y necesita antes la fase 1.
- `nexakit fabrica banco ejecutar --huella <huella>` solo corre el plan guardado si la huella coincide, en primer plano y con progreso, con la propia fábrica y en un repo temporal sin lecciones, con un nombre de proyecto neutro y aleatorio que no delata la medición. Consume el plan antes de empezar (una aprobación vale para una sola ejecución, aunque se corte) y muestra un resumen por estación (aciertos, fallos, inválidas y tokens). Gasta tokens: la skill `fabrica` lo propone solo si la persona lo pide y espera su sí explícito, también para la fase 2.

### Lecciones: aprender de las correcciones

- Se reconocen las quejas repetidas de la persona como correcciones.
- La nota de corrección pide registrar la lección con `~/.nexakit/nexakit lecciones registrar`, así llega al almacén común y no solo a la memoria de Claude; registrarla resuelve la corrección pendiente.
- Almacén común de lecciones y `nexakit lecciones registrar|aceptar|retirar`: una lección solo entra con aprobación explícita.
- Un bloque de lecciones en `CLAUDE.md`, `AGENTS.md` y `GEMINI.md` las comparte con Claude, Codex y Antigravity.
- La fábrica aplica las lecciones del repo a los encargos de las estaciones, tratadas como datos que un revisor no puede manipular.

## 0.11.0

### La fábrica de revisión

Nueva forma de revisar un cambio con varias IA, solo cuando la pides (`/fabrica` o «pásalo por la fábrica»).

- La fábrica propone un recorrido por estaciones (seguridad, arquitectura, pruebas, código, interfaz, rendimiento y documentación), cada una con la IA, el modelo y el esfuerzo que le encajan entre Claude, Codex y Antigravity.
- Nada se lanza sin tu aprobación: el recorrido lleva una huella que debe coincidir con el `HEAD` y el diff actuales.
- Las IA externas trabajan en solo lectura: se deniegan los cambios de archivos y los permisos de escritura, y las órdenes solo se aprueban si la estación las declara. Tras cada recorrido se comprueba que el repo no cambió.
- Hasta 4 estaciones externas a la vez y 15 minutos como máximo cada una. Sin bucles de espera, disparadores externos ni fusión automática.
- El rastro de cada recorrido queda en `~/.nexakit/fabrica/<repo>/<id>/` con permisos restringidos y poda a los 90 días.
- Se usa desde la skill `fabrica`, desde el servidor MCP `nexakit-fabrica` (`nexakit-fabrica-mcp`) o con `nexakit fabrica proponer|lanzar|estado|resultado|cancelar`. Más detalle en [docs/agentes/coordinacion/fabrica.md](docs/agentes/coordinacion/fabrica.md).
- Prueba opcional contra Codex y Antigravity reales: `NEXAKIT_FABRICA_REAL=1 node --test test/fabrica-real.test.js` (gasta tokens).

### Se retira

La fábrica sustituye al flujo de encargos, a la bandeja entre terminales y a la revisión por otra IA.

- La orden `/revisar` y la skill `revisar`.
- `nexakit revision`: ahora responde que la orden está retirada.
- Los binarios `agent-task`, `agent-toolkit-mcp` y `agent-toolkit-inbox`, con sus módulos, esquemas, ejemplos, pruebas y documentos.
- La bandeja entre terminales.

### Migración automática

Al ejecutar `npx nexakit` en una instalación anterior, el plan de instalación incluye:

- Retirar el MCP antiguo `agent-toolkit-mcp` de Claude Code y de Codex, y registrar `nexakit-fabrica` en su lugar. Si no encuentra el cliente, avisa y no toca nada.
- Retirar los restos de los flujos retirados: `~/.agent-toolkit/workflows` y `~/.nexakit/revisores.json`, solo si son una carpeta o un archivo reales (nunca se siguen enlaces). `~/.agent-toolkit/gemini` pertenece a las herramientas de Gemini y no se toca.
- Actualizar los agentes de Codex que aún llevan la marca antigua, solo los que se comprueba que son de NexaKit.

`nexakit comprobar` (alias `doctor`) avisa de lo que la migración haría, sin aplicarlo.
