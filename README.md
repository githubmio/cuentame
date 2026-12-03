# Claves: gestor de contraseñas sobre tu Google Sheet

Es una PWA estática hecha con HTML, CSS y JavaScript sin frameworks ni build. Lee y escribe directamente en tu hoja de Google (columnas `TIPO | LINEAS | DESCRIPCIÓN`) y se abre con la huella mediante WebAuthn.

## Ficheros
| Fichero | Qué hace |
|---|---|
| `core.js` | Lógica pura: parseo de la hoja → grupos, recodificación de LINEAS, serialización y búsqueda difusa. Se puede probar con Node. |
| `app.js` | Interfaz, huella (WebAuthn), OAuth de Google (GIS) y Sheets API v4 |
| `index.html`, `styles.css` | Interfaz (modo oscuro/claro automático, móvil y escritorio) |
| `sw.js`, `manifest.webmanifest`, iconos | Instalable como app; cachea solo la app, **nunca** los datos |

## Cómo interpreta tu hoja
- Fila 1 = cabecera (`TIPO`).
- Un **grupo** = filas seguidas con el mismo TIPO; termina en la fila con DESCRIPCIÓN vacía (como ya la tienes).
- La **primera línea** es el título de la tarjeta. Puede haber cualquier número de líneas.
- Se respeta el orden de la hoja. Un grupo nuevo se inserta al final de su TIPO.
- Los códigos de `LINEAS` existentes se conservan. Si añades, quitas o reordenas líneas, se renumeran siguiendo el estilo del grupo (`NETFLIX_L0…`, `BLA-L01…`, `0000_L0` repetido).
- Se escribe con `valueInputOption=RAW`, así que algo como `+ perro + simbolo` nunca se convierte en fórmula.
- Antes de guardar vuelve a leer la hoja. Si otro dispositivo la ha cambiado, te pregunta antes de sobrescribir.

## Puesta en marcha (unos 15 minutos)
1. **Alojamiento con HTTPS** (lo exigen la huella y OAuth). Por ejemplo, GitHub Pages: sube esta carpeta a un repo y activa Pages. Queda en `https://TU_USUARIO.github.io/claves/`.
2. **Google Cloud Console** → crea un proyecto:
   - *APIs y servicios → Biblioteca* → habilita **Google Sheets API**.
   - *Pantalla de consentimiento OAuth* → Externa, en modo **Prueba**, y añade tu email como usuario de prueba.
   - *Credenciales → Crear → ID de cliente OAuth → Aplicación web*. En **Orígenes de JavaScript autorizados** pon `https://TU_USUARIO.github.io` (y `http://localhost:8000` si quieres probar en local).
3. Abre la app y pega la **URL de tu hoja** y el **Client ID**.
4. Toca «Activar huella y entrar»: se registra la huella en ese dispositivo y Google te pide permiso una vez.
5. En el móvil, usa «Añadir a pantalla de inicio» para que se abra como una app.

Para probar sin configurar nada: `index.html?demo` (datos inventados, no guarda nada).
Para probar en local: `python3 -m http.server 8000` y abre `http://localhost:8000` (WebAuthn también funciona en localhost).

## Uso
- **Buscar**: tolera faltas (`netflx`, `blablakar`, `whatsap`), ignora acentos y mayúsculas, busca palabras parciales y combina varias palabras (todas deben coincidir). En el ordenador, `/` lleva al buscador y `Esc` lo limpia.
- **Copiar**: toca cualquier línea o el título. El portapapeles se vacía a los 45 s si sigues en la app.
- **Generar contraseña**: en el editor de un grupo, botón 🔑. Elige la longitud (8–40), mayúsculas, minúsculas, números y símbolos, y si quieres evitar caracteres que se confunden (0 O 1 l). Siempre incluye al menos un carácter de cada clase elegida y muestra la fortaleza en bits. «Añadir como línea» la pone en el primer hueco vacío o en una línea nueva. Usa `crypto.getRandomValues`, sin sesgo.
- **Tipos**: el botón `⋯` junto al nombre de cada tipo permite **renombrarlo** (si el nombre ya existe, se juntan los grupos) o **eliminarlo** con todos sus grupos.
- **Ojo**: difumina los valores (útil en público). Puedes copiarlos sin mostrarlos.
- **Bloqueo**: tras X minutos sin uso, al salir de la app más de 1 minuto o con el candado.

## Seguridad: léelo
- La huella es un **bloqueo local de la interfaz**. Lo que de verdad protege los datos es tu cuenta de Google, así que activa la verificación en 2 pasos.
- **No compartas la hoja con «cualquiera con el enlace»**. La app no lo necesita porque entra con tu cuenta. Si la hoja es pública, cualquiera con la URL ve todo.
- Los datos van **sin cifrar** en tu Drive, a propósito: si la app desaparece, tus contraseñas siguen ahí, legibles en la hoja. Drive guarda además el historial de versiones (Archivo → Historial de versiones) por si borras algo sin querer.
