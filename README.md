# Claves: gestor de contraseñas sobre tu Google Drive

Es una PWA estática hecha con HTML, CSS y JavaScript sin frameworks ni build. Los datos se guardan, sin cifrar, en la hoja de cálculo **`cuentame`** dentro de la carpeta **`Datos app Cuentame`** de tu Drive. La app se abre con la huella mediante WebAuthn.

## Ficheros
| Fichero | Qué hace |
|---|---|
| `core.js` | Lógica pura: parseo de la hoja → grupos, cola de cambios (`applyOps`), serialización, búsqueda difusa y generador. Se puede probar con Node. |
| `app.js` | Interfaz, huella (WebAuthn), OAuth de Google (GIS), Drive API v3 (carpeta y hoja), Sheets API v4 y sincronización |
| `index.html`, `styles.css` | Interfaz (modo oscuro/claro automático, móvil y escritorio) |
| `sw.js`, `manifest.webmanifest`, iconos | Instalable como app; cachea solo la app, **nunca** los datos |

## La hoja `cuentame`
- **Ubicación:** carpeta `Datos app Cuentame` / hoja `cuentame`. Si no existen, la app las crea la primera vez. Los nombres se pueden cambiar en Configuración.
- La app recuerda el ID de la hoja. Si luego la renombras o la mueves, la sigue encontrando. Solo si la borras la vuelve a buscar por nombre o la crea de nuevo.
- Usa la **primera pestaña**: columnas `A = TIPO`, `B = LINEAS`, `C = DESCRIPCIÓN`, con la cabecera en la fila 1.
- Un **grupo** son filas seguidas que terminan en una fila con DESCRIPCIÓN vacía. La **primera línea** es el título de la tarjeta.

### Editarla a mano sin romper nada
La puedes editar directamente en Google Sheets cuando quieras, también con la app abierta:
- **TIPO vacío** en una fila: esa fila pertenece al grupo de arriba.
- **LINEAS vacío:** no hace falta poner códigos. La app los rellena la próxima vez que guarde ese grupo.
- **Filas en blanco** de más entre grupos: se ignoran.
- **Columnas D, E…** (tus notas): se conservan intactas, fila a fila, aunque la app reescriba la hoja.
- **Fórmulas:** la app lee el valor que muestran. Si guardas desde la app ese grupo, la fórmula se sustituye por su texto, porque se escribe en modo `RAW`. Así algo como `+ perro + simbolo` nunca se convierte en fórmula.
- **Evita ordenar la hoja** por una columna: separaría los grupos de sus filas en blanco.
- La app **solo escribe cuando cambias algo desde ella**. Si no tocas nada en la app, nunca modifica la hoja.

## Sincronización
- Cada cambio hecho en la app entra en una **cola** que se guarda en el dispositivo y se escribe en la hoja enseguida.
- **Antes de escribir, la app lee la hoja actual y reaplica tus cambios encima.** Así no se pierden las ediciones hechas a mano o desde otro dispositivo.
- La app **trae los cambios** cada 25 s mientras está abierta, al volver a ella y al recuperar la conexión.
- **Sin conexión:** puedes ver los datos (copia local) y editarlos. El indicador muestra «Sin conexión · N cambios pendientes», y todo se sube solo cuando vuelve la red, aunque hayas cerrado la app entretanto.
- Si borras desde la app un grupo que entretanto se modificó en la hoja, no se borra a ciegas. Si el grupo que editas ya no existe, se añade como nuevo para no perder nada.
- **Límite conocido:** no hay bloqueo de escritura en Google Sheets. Si alguien edita la hoja justo en el segundo entre la lectura y la escritura de la app, esa edición puede perderse. Drive guarda el historial de versiones.

### Cómo saber si está sincronizada
- Abajo a la izquierda siempre hay un indicador: verde **«Sincronizado HH:MM»**, ámbar «Sincronizando…» o «N cambios pendientes», gris «Sin conexión», rojo si hay que reconectar o hubo un error. Tócalo para sincronizar en ese momento.
- En **Configuración** aparece «Tus datos están en Datos app Cuentame / cuentame ↗», un enlace que abre la hoja en Drive, junto con la fecha de la última sincronización y la **versión** de la app. La versión también aparece en la pantalla de bloqueo.

