/* Código de barras Code 128 (juego B) en SVG, sin librerías.
   Lo leen todos los lectores de códigos de barras comunes, de mano o de mostrador. */
const P = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 ' +
  '232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 ' +
  '313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 ' +
  '111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 ' +
  '114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' ');

/* Devuelve los anchos de barras y espacios (en módulos) del texto, con inicio, control y fin. */
export function code128(text) {
  const vals = [...String(text)].map(ch => {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error('Carácter no válido para el código de barras');
    return c - 32;
  });
  let sum = 104;
  vals.forEach((v, i) => { sum += v * (i + 1); });
  return [104, ...vals, sum % 103, 106].map(v => P[v]).join('');
}

/* SVG listo para pantalla o impresión. h: alto de las barras en módulos. */
export function barcodeSVG(text, { h = 40, quiet = 10 } = {}) {
  const widths = code128(text);
  let x = quiet, rects = '';
  [...widths].forEach((w, i) => {
    w = +w;
    if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${w}" height="${h}"/>`;
    x += w;
  });
  const W = x + quiet;
  return `<svg class="bc" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${h}" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="Código de barras ${text}"><rect width="${W}" height="${h}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}
