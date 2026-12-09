/* Lector de código de barras con la cámara del teléfono o de la computadora.
   Usa el lector que trae el navegador (BarcodeDetector) cuando existe; si no, carga ZXing
   (vendor/zxing.min.js, licencia MIT) solo la primera vez que hace falta.
   openScanner({ title, hint, continuous, onCode }) → onCode(código) devuelve
   { ok, msg } para mostrar el resultado; con continuous la cámara sigue abierta. */

const FORMATS = ['code_128', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_39', 'itf', 'qr_code'];
let zxingP = null;
function loadZXing() {
  if (window.ZXing) return Promise.resolve(window.ZXing);
  if (!zxingP) zxingP = new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = new URL('./vendor/zxing.min.js', import.meta.url).href;
    s.onload = () => (window.ZXing ? ok(window.ZXing) : bad(new Error('ZXing')));
    s.onerror = () => { zxingP = null; bad(new Error('No se pudo cargar el lector')); };
    document.head.appendChild(s);
  });
  return zxingP;
}

async function makeDecoder() {
  if ('BarcodeDetector' in window) {
    try {
      const sup = await window.BarcodeDetector.getSupportedFormats();
      const f = FORMATS.filter(x => sup.includes(x));
      if (f.includes('code_128')) {
        const d = new window.BarcodeDetector({ formats: f });
        return async src => { const r = await d.detect(src); return r.length ? r[0].rawValue : null; };
      }
    } catch (e) {}
  }
  const Z = await loadZXing();
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8,
    Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.ITF, Z.BarcodeFormat.QR_CODE]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  const reader = new Z.MultiFormatReader(); reader.setHints(hints);
  return async canvas => {
    try {
      const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
      return reader.decode(bmp).getText();
    } catch (e) { return null; } finally { reader.reset(); }
  };
}

export const cameraAvailable = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext;

let open = null;
export async function openScanner({ title = 'Escanear código de barras', hint = 'Apunta la cámara al código de barras', continuous = false, onCode }) {
  if (open) return;
  const ov = document.createElement('div');
  ov.className = 'camscan'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', title);
  ov.innerHTML = `<div class="camhead"><b>${title}</b><button type="button" class="camx">${continuous ? 'Listo' : 'Cerrar'}</button></div>
    <div class="camview"><video playsinline muted></video><div class="camframe"><i></i></div></div>
    <div class="cammsg" role="status">${hint}</div>
    <div class="camacts"><button type="button" class="ghost camtorch" hidden>Linterna</button></div>`;
  document.body.appendChild(ov); document.body.classList.add('camopen');
  const video = ov.querySelector('video'), msg = ov.querySelector('.cammsg'), frame = ov.querySelector('.camframe');
  const say = (t, cls) => { msg.textContent = t; msg.className = 'cammsg' + (cls ? ' ' + cls : ''); };
  let stream = null, alive = true, timer = 0, last = '', lastT = 0, busy = false, torch = false;
  const close = () => {
    if (!alive) return; alive = false; clearTimeout(timer);
    if (stream) stream.getTracks().forEach(t => t.stop());
    ov.remove(); document.body.classList.remove('camopen');
    removeEventListener('keydown', onKey, true); removeEventListener('hashchange', close);
    open = null;
  };
  const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  addEventListener('keydown', onKey, true); addEventListener('hashchange', close);
  ov.querySelector('.camx').onclick = close;
  open = { close };

  if (!cameraAvailable()) { say('Este navegador no permite usar la cámara aquí. Abre la app desde https://inventario-ganancias.web.app o desde la app instalada.', 'bad'); return; }
  let decode;
  try {
    [stream, decode] = await Promise.all([
      navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }),
      makeDecoder()
    ]);
  } catch (e) {
    if (stream) stream.getTracks().forEach(t => t.stop());
    const n = e && e.name;
    say(n === 'NotAllowedError' || n === 'SecurityError'
      ? 'No se dio permiso para usar la cámara. Toca el candado junto a la dirección (o los ajustes de la app) y permite la cámara.'
      : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No se encontró ninguna cámara en este equipo.'
      : n === 'NotReadableError' ? 'La cámara está ocupada por otra aplicación. Ciérrala e intenta de nuevo.'
      : 'No se pudo abrir la cámara: ' + ((e && e.message) || e), 'bad');
    return;
  }
  if (!alive) { stream.getTracks().forEach(t => t.stop()); return; }
  video.srcObject = stream;
  try { await video.play(); } catch (e) {}
  const track = stream.getVideoTracks()[0];
  try {
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    if (caps.torch) {
      const tb = ov.querySelector('.camtorch'); tb.hidden = false;
      tb.onclick = async () => { torch = !torch; try { await track.applyConstraints({ advanced: [{ torch }] }); tb.classList.toggle('on', torch); } catch (e) {} };
    }
    if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  } catch (e) {}

  // Se lee la franja central (donde está el recuadro): más rápido y con menos ruido
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
  const tick = async () => {
    if (!alive) return;
    if (!busy && video.readyState >= 2 && video.videoWidth) {
      busy = true;
      try {
        const vw = video.videoWidth, vh = video.videoHeight;
        const cw = Math.round(vw * 0.86), ch = Math.round(Math.min(vh * 0.5, cw * 0.6));
        cv.width = cw; cv.height = ch;
        ctx.drawImage(video, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, cw, ch);
        let code = await decode(cv);
        if (code) code = String(code).trim();
        const now = Date.now();
        if (code && alive && (code !== last || now - lastT > 1800)) {
          last = code; lastT = now;
          const r = (onCode && onCode(code)) || { ok: true, msg: code };
          frame.classList.remove('ok', 'bad'); void frame.offsetWidth; frame.classList.add(r.ok ? 'ok' : 'bad');
          say(r.msg || code, r.ok ? 'ok' : 'bad');
          if (navigator.vibrate) navigator.vibrate(r.ok ? 60 : [40, 60, 40]);
          if (r.ok && !continuous) { setTimeout(close, 350); busy = false; return; }
        } else if (code) lastT = now; // sigue apuntando al mismo código: no se repite
      } catch (e) {}
      busy = false;
    }
    timer = setTimeout(tick, 110);
  };
  tick();
}
