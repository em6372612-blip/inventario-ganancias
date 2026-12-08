# Inventario y Ganancias

Aplicación web para controlar el inventario de un negocio.

**Dirección de la app:** https://inventario-ganancias.web.app · **APK para Android:** https://github.com/em6372612-blip/inventario-ganancias/releases/latest/download/inventario.apk
 Se usa desde la computadora y el celular a la vez, y **todo lo que se hace en uno aparece al instante en el otro**. Cada persona entra con su propia cuenta y queda un **historial** de quién hizo cada entrada, venta o cambio.

## Qué hace

- **Cuentas de usuario:** nadie puede ver ni registrar nada sin entrar con su cuenta, con correo y contraseña o con Google.
  - La **primera persona** que crea una cuenta queda como **dueño** y administrador.
  - Las demás cuentas quedan **pendientes** hasta que el administrador las aprueba.
  - Los administradores aprueban y bloquean usuarios. Solo el dueño nombra o quita administradores.
- **Tiempo real:** lo que se registra en la computadora aparece en el teléfono, y al revés, en menos de un segundo.
- **Sin internet:** si se va la conexión, la app sigue funcionando y envía los cambios al reconectar.
- **Datos del negocio:** nombre, propietario(s), moneda y aviso de existencia baja.
- **Entrada:** artículo, cantidad, costo por unidad, transporte del lote y fecha. Calcula el total gastado y el costo real por unidad. Muestra quién registró cada artículo.
- **Salida:** porcentaje de ganancia, precio de venta y registro de ventas. Muestra quién hizo cada venta. Avisa si un precio deja pérdida.
- **Ganancias:** ganancia esperada y realizada por artículo y en total, y ventas por persona. Se puede copiar, imprimir o guardar como PDF, o descargar en CSV.
- **Historial:** cada movimiento con fecha, hora y persona. Se puede filtrar por persona, tipo o artículo. **Nadie puede editarlo ni borrarlo**, ni siquiera el administrador.
- **Nada se borra a escondidas:** borrar un artículo o anular una venta no los elimina; los marca y anota quién lo hizo.

## Cómo se calcula

| Concepto | Fórmula |
|---|---|
| Total gastado | cantidad × costo por unidad |
| Costo real por unidad | (total gastado + transporte) ÷ cantidad |
| Precio de venta | costo real × (1 + % de ganancia ÷ 100) |
| Ganancia por unidad | precio de venta − costo real |
| Ganancia esperada | ganancia por unidad × cantidad comprada |
| Ganancia realizada | suma de (precio cobrado − costo real) × unidades vendidas |

---

## Puesta en marcha (una sola vez, unos 15 minutos)

Los datos se guardan en **Firebase**, un servicio de Google. Para un negocio pequeño el plan gratuito (Spark) alcanza de sobra y no pide tarjeta.

### 1. Crear el proyecto de Firebase

1. Entra en <https://console.firebase.google.com> con tu cuenta de Google.
2. **Crear un proyecto** → ponle un nombre (por ejemplo `inventario-mi-negocio`) → puedes desactivar Google Analytics → **Crear proyecto**.

### 2. Activar las cuentas con correo y contraseña

1. Menú izquierdo: **Compilación → Authentication → Comenzar**.
2. Pestaña **Método de acceso** → **Correo electrónico/contraseña** → **Habilitar** → **Guardar**.
3. Para entrar también con Google: **Agregar proveedor nuevo** → **Google** → **Habilitar** → elige tu correo de asistencia → **Guardar**.

### 3. Crear la base de datos

1. Menú izquierdo: **Compilación → Firestore Database → Crear base de datos**.
2. Elige una ubicación cercana (por ejemplo `nam5 (United States)`) → **Comenzar en modo de producción** → **Crear**.
3. Ve a la pestaña **Reglas**, borra todo lo que aparece, pega **todo** el contenido del archivo [`firestore.rules`](firestore.rules) y pulsa **Publicar**.

> Las reglas son las que protegen los datos: sin ellas nadie puede entrar, y con ellas solo entran las cuentas aprobadas.

### 4. Conectar la app con tu proyecto

