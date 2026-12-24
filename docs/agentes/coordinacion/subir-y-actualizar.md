# Subir y actualizar solo

Dos cosas que antes te tocaban a ti. Las dos vienen apagadas: las activas una vez.

## Subir: `nexakit subir`

```
nexakit subir --activar       # en la carpeta del proyecto, una sola vez
nexakit subir --estado
nexakit subir --desactivar
```

Con el permiso activado, al terminar un cambio la IA sube la rama, abre el PR, espera las pruebas de GitHub y lo fusiona. Sin activarlo, te pregunta una vez y tu sí vale para toda la cadena. Necesita [GitHub CLI](https://cli.github.com) con la sesión abierta (`gh auth login`).

**Nunca fusiona** si una prueba falla, si el proyecto no tiene pruebas en GitHub, si hay conflictos, si alguien más subió algo a la rama o si GitHub exige una revisión. Tampoco fuerza un push ni usa permisos de administrador para saltarse una protección. El PR queda abierto y te dice por qué.

**Sigue pidiendo tu sí, aunque esté activado:** borrar archivos, y cambiar `.github/workflows`, porque esos archivos deciden qué pruebas se pasan.

- **El permiso está en tu equipo** (`~/.nexakit/preferencias.json`), no en el repo: un repo no puede darse permiso a sí mismo. Vale para ese repo y ese destino en GitHub, también en sus copias de `git worktree`. Si cambia el destino, hay que activarlo otra vez.
- **Qué cuenta como prueba:** una comprobación de GitHub en verde cuyo nombre o workflow diga que lo es (`test`, `pruebas`, `spec`, `e2e`, `ci`). Un despliegue en verde no cuenta. `nexakit` no puede saber si tus pruebas son buenas.
- **Lo que no detecta:** borrar funciones dentro de un archivo. Eso sigue en las instrucciones de la IA (pedirte acuerdo), no en un bloqueo.

## Actualizar: `nexakit actualizar`

```
nexakit actualizar             # ahora
nexakit actualizar --activar   # solo, al abrir Claude Code
nexakit actualizar --estado
nexakit actualizar --desactivar
```

Instala la última versión de npm en `~/.nexakit`, comprueba que funciona antes de activarla y renueva las skills, mods, instrucciones y agentes que nexakit ya tenía puestos. No toca tus proyectos ni tus memorias, no añade nada a una IA que no lo tuviera y respeta lo que quitaste o editaste.

En automático lo lanza el mod `nexakit-sesion`: una vez al día como mucho, en un proceso aparte, y nunca con un encargo o un director en marcha. Las sesiones abiertas siguen con la versión anterior; la nueva se usa en la siguiente, y Claude Code te avisa al abrirla. Las versiones anteriores se quedan en `~/.nexakit/versiones`.

Activarlo es confiar en que lo que se publica en npm como `nexakit` se ejecute en tu equipo sin que lo mires. Por eso no viene activado.

## Publicar una versión (mantenedores)

`.github/workflows/publicar.yml` publica en npm al crear una versión en GitHub. Comprueba que la etiqueta coincide con `package.json` y que ese código está en `main`. No guarda ninguna clave: npm reconoce el repositorio y el archivo. El permiso se da una sola vez:

```
npm trust github nexakit --file publicar.yml --repo Jcabr3ra1/nexakit --allow-publish
```
