# Inventario y Ganancias

Aplicación web para controlar el inventario de un negocio pequeño. Se instala en el celular o en la computadora, funciona sin internet y guarda los datos en el propio dispositivo.

## Qué hace

- **Datos del negocio:** nombre, propietario(s), moneda y el número a partir del cual se avisa que la existencia está baja.
- **Entrada:** registra cada artículo con su cantidad, costo por unidad, transporte del lote y fecha. Calcula el total gastado y el costo real por unidad (compra + transporte).
- **Salida:** pones el porcentaje de ganancia de cada artículo y te da el precio de venta. Registra las ventas, que se descuentan de la existencia, y avisa si un precio cobrado deja pérdida.
- **Ganancias:** muestra la ganancia esperada y la ya realizada por artículo y en total, con gráfico de barras y tabla. El informe se puede copiar, imprimir o guardar como PDF, o descargar en CSV para Excel.
- **Copia de seguridad:** descarga todos los datos en un archivo `.json` y restáuralos en este u otro dispositivo.

## Cómo se calcula

| Concepto | Fórmula |
|---|---|
| Total gastado | cantidad × costo por unidad |
| Costo real por unidad | (total gastado + transporte) ÷ cantidad |
| Precio de venta | costo real × (1 + % de ganancia ÷ 100) |
| Ganancia por unidad | precio de venta − costo real |
| Ganancia esperada | ganancia por unidad × cantidad comprada |
| Ganancia realizada | suma de (precio cobrado − costo real) × unidades vendidas |

## Usarla

Abre la dirección publicada (GitHub Pages) en el navegador:

- **Android (Chrome):** menú ⋮ → *Instalar app* o *Agregar a pantalla principal*. También aparece el botón **Instalar app** arriba.
- **iPhone (Safari):** botón Compartir → *Agregar a pantalla de inicio*.
- **Computadora (Chrome o Edge):** ícono de instalar en la barra de direcciones, o el botón **Instalar app**.

> Los datos se guardan solo en el dispositivo y navegador donde se usa la app. Si borras los datos del navegador o cambias de teléfono, los pierdes, salvo que tengas una copia de seguridad. Descarga una copia con frecuencia.

## Publicar con GitHub Pages

1. En el repositorio: **Settings → Pages**.
2. En *Build and deployment* elige **Deploy from a branch**, rama `main`, carpeta `/ (root)` y guarda.
3. En un par de minutos la app queda en `https://<usuario>.github.io/<repositorio>/`.

## Probarla en tu computadora

```bash
python3 -m http.server 8000
# abre http://localhost:8000
```

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `index.html` | Estructura de la página |
| `styles.css` | Diseño (claro y oscuro, celular y computadora, impresión) |
| `app.js` | Lógica: cálculos, guardado, copias de seguridad |
| `sw.js` | Permite usar la app sin internet |
| `manifest.webmanifest`, `icons/` | Permiten instalarla como app |

Cuando cambies `app.js`, `styles.css` o `index.html`, sube también el número de `CACHE` en `sw.js` para que los dispositivos reciban la versión nueva.