1. En la consola: ⚙ **Configuración del proyecto → General**. Abajo, en **Tus apps**, pulsa el ícono **`</>`** (Web).
2. Ponle un nombre (por ejemplo `Inventario web`) → **Registrar app**. No hace falta activar Firebase Hosting.
3. Aparece un bloque `const firebaseConfig = { ... }`. Copia esos valores en el archivo [`firebase-config.js`](firebase-config.js) de este repositorio, en lugar de los que dicen `PEGA_AQUI...` y `tu-proyecto`.
4. Guarda el cambio en GitHub (puedes editar el archivo directamente en la web de GitHub con el ícono del lápiz).

Estos valores no son secretos: cualquier app web de Firebase los muestra. La seguridad la dan las reglas del paso 3.

### 5. Publicar la app con GitHub Pages

1. En el repositorio de GitHub: **Settings → Pages**.
2. En *Build and deployment* elige **Deploy from a branch**, rama `main`, carpeta `/ (root)` → **Save**.
3. En un par de minutos la app queda en `https://<tu-usuario>.github.io/<repositorio>/`.

> GitHub Pages en un repositorio **privado** necesita un plan de pago de GitHub. Si tu plan es gratuito, haz el repositorio público. No hay riesgo, porque el código no tiene datos ni contraseñas; los datos del negocio viven en Firebase protegidos por las reglas.

### 6. Autorizar la dirección de la app en Firebase

1. En Firebase: **Authentication → Configuración → Dominios autorizados → Agregar dominio**.
2. Escribe `<tu-usuario>.github.io` → **Agregar**.

### 7. Crear las cuentas

1. Abre la app y pulsa **Crear cuenta**. **La primera cuenta queda como administrador**, así que créala tú primero.
2. Llena los **datos del negocio** que te pide la app.
3. Pide a las demás personas que creen su cuenta. Te aparecerán en **Usuarios** para que las apruebes.

### 8. Instalar en el celular y la computadora

- **Android (Chrome):** menú ⋮ → *Instalar app*, o el botón **Instalar app** de arriba.
- **iPhone (Safari):** botón Compartir → *Agregar a pantalla de inicio*.
- **Computadora (Chrome o Edge):** ícono de instalar en la barra de direcciones, o el botón **Instalar app**.

### Pasar los datos de la versión anterior

En la versión anterior (el artefacto de Claude) pulsa **Copiar datos para la app**. Luego, en esta app, como administrador: **Copias e informes → Pegar datos copiados → Importar desde el texto**.

---

## Para quien mantenga el código

| Archivo | Para qué sirve |
|---|---|
| `index.html` | Pantallas: entrar, cuenta pendiente, la app |
| `styles.css` | Diseño (claro y oscuro, celular y computadora, impresión) |
| `app.js` | Lógica: cuentas, tiempo real, cálculos, historial, usuarios |
| `firebase-config.js` | Datos del proyecto de Firebase |
| `firestore.rules` | Reglas de seguridad de la base de datos |
| `vendor/` | Librería de Firebase 13.4.0 incluida en el proyecto |
| `sw.js`, `manifest.webmanifest`, `icons/` | Instalación y uso sin internet |

Estructura de datos en Firestore:

| Colección | Contenido |
|---|---|
| `config/sistema` | Quién es el primer administrador |
| `config/negocio` | Nombre, propietarios, moneda, aviso de existencia |
| `usuarios/{uid}` | Nombre, correo, rol (`admin`/`usuario`), estado (`pendiente`/`activo`/`bloqueado`) |
| `items/{id}` | Artículos, con `creadoPor`, `modPor` y `borrado` |
| `ventas/{id}` | Ventas, con `por` y, si se anuló, `anuladaPor` |
| `historial/{id}` | Movimientos; solo se pueden crear, nunca editar ni borrar |

**Probar en tu computadora con el emulador de Firebase** (no toca los datos reales):

```bash
npm i -g firebase-tools
# en firebase-config.js usa un projectId que empiece por "demo-", p. ej. "demo-inventario"
firebase emulators:start --only auth,firestore --project demo-inventario
python3 -m http.server 8000   # en otra terminal; abre http://localhost:8000/?nosw
```

Cuando cambies `app.js`, `styles.css` o `index.html`, sube también el número de `CACHE` en `sw.js` para que los dispositivos reciban la versión nueva.