## Cuenta de Google recordada
- La app guarda tu correo y se lo pasa a Google (`login_hint`), así que no vuelve a preguntarte qué cuenta usar.
- El permiso dura 1 hora y se guarda en el dispositivo: si reabres la app dentro de esa hora, no se pide nada.
- Pasada la hora, se renueva al desbloquear con la huella. Si caduca con la app abierta, aparece «Toca para reconectar con Google»: es un toque, sin escribir nada. Para evitarlo del todo haría falta un servidor propio que guarde un *refresh token*.
- «Cerrar sesión de Google» (en Configuración) olvida la cuenta y el permiso.

## Puesta en marcha (unos 15 minutos)
1. **Alojamiento con HTTPS** (lo exigen la huella y OAuth). Por ejemplo, GitHub Pages: sube esta carpeta a un repo y activa Pages. Queda en `https://TU_USUARIO.github.io/claves/`.
2. **Google Cloud Console** → proyecto:
   - *APIs y servicios → Biblioteca* → habilita **Google Sheets API** y **Google Drive API**.
   - *Pantalla de consentimiento OAuth* → Externa, en modo **Prueba**, y añade tu email como usuario de prueba.
   - *Credenciales → Crear → ID de cliente OAuth → Aplicación web*. En **Orígenes de JavaScript autorizados** pon `https://TU_USUARIO.github.io` (y `http://localhost:8000` para probar en local).
3. Abre la app y pega el **Client ID**.
4. Toca «Activar huella y entrar». Google te pedirá una vez permiso para ver y editar tus hojas, crear archivos de esta app en Drive y ver los nombres de tus archivos. Marca todas las casillas.
5. Si ya tenías los datos en otra hoja: en Configuración, pega su URL en «Importar datos desde otra hoja». Si venías de la versión anterior, la app te lo propone sola al ver `cuentame` vacía. Otra opción es mover tu hoja a la carpeta y llamarla `cuentame`.
6. En el móvil, usa «Añadir a pantalla de inicio» para que se abra como una app. Para configurar otros dispositivos sin teclear, usa «Copiar enlace para otro dispositivo».

Para probar sin configurar nada: `index.html?demo` (datos inventados, no guarda nada).
Para probar en local: `python3 -m http.server 8000` y abre `http://localhost:8000` (WebAuthn también funciona en localhost).

## Uso
- **Buscar**: tolera faltas (`netflx`, `blablakar`, `whatsap`), ignora acentos y mayúsculas, busca palabras parciales y combina varias palabras (todas deben coincidir). En el ordenador, `/` lleva al buscador y `Esc` lo limpia.
- **Copiar**: toca cualquier línea o el título. El portapapeles se vacía a los 45 s si sigues en la app.
- **Generar contraseña**: en el editor de un grupo, botón 🔑. Elige la longitud (8–40), mayúsculas, minúsculas, números y símbolos, y si quieres evitar caracteres que se confunden (0 O 1 l). Siempre incluye al menos un carácter de cada clase elegida y muestra la fortaleza en bits. Usa `crypto.getRandomValues`, sin sesgo.
- **Tipos**: el botón `⋯` junto al nombre de cada tipo permite **renombrarlo** (si el nombre ya existe, se juntan los grupos) o **eliminarlo** con todos sus grupos.
- **Ojo**: difumina los valores (útil en público). Puedes copiarlos sin mostrarlos.
- **Bloqueo**: tras X minutos sin uso, al salir de la app más de 1 minuto o con el candado.

## Seguridad: léelo
- La huella es un **bloqueo local de la interfaz**. Lo que de verdad protege los datos es tu cuenta de Google, así que activa la verificación en 2 pasos.
- **No compartas la hoja ni la carpeta con «cualquiera con el enlace»**.
- Los datos van **sin cifrar** en tu Drive, a propósito: si la app desaparece, tus contraseñas siguen ahí, legibles en la hoja. Drive guarda además el historial de versiones.
- La **copia local** para usar sin conexión (activada por defecto) y la cola de cambios pendientes también se guardan sin cifrar en el almacenamiento del navegador del dispositivo. La copia local se puede desactivar en Configuración. La cola se guarda siempre, para no perder cambios.

## Actualizar la app
Sube los ficheros nuevos al hosting. Comprueba la versión en la pantalla de bloqueo o en Configuración. Si sigues viendo la anterior, cierra la app del todo y vuelve a abrirla (en el navegador del PC, Ctrl+Shift+R). Los ficheros se piden con `?v=N` y el service worker revalida siempre con la red, así que no se quedan versiones viejas en caché.
