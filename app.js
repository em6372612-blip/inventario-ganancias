/* Inventario y Ganancias
   Datos en Firebase (Firestore) en tiempo real, con cuentas de usuario e historial. */
import { initializeApp } from './vendor/firebase-app.js';
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, signOut, updateProfile,
  GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult
} from './vendor/firebase-auth.js';
import {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, getDoc, onSnapshot, writeBatch, runTransaction, serverTimestamp, increment, query, orderBy, limit, where
} from './vendor/firebase-firestore.js';

/* La página (index.html) y este código deben ser de la misma publicación. Si no lo son
   (una copia vieja guardada en el teléfono), se borra la copia y se recarga, una sola vez. */
const APP_VER = 'dev';
{
  const pv = (document.querySelector('meta[name="app-version"]') || {}).content;
  if (pv !== APP_VER) {
    let tried = false; try { tried = sessionStorage.getItem('inventario-fix') === APP_VER; sessionStorage.setItem('inventario-fix', APP_VER); } catch (e) {}
    if (!tried && window.__appFix) { window.__appFix(); throw new Error('Versión mezclada: recargando'); }
  }
}
import { firebaseConfig } from './firebase-config.js';
import { barcodeSVG } from './barcode.js';
import { openScanner } from './scanner.js';

const $ = id => document.getElementById(id);
const nf = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const num = (v, min = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.max(min, n) : min; };
const round2 = n => Math.round(n * 100) / 100;
const SNAP = { serverTimestamps: 'estimate' };
/* Código del artículo: 1 → «001» */
const fc = it => it && it.cod ? String(it.cod).padStart(3, '0') : '';
const codTag = it => it && it.cod ? '<span class="cod">' + fc(it) + '</span> ' : '<span class="cod nocod" title="El código se asigna al conectarse">…</span> ';
const fdate = ts => { const d = ts && ts.toDate ? ts.toDate() : null; return d ? d.toLocaleString('es', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };

/* ---------- Pantallas ---------- */
const screens = ['scLoad', 'scSetup', 'scAuth', 'scWait', 'scApp'];
const show = id => screens.forEach(s => { $(s).hidden = s !== id; });

/* ---------- Estado ---------- */
let me = null;                  // perfil del usuario actual
let neg = { nombre: '', prop: '', moneda: '$', min: 5 };
let items = [];                 // artículos sin borrar
let allItems = new Map();       // todos, incluso borrados (para el historial de ventas)
let ventas = [];
let hist = [];
let users = [];
let ownerUid = null;              // dueño: el primer usuario; solo él nombra o quita administradores
let cierres = [];
let cajaMovs = [];                  // movimientos de caja chica sin cerrar
let editId = null;
let unsubs = [];
let registering = null;
const pend = { items: false, ventas: false, hist: false };
let fromCache = true;

const cur = () => neg.moneda || '$';
const m = v => (v < 0 ? '-' : '') + cur() + nf.format(Math.abs(v || 0));
const by = () => ({ uid: me.uid, nombre: me.nombre });
const firma = () => ({ modPor: by(), mod: serverTimestamp() });

const calc = it => {
  const compra = it.cant * it.costo, total = compra + (+it.tr || 0), unit = it.cant ? total / it.cant : 0;
  const precio = unit * (1 + (+it.margen || 0) / 100), gu = precio - unit;
  const vs = ventas.filter(v => v.item === it.id && !v.anulada);
  const vend = it.vendidos ?? vs.reduce((a, v) => a + v.cant, 0);
  const real = vs.reduce((a, v) => a + (v.precio - unit) * v.cant, 0);
  const ingreso = vs.reduce((a, v) => a + v.precio * v.cant, 0);
  return { compra, total, unit, precio, gu, vend, stock: it.cant - vend, esperada: gu * it.cant, real, ingreso };
};

/* ---------- Avisos ---------- */
function toast(msg, bad) {
  $('tMsg').textContent = msg;
  $('toast').style.background = bad ? 'var(--cr)' : '';
  $('toast').hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { $('toast').hidden = true; }, bad ? 8000 : 4000);
}
function ask(title, msg, ok = 'Confirmar') {
  return new Promise(res => {
    const d = $('dlg');
    $('dTitle').textContent = title; $('dMsg').textContent = msg; $('dOk').textContent = ok;
    d.returnValue = '';
    d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true });
    d.showModal();
  });
}
const errText = e => {
  const c = (e && e.code) || '';
  if (c.includes('permission-denied')) return 'No tienes permiso para hacer eso. Si te bloquearon o cambiaron tu cuenta, vuelve a entrar.';
  if (c.includes('unavailable')) return 'Sin conexión con el servidor. Se reintentará al reconectar.';
  return 'No se pudo guardar: ' + ((e && e.message) || 'error desconocido');
};
/* Guarda un lote de cambios. Con la caché local, la pantalla se actualiza enseguida
   y el envío al servidor ocurre en segundo plano (o al reconectar). */
function send(batch) {
  batch.commit().catch(e => toast(errText(e), true));
}
function log(batch, accion, detalle) {
  batch.set(doc(collection(db, 'historial')), { uid: me.uid, nombre: me.nombre, accion, detalle: String(detalle).slice(0, 500), fecha: serverTimestamp() });
}

/* ---------- Firebase ---------- */
let app, auth, db;
const configured = firebaseConfig && firebaseConfig.apiKey && !/PEGA|TU_/i.test(firebaseConfig.apiKey) && firebaseConfig.projectId;
if (!configured) {
  show('scSetup');
} else {
  // En Firebase Hosting (…web.app) el inicio de sesión con Google se hace desde la misma dirección: más fiable en móviles.
  const cfg = { ...firebaseConfig };
  if (/\.(web\.app|firebaseapp\.com)$/.test(location.hostname)) cfg.authDomain = location.hostname;
  app = initializeApp(cfg);
  auth = getAuth(app);
  const emu = String(firebaseConfig.projectId).startsWith('demo-');
  db = initializeFirestore(app, emu ? {} : { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  if (emu) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  onAuthStateChanged(auth, onUser);
  getRedirectResult(auth).catch(err => { show('scAuth'); authMsg(authErr(err)); });
}

/* ---------- Entrar / crear cuenta ---------- */
let mode = 'in';
function setMode(m2) {
  mode = m2;
  $('tabIn').setAttribute('aria-selected', String(m2 === 'in'));
  $('tabUp').setAttribute('aria-selected', String(m2 === 'up'));
  $('lNombre').hidden = m2 !== 'up';
  $('aPass').autocomplete = m2 === 'up' ? 'new-password' : 'current-password';
  $('aBtn').textContent = m2 === 'up' ? 'Crear cuenta' : 'Entrar';
  $('aForgot').hidden = m2 === 'up';
  authMsg('');
}
function authMsg(err, ok) {
  $('aErr').textContent = err || ''; $('aErr').hidden = !err;
  $('aOk').textContent = ok || ''; $('aOk').hidden = !ok;
}
const authErr = e => {
  const c = (e && e.code) || '';
  return ({
    'auth/invalid-email': 'El correo no es válido.',
    'auth/missing-password': 'Escribe la contraseña.',
    'auth/weak-password': 'La contraseña debe tener al menos 6 caracteres.',
    'auth/email-already-in-use': 'Ya existe una cuenta con ese correo. Usa «Entrar».',
    'auth/invalid-credential': 'Correo o contraseña incorrectos.',
    'auth/wrong-password': 'Correo o contraseña incorrectos.',
    'auth/user-not-found': 'No hay una cuenta con ese correo.',
    'auth/too-many-requests': 'Demasiados intentos. Espera unos minutos.',
    'auth/network-request-failed': 'Sin conexión a internet.',
    'auth/operation-not-allowed': 'Este método de acceso no está activado en Firebase.',
    'auth/unauthorized-domain': 'Esta dirección no está autorizada en Firebase (Authentication → Configuración → Dominios autorizados).',
    'auth/account-exists-with-different-credential': 'Ya existe una cuenta con ese correo. Entra con correo y contraseña.'
  })[c] || ('No se pudo completar: ' + ((e && e.message) || c));
};
$('tabIn').onclick = () => setMode('in');
$('tabUp').onclick = () => setMode('up');
$('fAuth').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('aEmail').value.trim(), pass = $('aPass').value, nombre = $('aNombre').value.trim();
  if (mode === 'up' && !nombre) { authMsg('Escribe tu nombre: así aparecerás en el historial.'); return; }
  if (!email) { authMsg('Escribe tu correo.'); return; }
  if (pass.length < 6) { authMsg('La contraseña debe tener al menos 6 caracteres.'); return; }
  $('aBtn').disabled = true; authMsg('');
  try {
    if (mode === 'up') {
      registering = nombre;
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, { displayName: nombre }).catch(() => {});
      await createProfile(cred.user, nombre);
    } else {
      await signInWithEmailAndPassword(auth, email, pass);
    }
  } catch (err) {
    authMsg(authErr(err));
  } finally {
    registering = null; $('aBtn').disabled = false;
  }
});
$('aGoogle').onclick = async () => {
  authMsg(''); $('aGoogle').disabled = true;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    const c = (err && err.code) || '';
    if (c === 'auth/popup-blocked' || c === 'auth/operation-not-supported-in-this-environment') {
      try { await signInWithRedirect(auth, provider); } catch (e2) { authMsg(authErr(e2)); }
    } else if (c !== 'auth/popup-closed-by-user' && c !== 'auth/cancelled-popup-request') {
      authMsg(authErr(err));
    }
  } finally { $('aGoogle').disabled = false; }
};
$('aForgot').onclick = async () => {
  const email = $('aEmail').value.trim();
  if (!email) { authMsg('Escribe tu correo arriba y vuelve a tocar «Olvidé mi contraseña».'); return; }
  try { await sendPasswordResetEmail(auth, email); authMsg('', 'Te enviamos un correo para cambiar la contraseña.'); }
  catch (err) { authMsg(authErr(err)); }
};

/* El primer usuario crea el sistema y queda como administrador; los demás quedan pendientes. */
async function createProfile(user, nombre) {
  const sis = await getDoc(doc(db, 'config', 'sistema'));
  const b = writeBatch(db);
  const base = { nombre: nombre.slice(0, 60), email: user.email, creado: serverTimestamp() };
  if (!sis.exists()) {
    b.set(doc(db, 'config', 'sistema'), { admin: user.uid, creado: serverTimestamp() });
    b.set(doc(db, 'usuarios', user.uid), { ...base, rol: 'admin', estado: 'activo' });
  } else {
    b.set(doc(db, 'usuarios', user.uid), { ...base, rol: 'usuario', estado: 'pendiente' });
  }
  await b.commit();
}

function stopAll() { clearTimeout(retryT); unsubs.forEach(u => { try { u(); } catch (e) {} }); unsubs = []; }

let profUnsub = null;
let retries = 0, retryT = null;
function onUser(user) {
  stopAll();
  if (profUnsub) { profUnsub(); profUnsub = null; }
  me = null;
  if (!user) { show('scAuth'); return; }
  $('loadMsg').textContent = 'Abriendo tu cuenta…';
  show('scLoad');
  let fixing = false;
  profUnsub = onSnapshot(doc(db, 'usuarios', user.uid), async snap => {
    if (!snap.exists()) {
      if (registering || fixing) return;
      // Cuenta sin perfil (p. ej. se cortó el registro): completarlo
      fixing = true;
      try { await createProfile(user, user.displayName || user.email.split('@')[0]); }
      catch (e) { $('loadMsg').textContent = 'No se pudo preparar tu cuenta. ' + errText(e); }
      return;
    }
    // Esperar a que el servidor confirme el perfil antes de pedir datos
    if (snap.metadata.hasPendingWrites) return;
    const p = snap.data(SNAP);
    const was = me && me.estado, wasRol = me && me.rol;
    me = { uid: user.uid, email: user.email, ...p };
    if (p.estado === 'activo') {
      if (was !== 'activo' || wasRol !== p.rol) startApp(); else renderMe();
    } else {
      stopAll();
      $('wTitle').textContent = p.estado === 'bloqueado' ? 'Tu cuenta está bloqueada' : 'Tu cuenta espera aprobación';
      $('wMsg').textContent = p.estado === 'bloqueado'
        ? 'El administrador del negocio bloqueó esta cuenta. Habla con el administrador si crees que es un error.'
        : 'El administrador del negocio tiene que aprobar tu cuenta. Esta pantalla se abrirá sola en cuanto lo haga.';
      $('wWho').textContent = 'Cuenta: ' + p.nombre + ' (' + user.email + ')';
      show('scWait');
    }
  }, e => { $('loadMsg').textContent = errText(e); });
}
$('wOut').onclick = () => signOut(auth);
$('bOut').onclick = () => signOut(auth);

/* ---------- Escuchar datos en tiempo real ---------- */
function startApp() {
  stopAll();
  show('scApp');
  renderMe();
  resetForm();
  $('cFecha').value = today();
  route();
  const opts = { includeMetadataChanges: true };
  const onErr = e => {
    if (String(e.code).includes('permission-denied')) {
      // Puede pasar justo después de aprobar la cuenta: reintentar unas veces
      if (me && me.estado === 'activo' && retries < 5) { retries++; clearTimeout(retryT); retryT = setTimeout(startApp, 1500 * retries); }
      return;
    }
    toast(errText(e), true);
  };
  const ok = () => { retries = 0; };
  const meta = (k, s) => { ok(); pend[k] = s.metadata.hasPendingWrites; fromCache = s.metadata.fromCache; syncUI(); };

  unsubs.push(onSnapshot(doc(db, 'config', 'sistema'), s => { ownerUid = s.exists() ? s.data().admin : null; renderMe(); renderUsers(); }, onErr));

  unsubs.push(onSnapshot(doc(db, 'config', 'negocio'), s => {
    ok();
    neg = { nombre: '', prop: '', moneda: '$', min: 5, ...(s.exists() ? s.data(SNAP) : {}) };
    render();
    if (!neg.nombre && me.rol === 'admin' && $('fBiz').hidden) openBiz(true);
  }, onErr));

  unsubs.push(onSnapshot(collection(db, 'items'), opts, s => {
    meta('items', s);
    allItems = new Map();
    s.docs.forEach(d => allItems.set(d.id, { id: d.id, ...d.data(SNAP) }));
    items = [...allItems.values()].filter(x => !x.borrado)
      .sort((a, b) => ((b.creado && b.creado.toMillis()) || 0) - ((a.creado && a.creado.toMillis()) || 0));
    if (editId && !allItems.get(editId)) resetForm();
    render();
    if (!s.metadata.fromCache) asignarCodigos();
  }, onErr));

  unsubs.push(onSnapshot(collection(db, 'ventas'), opts, s => {
    meta('ventas', s);
    ventas = s.docs.map(d => ({ id: d.id, ...d.data(SNAP) }))
      .sort((a, b) => ((b.creado && b.creado.toMillis()) || 0) - ((a.creado && a.creado.toMillis()) || 0));
    render();
  }, onErr));

  const esAdmin = me.rol === 'admin';
  if (esAdmin) unsubs.push(onSnapshot(query(collection(db, 'historial'), orderBy('fecha', 'desc'), limit(500)), opts, s => {
    meta('hist', s);
    hist = s.docs.map(d => ({ id: d.id, ...d.data(SNAP) }));
    renderHist();
  }, onErr));

  unsubs.push(onSnapshot(query(collection(db, 'caja'), where('cerrado', '==', false)), opts, s => {
    meta('caja', s);
    cajaMovs = s.docs.map(d => ({ id: d.id, ...d.data(SNAP) }))
      .sort((a, b) => ((a.creado && a.creado.toMillis()) || 0) - ((b.creado && b.creado.toMillis()) || 0));
    renderCierre();
  }, onErr));

  unsubs.push(onSnapshot(query(collection(db, 'cierres'), orderBy('creado', 'desc'), limit(200)), s => {
    ok();
    cierres = s.docs.map(d => ({ id: d.id, ...d.data(SNAP) }));
    renderCierre();
  }, onErr));

  if (esAdmin) unsubs.push(onSnapshot(collection(db, 'usuarios'), s => {
    users = s.docs.map(d => ({ uid: d.id, ...d.data(SNAP) }));
    renderUsers(); renderHistPeople();
  }, onErr));
}
/* Da su código (1, 2, 3…) a los artículos que aún no lo tienen, en el orden en que entraron.
   Usa un contador en el servidor dentro de una transacción, así dos personas nunca reciben el mismo código.
   Si se agregó un artículo sin internet, recibe su código al volver la conexión. */
let asignando = false;
async function asignarCodigos() {
  if (asignando || !me || me.estado !== 'activo' || !navigator.onLine) return;
  const sin = items.filter(it => !it.cod)
    .sort((a, b) => ((a.creado && a.creado.toMillis()) || 0) - ((b.creado && b.creado.toMillis()) || 0)).slice(0, 200);
  if (!sin.length) return;
  asignando = true;
  try {
    await runTransaction(db, async tx => {
      const cref = doc(db, 'config', 'contador');
      const refs = sin.map(it => doc(db, 'items', it.id));
      const cs = await tx.get(cref);
      const snaps = await Promise.all(refs.map(r => tx.get(r)));
      let n = cs.exists() ? cs.data().ultimo : 0;
      const start = n;
      snaps.forEach((sn, i) => {
        const d = sn.exists() ? sn.data() : null;
        if (d && !d.cod && !d.borrado) { n++; tx.update(refs[i], { cod: n }); }
      });
      if (n > start) tx.set(cref, { ultimo: n });
    });
  } catch (e) { console.warn('No se pudieron asignar los códigos todavía', e); }
  finally { asignando = false; }
}
addEventListener('online', () => setTimeout(asignarCodigos, 1500));

function syncUI() {
  const el = $('sync'), anyPend = pend.items || pend.ventas || pend.hist;
  const off = !navigator.onLine;
  el.classList.toggle('off', off);
  el.classList.toggle('pend', !off && anyPend);
  $('syncT').textContent = off ? 'Sin conexión: los cambios se enviarán al reconectar'
    : anyPend ? 'Enviando cambios…'
    : fromCache ? 'Conectando…' : 'En línea · sincronizado';
}
addEventListener('online', syncUI);
addEventListener('offline', syncUI);

function renderMe() {
  document.body.classList.toggle('isadmin', me.rol === 'admin');
  $('who').textContent = me.nombre + (me.uid === ownerUid ? ' · dueño' : me.rol === 'admin' ? ' · administrador' : ' · vendedor');
  document.body.classList.toggle('isowner', !!me.uid && me.uid === ownerUid);
  route();
}

/* ---------- Entrada ---------- */
const fv = () => ({
  nom: $('iNom').value.trim().slice(0, 80),
  cant: Math.floor(num($('iCant').value)),
  costo: round2(num($('iCosto').value)),
  tr: round2(num($('iTr').value)),
  margen: round2(num($('iMargen').value)),
  barras: $('iBar').value.trim().slice(0, 40),
  fecha: $('iFecha').value || today()
});
function live() {
  const v = fv(), compra = v.cant * v.costo, total = compra + v.tr, unit = v.cant ? total / v.cant : 0;
  $('rCalc').textContent = v.cant + ' × ' + m(v.costo);
  $('rCompra').textContent = m(compra); $('rTot').textContent = m(compra);
  $('rTr').textContent = m(v.tr); $('rAll').textContent = m(total); $('rUnit').textContent = m(unit);
  const precio = unit * (1 + v.margen / 100);
  $('rPrecio').textContent = m(precio); $('rGu').textContent = m(precio - unit);
  $('rMg').textContent = nf.format(v.margen) + '%';
}
['iCant', 'iCosto', 'iTr', 'iMargen'].forEach(i => $(i).addEventListener('input', live));
function inErr(t) { $('inErr').textContent = t || ''; $('inErr').hidden = !t; }
function resetForm() {
  $('fIn').reset(); $('iTr').value = 0; $('iFecha').value = today();
  editId = null; inErr('');
  $('fTitle').textContent = 'Nuevo artículo';
  $('bSave').textContent = 'Agregar al inventario';
  $('bCancel').hidden = true;
  live();
}
$('bCancel').onclick = resetForm;
$('fIn').addEventListener('submit', e => {
  e.preventDefault();
  const v = fv();
  if (!v.nom) { inErr('Escribe el nombre del artículo.'); $('iNom').focus(); return; }
  if (v.cant < 1) { inErr('La cantidad debe ser 1 o más.'); $('iCant').focus(); return; }
  if ($('iCosto').value === '') { inErr('Escribe el costo por unidad.'); $('iCosto').focus(); return; }
  if ($('iMargen').value === '') { inErr('Escribe el porcentaje de ganancia que esperas de este artículo.'); $('iMargen').focus(); return; }
  const dupB = v.barras && items.find(x => x.barras === v.barras && x.id !== editId);
  if (dupB) { inErr('Ese código de barras ya es de «' + dupB.nom + '» (' + fc(dupB) + ').'); $('iBar').focus(); return; }
  const b = writeBatch(db);
  if (editId) {
    const it = allItems.get(editId);
    if (!it || it.borrado) { inErr('Este artículo ya no existe: otra persona lo borró.'); return; }
    if (v.cant < (it.vendidos || 0)) { inErr('Ya se vendieron ' + it.vendidos + ' unidades de este artículo; la cantidad no puede ser menor.'); return; }
    const ch = [];
    if (v.nom !== it.nom) ch.push('nombre «' + it.nom + '» → «' + v.nom + '»');
    if (v.cant !== it.cant) ch.push('cantidad ' + it.cant + ' → ' + v.cant);
    if (v.costo !== it.costo) ch.push('costo ' + m(it.costo) + ' → ' + m(v.costo));
    if (v.tr !== it.tr) ch.push('transporte ' + m(it.tr) + ' → ' + m(v.tr));
    if (v.barras !== (it.barras || '')) ch.push('código de barras ' + (it.barras || '(ninguno)') + ' → ' + (v.barras || '(ninguno)'));
    if (v.fecha !== it.fecha) ch.push('fecha ' + it.fecha + ' → ' + v.fecha);
    if (v.margen !== it.margen) ch.push('ganancia ' + nf.format(it.margen) + '% → ' + nf.format(v.margen) + '%');
    if (!ch.length) { resetForm(); return; }
    b.update(doc(db, 'items', editId), { ...v, ...firma() });
    log(b, 'edicion', 'Editó ' + (it.cod ? fc(it) + ' ' : '') + '«' + v.nom + '»: ' + ch.join(', '));
    toast('Cambios guardados');
  } else {
    b.set(doc(collection(db, 'items')), { ...v, vendidos: 0, borrado: false, creadoPor: by(), creado: serverTimestamp(), ...firma() });
    log(b, 'entrada', 'Agregó «' + v.nom + '»: ' + v.cant + ' × ' + m(v.costo) + ' + transporte ' + m(v.tr) + ' = ' + m(v.cant * v.costo + v.tr) + ', ganancia esperada ' + nf.format(v.margen) + '%');
    toast('Artículo agregado: su código aparece en la tabla');
  }
  send(b);
  resetForm();
});

const match = (it, q) => { q = (q || '').toLowerCase().trim(); if (!q) return true; if (/^\d+$/.test(q) && it.cod === +q) return true; return it.nom.toLowerCase().includes(q); };

function renderIn() {
  if (!items.length) { $('tIn').innerHTML = '<div class="empty">Aún no hay artículos. Agrega el primero con el formulario.</div>'; return; }
  const q = $('qIn').value, list = items.filter(it => match(it, q));
  if (!list.length) { $('tIn').innerHTML = '<div class="empty">Ningún artículo coincide con la búsqueda.</div>'; return; }
  const T = { compra: 0, tr: 0, total: 0, cant: 0, vend: 0 };
  const rows = list.map(it => {
    const c = calc(it); T.compra += c.compra; T.tr += +it.tr || 0; T.total += c.total; T.cant += it.cant; T.vend += c.vend;
    const who = it.creadoPor ? 'Registró ' + it.creadoPor.nombre : '';
    const mod = it.modPor && it.creadoPor && it.modPor.uid !== it.creadoPor.uid ? ' · último cambio ' + it.modPor.nombre : '';
    return `<tr><td>${codTag(it)}${esc(it.nom)}<br><span class="by">${esc(it.fecha)} · ${esc(who + mod)}</span></td><td class="n">${it.cant}</td><td class="n">${c.vend}</td><td class="n"><span class="stk${c.stock <= (+neg.min || 0) ? ' low' : ''}">${c.stock}</span>${stTag(c.stock)}</td><td class="n">${m(it.costo)}</td><td class="n">${m(c.compra)}</td><td class="n">${m(it.tr)}</td><td class="n">${m(c.unit)}</td><td class="n"><button class="sm ghost" data-ed="${esc(it.id)}">Editar</button> <button class="sm del" data-rm="${esc(it.id)}">Borrar</button></td></tr>`;
  }).join('');
  $('tIn').innerHTML = `<div class="scroll"><table class="stack"><thead><tr><th>Artículo</th><th class="n">Comprados</th><th class="n">Vendidos</th><th class="n">Existencia</th><th class="n">Costo unidad</th><th class="n">Total gastado</th><th class="n">Transporte</th><th class="n">Costo real unidad</th><th class="n"></th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>Totales${q ? ' (filtrados)' : ''}</td><td class="n">${T.cant}</td><td class="n">${T.vend}</td><td class="n">${T.cant - T.vend}</td><td></td><td class="n">${m(T.compra)}</td><td class="n">${m(T.tr)}</td><td class="n">${m(T.total)}</td><td></td></tr></tfoot></table></div>`;
}
$('qIn').addEventListener('input', renderIn);
$('tIn').addEventListener('click', async e => {
  const ed = e.target.dataset.ed, rm = e.target.dataset.rm;
  if (ed) {
    const it = allItems.get(ed); if (!it) return;
    editId = ed; inErr('');
    $('iNom').value = it.nom; $('iCant').value = it.cant; $('iCosto').value = it.costo; $('iTr').value = it.tr; $('iFecha').value = it.fecha; $('iMargen').value = it.margen; $('iBar').value = it.barras || '';
    $('fTitle').textContent = 'Editando: ' + (it.cod ? fc(it) + ' · ' : '') + it.nom;
    $('bSave').textContent = 'Guardar cambios';
    $('bCancel').hidden = false;
    live();
    $('fIn').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (rm) {
    const it = allItems.get(rm); if (!it) return;
    const c = calc(it);
    const ok = await ask('¿Borrar «' + it.nom + '»?', 'Saldrá del inventario y de los informes' + (c.vend ? ', junto con sus ' + c.vend + ' unidades vendidas' : '') + '. Quedará anotado en el historial que lo borraste.', 'Borrar');
    if (!ok) return;
    const b = writeBatch(db);
    b.update(doc(db, 'items', rm), { borrado: true, ...firma() });
    log(b, 'borrado', 'Borró «' + it.nom + '» (' + it.cant + ' comprados, ' + c.vend + ' vendidos, costo total ' + m(c.total) + ')');
    send(b);
    if (editId === rm) resetForm();
    toast('Se borró «' + it.nom + '»');
  }
});

/* ---------- Salida ---------- */
function renderOut() {
  renderCart(); renderLabList();
  const q = $('qOut').value, list = items.filter(it => match(it, q));
  const focusId = document.activeElement && document.activeElement.closest && document.activeElement.closest('.card') ? document.activeElement.closest('.card').dataset.id : null;
  if (!focusId) {
    if (!items.length) $('cards').innerHTML = '<div class="empty">Agrega artículos en Entrada para ponerles precio de venta.</div>';
    else if (!list.length) $('cards').innerHTML = '<div class="empty">Ningún artículo coincide con la búsqueda.</div>';
    else $('cards').innerHTML = list.map(cardHTML).join('');
  } else {
    outDirty = true;
    // alguien escribe en una tarjeta: actualizar solo los textos, sin rehacer los campos
    list.forEach(it => {
      const card = $('cards').querySelector('.card[data-id="' + CSS.escape(it.id) + '"]');
      if (!card) return;
      const c = calc(it);
      card.querySelector('.meta').innerHTML = metaHTML(it, c);
      if (it.id !== focusId) { card.outerHTML = cardHTML(it); }
    });
  }

  if (!ventas.length) { $('tVen').innerHTML = '<div class="empty">Todavía no hay ventas registradas.</div>'; return; }
  const rows = ventas.slice(0, 300).map(v => {
    const it = allItems.get(v.item);
    const unit = it ? calc(it).unit : (v.costoUnit || 0);
    const g = (v.precio - unit) * v.cant;
    const nom = it ? it.nom : v.itemNom;
    const st = v.anulada ? '<span class="by">Anulada por ' + esc(v.anuladaPor && v.anuladaPor.nombre) + '</span>'
      : v.cerrada ? '<span class="by">Día cerrado</span>'
      : (it && !it.borrado ? `<button class="sm del" data-rv="${esc(v.id)}">Anular</button>` : '<span class="by">Artículo borrado</span>');
    return `<tr class="${v.anulada ? 'void' : ''}"><td>${esc(v.fecha)}<br><span class="by">${esc(fdate(v.creado))}${v.ticket ? ' · ticket ' + esc(v.ticket) : ''}</span></td><td>${esc(nom)}</td><td>${esc(v.por && v.por.nombre)}</td><td class="n">${v.cant}</td><td class="n">${m(v.precio)}</td><td class="n">${m(v.precio * v.cant)}</td><td class="n nv ${g < 0 ? 'neg' : 'pos'}">${m(g)}</td><td class="n">${st}</td></tr>`;
  }).join('');
  $('tVen').innerHTML = `<div class="scroll"><table class="stack"><thead><tr><th>Fecha</th><th>Artículo</th><th>Vendió</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Ingreso</th><th class="n nv">Ganancia</th><th class="n"></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
const metaHTML = (it, c) => `<span class="nv">Costo real ${m(c.unit)} por unidad · </span>existencia ${c.stock} de ${it.cant}${stTag(c.stock)}`;
function cardHTML(it) {
  const c = calc(it), id = esc(it.id);
  return `<div class="card" data-id="${id}"><h3>${codTag(it)}${esc(it.nom)}</h3><div class="meta">${metaHTML(it, c)}</div>
  <label for="mg-${id}" class="nv">Porcentaje de ganancia</label>
  <div class="mg nv"><input type="range" min="0" max="200" step="1" value="${Math.min(200, +it.margen || 0)}" data-mr aria-label="Porcentaje de ganancia"><input type="number" id="mg-${id}" min="0" step="0.5" value="${+it.margen || 0}" data-mn inputmode="decimal"></div>
  <div class="price"><span>Precio de venta<br><small style="color:var(--mut)" class="nv" data-gu>Ganas ${m(c.gu)} por unidad</small></span><b data-p>${m(c.precio)}</b></div>
  <div class="sale"><label>Cantidad vendida<input type="number" min="1" step="1" max="${Math.max(0, c.stock)}" value="1" data-sc inputmode="numeric"></label><label>Precio cobrado (${esc(cur())})<input type="number" min="0" step="0.01" value="${c.precio.toFixed(2)}" data-sp inputmode="decimal"></label><button class="sm" data-sell ${c.stock < 1 ? 'disabled' : ''}>Registrar venta</button></div>
  <div class="warn" data-w hidden></div></div>`;
}
$('qOut').addEventListener('input', renderOut);
let outDirty = false;
$('cards').addEventListener('focusout', () => setTimeout(() => { if (outDirty && !$('cards').contains(document.activeElement)) { outDirty = false; renderOut(); } }, 0));
function cardWarn(card, t) { const w = card.querySelector('[data-w]'); w.textContent = t || ''; w.hidden = !t; }
function previewMargin(card, val, from) {
  const it = allItems.get(card.dataset.id); if (!it) return;
  const c = calc({ ...it, margen: num(val) });
  if (from !== 'r') card.querySelector('[data-mr]').value = Math.min(200, num(val));
  if (from !== 'n') card.querySelector('[data-mn]').value = num(val);
  card.querySelector('[data-p]').textContent = m(c.precio);
  card.querySelector('[data-gu]').textContent = 'Ganas ' + m(c.gu) + ' por unidad';
  card.querySelector('[data-sp]').value = c.precio.toFixed(2);
  cardWarn(card, '');
}
function saveMargin(card, val) {
  const it = allItems.get(card.dataset.id); if (!it) return;
  const nv = round2(num(val));
  if (nv === it.margen) return;
  const before = calc(it), after = calc({ ...it, margen: nv });
  const b = writeBatch(db);
  b.update(doc(db, 'items', it.id), { margen: nv, ...firma() });
  log(b, 'precio', 'Cambió el margen de «' + it.nom + '» de ' + nf.format(it.margen) + '% a ' + nf.format(nv) + '% (precio ' + m(before.precio) + ' → ' + m(after.precio) + ')');
  send(b);
}
$('cards').addEventListener('input', e => {
  const card = e.target.closest('.card'); if (!card) return;
  if (e.target.matches('[data-mr]')) previewMargin(card, e.target.value, 'r');
  if (e.target.matches('[data-mn]')) previewMargin(card, e.target.value, 'n');
  if (e.target.matches('[data-sp]')) {
    const it = allItems.get(card.dataset.id);
    if (it) cardWarn(card, +e.target.value < calc(it).unit ? 'Ese precio está por debajo del costo real: venderías con pérdida.' : '');
  }
});
$('cards').addEventListener('change', e => {
  const card = e.target.closest('.card'); if (!card) return;
  if (e.target.matches('[data-mr],[data-mn]')) saveMargin(card, e.target.value);
});
/* Registra una venta: descuenta la existencia y anota quién la hizo. Devuelve un error o nada. */
function vender(it, q, p) {
  const c = calc(it);
  if (q < 1) return 'La cantidad vendida debe ser 1 o más.';
  if (c.stock < 1) return '«' + it.nom + '» está agotado.';
  if (q > c.stock) return 'Solo quedan ' + c.stock + ' en existencia de «' + it.nom + '».';
  const b = writeBatch(db);
  b.set(doc(collection(db, 'ventas')), { item: it.id, itemNom: it.nom, cant: q, precio: p, costoUnit: round2(c.unit), fecha: today(), anulada: false, por: by(), creado: serverTimestamp() });
  b.update(doc(db, 'items', it.id), { vendidos: increment(q), ...firma() });
  log(b, 'venta', 'Vendió ' + q + ' × ' + (it.cod ? fc(it) + ' ' : '') + '«' + it.nom + '» a ' + m(p) + ' = ' + m(q * p) + ' (ganancia ' + m((p - c.unit) * q) + ')');
  send(b);
  const left = c.stock - q;
  toast('Venta registrada: ' + q + ' × ' + it.nom + ' · ' + (left > 0 ? 'quedan ' + left + ' en existencia' : 'se agotó'));
  return '';
}
$('cards').addEventListener('click', e => {
  if (!e.target.matches('[data-sell]')) return;
  const card = e.target.closest('.card'), it = allItems.get(card.dataset.id); if (!it) return;
  const q = Math.floor(num(card.querySelector('[data-sc]').value));
  const p = round2(num(card.querySelector('[data-sp]').value));
  const err = vender(it, q, p);
  if (err) { cardWarn(card, err); if (q > calc(it).stock) card.querySelector('[data-sc]').value = Math.max(1, calc(it).stock); return; }
  e.target.blur();
});

/* ---------- Venta en curso (carrito) ----------
   Se agregan los artículos por código (escrito o leído con el lector de código de barras) y al
   final se cobra: todas las líneas se registran juntas, con un mismo número de ticket. */
const CART_KEY = 'inventario-carrito';
let cart = [];
try { cart = JSON.parse(localStorage.getItem(CART_KEY) || '[]').filter(l => l && l.id && l.q > 0); } catch (e) { cart = []; }
const saveCart = () => { try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch (e) {} };
const qsErr = t => { $('qsErr').textContent = t || ''; $('qsErr').hidden = !t; };
const qsInfo = (h, cls) => { $('qsInfo').innerHTML = h || ''; $('qsInfo').className = 'qsinfo' + (cls ? ' ' + cls : ''); };
const findBar = raw => { const r = String(raw || '').trim(); return r ? items.find(it => it.barras && it.barras === r) || null : null; };
const findCod = raw => {
  const b = findBar(raw); if (b) return b;
  const d = String(raw).replace(/\D/g, ''); return d && d.length <= 6 ? items.find(it => it.cod === +d) || null : null;
};
/* Búsqueda por nombre (sin importar tildes ni mayúsculas): «platano» encuentra «Plátanos verdes» */
const norm = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const isCode = raw => /^\s*\d+\s*$/.test(raw);
function findNom(raw) {
  const ws = norm(raw).split(/\s+/).filter(Boolean); if (!ws.length) return [];
  return items.filter(it => { const n = norm(it.nom) + ' ' + fc(it); return ws.every(w => n.includes(w)); })
    .sort((a, b) => (norm(b.nom).startsWith(ws[0]) - norm(a.nom).startsWith(ws[0])) || a.nom.localeCompare(b.nom, 'es'));
}
function addToCart(raw, q) {
  raw = String(raw || '').trim(); qsErr('');
  if (!raw) return false;
  const byBar = findBar(raw);
  if (byBar) return addItem(byBar, q);
  if (!isCode(raw)) {
    const l = findNom(raw);
    if (l.length === 1) return addItem(l[0], q);
    qsInfo(l.length ? 'Hay ' + l.length + ' artículos que coinciden con <b>' + esc(raw) + '</b>: elige uno de la lista.' : 'No hay ningún artículo que se llame <b>' + esc(raw) + '</b>.', 'bad');
    if (!l.length) beep(false); else showList();
    return false;
  }
  const it = findCod(raw);
  if (!it) { qsInfo('No hay ningún artículo con el código <b>' + esc(raw) + '</b>.', 'bad'); beep(false); return false; }
  return addItem(it, q);
}
function addItem(it, q) {
  qsErr('');
  const c = calc(it), line = cart.find(l => l.id === it.id), ya = line ? line.q : 0;
  if (c.stock - ya < 1) { qsInfo(codTag(it) + '<b>' + esc(it.nom) + '</b>: ' + (c.stock < 1 ? 'está agotado.' : 'ya agregaste todo lo que hay en existencia (' + c.stock + ').'), 'bad'); beep(false); return false; }
  const add = Math.min(q, c.stock - ya);
  if (line) line.q += add; else cart.push({ id: it.id, q: add, p: round2(c.precio) });
  saveCart(); renderCart();
  qsInfo('Agregado: ' + codTag(it) + '<b>' + esc(it.nom) + '</b> × ' + add + ' · quedan ' + (c.stock - ya - add) + ' en existencia', 'ok');
  if (add < q) qsErr('Solo había ' + (c.stock - ya) + ' en existencia: se agregaron ' + add + '.');
  beep(true);
  return true;
}
function renderCart() {
  const adm = me && me.rol === 'admin';
  cart = cart.filter(l => allItems.has(l.id) && !allItems.get(l.id).borrado || !items.length);
  if (!cart.length) {
    $('cart').innerHTML = '<div class="empty cartempty">No hay artículos en esta venta todavía.</div>';
    $('cartFoot').hidden = true; return;
  }
  let tot = 0, uds = 0;
  const rows = cart.map((l, i) => {
    const it = allItems.get(l.id); if (!it) return '';
    const c = calc(it), over = l.q > c.stock, low = adm && l.p < c.unit;
    tot += l.q * l.p; uds += l.q;
    return `<tr class="${over ? 'bad' : ''}"><td>${codTag(it)}${esc(it.nom)}${over ? '<br><span class="tag">Solo hay ' + c.stock + '</span>' : ''}${low ? '<br><span class="tag">Por debajo del costo</span>' : ''}</td>
      <td class="n"><div class="qty"><button type="button" class="sm ghost" data-cm="${i}" aria-label="Uno menos de ${esc(it.nom)}" ${l.q <= 1 ? 'disabled' : ''}>−</button><input type="number" min="1" step="1" value="${l.q}" data-ci="${i}" data-cf="q" aria-label="Cantidad de ${esc(it.nom)}" inputmode="numeric"><button type="button" class="sm ghost" data-cp="${i}" aria-label="Uno más de ${esc(it.nom)}" ${l.q >= c.stock ? 'disabled' : ''}>+</button></div></td>
      <td class="n"><input type="number" min="0" step="0.01" value="${l.p.toFixed(2)}" data-ci="${i}" data-cf="p" aria-label="Precio de ${esc(it.nom)}" inputmode="decimal"></td>
      <td class="n"><b>${m(l.q * l.p)}</b></td><td class="n"><button type="button" class="sm ghost del" data-cx="${i}" aria-label="Quitar ${esc(it.nom)}">Quitar</button></td></tr>`;
  }).join('');
  if (!document.activeElement || !document.activeElement.dataset || document.activeElement.dataset.ci === undefined)
    $('cart').innerHTML = `<div class="scroll"><table class="stack carttab"><thead><tr><th>Artículo</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Importe</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  $('cartN').textContent = pl(cart.length, 'artículo') + ' · ' + pl(uds, 'unidad', 'unidades');
  $('cartTot').textContent = 'Total ' + m(tot);
  $('cartFoot').hidden = false;
  cartChange();
}
const cartTotal = () => round2(cart.reduce((a, l) => a + l.q * l.p, 0));
function cartChange() {
  const v = $('cartCash').value, tot = cartTotal(), el = $('cartChange');
  // billetes rápidos: el monto exacto y los billetes o montos redondos que alcanzan
  const c = new Set();
  [50, 100, 200, 500, 1000, 2000].forEach(x => { if (x > tot) c.add(x); });
  [100, 500, 1000].forEach(x => { const r = Math.ceil(tot / x) * x; if (r > tot) c.add(r); });
  const opts = [...c].sort((a, b) => a - b).slice(0, 4);
  $('cashQ').innerHTML = (tot > 0 ? `<button type="button" class="sm ghost" data-cash="${tot}">Exacto</button>` : '') + opts.map(x => `<button type="button" class="sm ghost" data-cash="${x}">${m(x)}</button>`).join('');
  [...$('cashQ').children].forEach(b2 => b2.classList.toggle('on', v !== '' && round2(num(v)) === +b2.dataset.cash));
  if (v === '') { el.className = 'change'; el.innerHTML = '<span>Escribe con cuánto pagó y verás el cambio.</span>'; return; }
  const d = round2(num(v) - tot);
  el.className = 'change ' + (d >= 0 ? 'ok' : 'bad');
  el.innerHTML = d > 0 ? '<span>Cambio a devolver</span><b>' + m(d) + '</b>' : d === 0 ? '<span>Pagó exacto</span><b>Sin cambio</b>' : '<span>Le faltan</span><b>' + m(-d) + '</b>';
}
$('cashQ').addEventListener('click', e => { const b2 = e.target.closest('[data-cash]'); if (!b2) return; $('cartCash').value = (+b2.dataset.cash).toFixed(2).replace(/\.00$/, ''); cartChange(); });
$('cartCash').addEventListener('input', cartChange);
$('cart').addEventListener('change', e => {
  const i = e.target.dataset.ci; if (i === undefined || !cart[i]) return;
  if (e.target.dataset.cf === 'q') cart[i].q = Math.max(1, Math.floor(num(e.target.value, 1)));
  else cart[i].p = round2(num(e.target.value));
  saveCart(); e.target.blur(); renderCart();
});
$('cart').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.ci !== undefined) { e.preventDefault(); e.target.blur(); $('qsCod').focus(); } });
$('cart').addEventListener('focusout', e => { if (e.target.dataset.ci !== undefined) setTimeout(renderCart, 0); });
$('cart').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.cx !== undefined && cart[d.cx]) {
    const it = allItems.get(cart[d.cx].id);
    cart.splice(+d.cx, 1); saveCart(); renderCart();
    if (it) qsInfo('Se quitó ' + codTag(it) + '<b>' + esc(it.nom) + '</b> de la venta.');
  } else if (d.cm !== undefined && cart[d.cm]) {
    if (cart[d.cm].q > 1) { cart[d.cm].q--; saveCart(); renderCart(); }
  } else if (d.cp !== undefined && cart[d.cp]) {
    const it = allItems.get(cart[d.cp].id);
    if (it && cart[d.cp].q < calc(it).stock) { cart[d.cp].q++; saveCart(); renderCart(); }
  } else return;
  if (matchMedia('(pointer:fine)').matches) $('qsCod').focus();
});
const qsQ = () => Math.max(1, Math.floor(num($('qsCant').value, 1)));
const qsReset = () => { $('qsCod').value = ''; $('qsCant').value = 1; qsSel = null; hideList(); };
$('fAdd').addEventListener('submit', e => {
  e.preventDefault();
  const ok = qsSel && norm($('qsCod').value) === norm(qsSel.nom) ? addItem(qsSel, qsQ()) : addToCart($('qsCod').value, qsQ());
  if (ok) { qsReset(); $('qsCod').focus(); }
  else if (!$('qsList').hidden) $('qsCod').focus();
  else { $('qsCod').focus(); $('qsCod').select(); }
});

/* Lista de sugerencias al escribir un nombre: se toca el artículo, se pone la cantidad y «Agregar» */
let qsSel = null, qsHi = -1, qsRes = [];
function showList() {
  const raw = $('qsCod').value.trim();
  qsRes = !raw ? [] : isCode(raw) ? (findCod(raw) ? [findCod(raw)] : []) : findNom(raw).slice(0, 8);
  if (!raw || (qsSel && norm(raw) === norm(qsSel.nom))) { hideList(); return; }
  qsHi = qsRes.length ? 0 : -1;
  $('qsList').innerHTML = qsRes.length ? qsRes.map((it, i) => {
    const st = calc(it).stock;
    return `<li role="option" id="qso${i}" data-qi="${i}" class="${i === qsHi ? 'hi' : ''}${st < 1 ? ' out' : ''}" aria-selected="${i === qsHi}">${codTag(it)}<span class="qn">${esc(it.nom)}</span><span class="qm">${m(calc(it).precio)} · ${st < 1 ? 'agotado' : 'quedan ' + st}</span></li>`;
  }).join('') : '<li class="none">Ningún artículo coincide.</li>';
  $('qsList').hidden = false; $('qsCod').setAttribute('aria-expanded', 'true');
}
function hideList() { $('qsList').hidden = true; $('qsCod').setAttribute('aria-expanded', 'false'); qsRes = []; qsHi = -1; }
function hiList(i) {
  qsHi = i;
  [...$('qsList').children].forEach((li, j) => { li.classList.toggle('hi', j === i); li.setAttribute('aria-selected', j === i); });
  if (i >= 0) $('qsList').children[i].scrollIntoView({ block: 'nearest' });
}
function pick(it) {
  qsSel = it; $('qsCod').value = it.nom; hideList(); qsErr('');
  const st = calc(it).stock;
  qsInfo('Elegiste ' + codTag(it) + '<b>' + esc(it.nom) + '</b> · ' + m(calc(it).precio) + ' · ' + (st < 1 ? 'está agotado' : 'quedan ' + st) + '. Pon la cantidad y pulsa <b>Agregar</b>.', st < 1 ? 'bad' : 'ok');
  $('qsCant').focus(); $('qsCant').select();
}
$('qsCod').addEventListener('input', () => { if (qsSel && norm($('qsCod').value) !== norm(qsSel.nom)) qsSel = null; isCode($('qsCod').value) ? hideList() : showList(); });
$('qsCod').addEventListener('keydown', e => {
  if ($('qsList').hidden || !qsRes.length) { if (e.key === 'Escape') hideList(); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); hiList((qsHi + 1) % qsRes.length); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); hiList((qsHi - 1 + qsRes.length) % qsRes.length); }
  else if (e.key === 'Enter' && qsHi >= 0) { e.preventDefault(); pick(qsRes[qsHi]); }
  else if (e.key === 'Escape') { e.preventDefault(); hideList(); }
});
$('qsList').addEventListener('mousedown', e => e.preventDefault()); // que no se pierda el foco antes del clic
$('qsList').addEventListener('click', e => { const li = e.target.closest('[data-qi]'); if (li) pick(qsRes[+li.dataset.qi]); });
$('qsCod').addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('qsCod')) hideList(); }, 150));
$('cartX').onclick = async () => {
  if (!cart.length || !(await ask('¿Cancelar esta venta?', 'Se quitan los artículos agregados. No se registra nada.', 'Cancelar venta'))) return;
  cart = []; saveCart(); $('cartCash').value = ''; renderCart(); qsInfo(''); qsErr(''); $('qsCod').focus();
};
$('cartOk').onclick = async () => {
  if (!cart.length) return;
  const bad = cart.map(l => ({ l, it: allItems.get(l.id) })).find(({ l, it }) => !it || it.borrado || l.q > calc(it).stock);
  if (bad) { qsErr(bad.it && !bad.it.borrado ? 'De «' + bad.it.nom + '» solo hay ' + calc(bad.it).stock + ' en existencia: corrige la cantidad.' : 'Uno de los artículos ya no existe: quítalo de la venta.'); return; }
  const tot = cartTotal(), uds = cart.reduce((a, l) => a + l.q, 0);
  const cash = $('cartCash').value === '' ? null : round2(num($('cartCash').value));
  if (cash !== null && cash < tot && !(await ask('El efectivo no alcanza', 'Recibiste ' + m(cash) + ' y el total es ' + m(tot) + '. ¿Registrar la venta de todos modos?', 'Registrar'))) return;
  if (!(await ask('¿Cobrar ' + m(tot) + '?', pl(cart.length, 'artículo') + ', ' + pl(uds, 'unidad', 'unidades') + '.' + (cash !== null && cash >= tot ? ' Cambio: ' + m(cash - tot) + '.' : '') + ' Se descuentan de la existencia.', 'Cobrar y registrar'))) return;
  const b = writeBatch(db), ticket = doc(collection(db, 'ventas')).id.slice(0, 8);
  const det = [];
  cart.forEach(l => {
    const it = allItems.get(l.id), c = calc(it);
    b.set(doc(collection(db, 'ventas')), { item: it.id, itemNom: it.nom, cant: l.q, precio: l.p, costoUnit: round2(c.unit), fecha: today(), ticket, anulada: false, por: by(), creado: serverTimestamp() });
    b.update(doc(db, 'items', it.id), { vendidos: increment(l.q), ...firma() });
    det.push(l.q + ' × ' + (it.cod ? fc(it) + ' ' : '') + '«' + it.nom + '» a ' + m(l.p));
  });
  log(b, 'venta', 'Venta de ' + pl(cart.length, 'artículo') + ' (' + pl(uds, 'unidad', 'unidades') + ') por ' + m(tot) + ': ' + det.join('; '));
  send(b);
  if (cash === null) toast('Venta registrada: ' + pl(uds, 'unidad', 'unidades') + ' · total ' + m(tot));
  else {
    const d = round2(cash - tot);
    $('cbLabel').textContent = d > 0 ? 'Devuélvele al cliente' : d === 0 ? 'Pagó exacto' : 'El cliente quedó debiendo';
    $('cbAmt').textContent = d === 0 ? 'Sin cambio' : m(Math.abs(d));
    $('dlgCambio').classList.toggle('debe', d < 0);
    $('cbTot').textContent = m(tot); $('cbPaid').textContent = m(cash);
    $('dlgCambio').showModal(); $('cbOk').focus();
  }
  cart = []; saveCart(); $('cartCash').value = ''; renderCart(); qsInfo(''); qsErr(''); $('qsCod').focus();
};
/* El lector de código de barras escribe el código y pulsa Enter. Si no hay ninguna casilla
   activa en Salida, se toma igual: así funciona aunque el cursor no esté en «Código».
   Si el cursor está en otra casilla (por ejemplo «Cantidad»), se reconoce al lector porque escribe
   muy rápido: el código no se queda en esa casilla y se agrega a la venta. */
let scanBuf = '', scanT = 0, scanLast = 0, scanFast = true, scanEl = null, scanVal = '';
document.addEventListener('keydown', e => {
  if ($('salida').hidden || $('scApp').hidden || $('dlg').open) return;
  const t = e.target, tag = t && t.tagName;
  if (e.ctrlKey || e.metaKey || e.altKey || t === $('qsCod') || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const field = tag === 'INPUT', now = performance.now();
  if (e.key === 'Enter') {
    const code = scanBuf, fast = field ? scanFast && code.length >= 3 : true;
    scanBuf = '';
    if (code && fast) {
      e.preventDefault(); e.stopPropagation();
      if (field && scanEl) { scanEl.value = scanVal; scanEl.dispatchEvent(new Event('input', { bubbles: true })); }
      if ($('dlgCambio').open) $('dlgCambio').close();
      qsSel = null; addToCart(code, 1); $('qsCod').focus();
    }
    return;
  }
  if (e.key.length !== 1) return;
  if (!scanBuf || now - scanLast > 60) { scanBuf = ''; scanFast = true; scanEl = field ? t : null; scanVal = field ? t.value : ''; }
  else if (now - scanLast > 45) scanFast = false;
  scanBuf += e.key; scanLast = now;
  clearTimeout(scanT); scanT = setTimeout(() => { scanBuf = ''; }, 400);
}, true);
/* Pitido corto al leer un código (como en las cajas) */
let actx = null;
function beep(ok) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = ok ? 1600 : 300; g.gain.value = 0.06;
    o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + (ok ? 0.08 : 0.25));
  } catch (e) {}
}

/* ---------- Etiquetas con código de barras ---------- */
const labSel = new Map(); // id → copias
function renderLabList() {
  if ($('pLab').hidden) return;
  if (!items.length) { $('labList').innerHTML = '<div class="empty">No hay artículos.</div>'; return; }
  const list = items.filter(it => it.cod).sort((a, b) => a.cod - b.cod);
  $('labList').innerHTML = `<div class="scroll"><table class="stack"><thead><tr><th></th><th>Artículo</th><th class="n">Existencia</th><th class="n">Etiquetas</th><th>Vista previa</th></tr></thead><tbody>${list.map(it => {
    const n = labSel.get(it.id) || 0;
    return `<tr><td><input type="checkbox" data-lc="${esc(it.id)}" ${n ? 'checked' : ''} aria-label="Imprimir ${esc(it.nom)}"></td><td>${codTag(it)}${esc(it.nom)}</td><td class="n">${calc(it).stock}</td><td class="n"><input type="number" min="0" step="1" value="${n}" data-ln="${esc(it.id)}" inputmode="numeric" style="width:5.5em" aria-label="Etiquetas de ${esc(it.nom)}"></td><td><div class="bcprev">${barcodeSVG(fc(it))}</div></td></tr>`;
  }).join('')}</tbody></table></div>`;
  labCount();
}
const PER_SHEET = 24; // 3 columnas × 8 filas, cabe en carta y en A4
const LS_LAB = 'inventario-papel';
try { const v = localStorage.getItem(LS_LAB); if (v && $('labSize').querySelector('option[value="' + v + '"]')) $('labSize').value = v; } catch (e) {}
const labSheet = () => $('labSize').value !== 'termica';
function labLabels() {
  const price = $('labPrice').checked, out = [];
  items.filter(it => it.cod).sort((a, b) => a.cod - b.cod).forEach(it => {
    const n = labSel.get(it.id) || 0; if (!n) return;
    const one = `<div class="lab"><div class="lnm">${esc(it.nom)}</div>${barcodeSVG(fc(it))}<div class="lft"><span class="lcod">${fc(it)}</span>${price ? '<b>' + m(calc(it).precio) + '</b>' : ''}</div></div>`;
    for (let i = 0; i < n; i++) out.push(one);
  });
  return out;
}
function sheetsHTML(out) {
  const pages = [];
  for (let i = 0; i < out.length; i += PER_SHEET) pages.push('<div class="sheet">' + out.slice(i, i + PER_SHEET).join('') + '</div>');
  return pages;
}
function labCount() {
  let t = 0; labSel.forEach(n => { t += n; });
  const sh = labSheet(), pages = Math.ceil(t / PER_SHEET), free = pages * PER_SHEET - t;
  $('labN').textContent = !t ? '' : pl(t, 'etiqueta') + (sh ? ' · ' + pl(pages, 'hoja') + (free ? ' · quedan ' + free + ' espacios libres' : ' · hoja llena') : '');
  $('labPrint').disabled = !t;
  $('labFill').hidden = !sh;
  // vista previa de la primera hoja
  const box = $('labPrevBox');
  if (!sh || !t) { box.hidden = true; return; }
  const out = labLabels();
  box.hidden = false;
  $('labPrevT').textContent = 'Vista previa' + (pages > 1 ? ' de la hoja 1 de ' + pages : ' de la hoja') + ': así sale al imprimir. Recorta por las líneas punteadas.';
  $('labPrev').className = 'sheetwrap ' + ($('labSize').value === 'a4' ? 'a4' : 'carta');
  $('labPrev').innerHTML = sheetsHTML(out)[0];
  fitPrev();
}
function fitPrev() {
  const w = $('labPrev'), sh = w.firstElementChild; if (!sh || $('labPrevBox').hidden) return;
  sh.style.transform = ''; const k = Math.min(1, w.clientWidth / sh.offsetWidth);
  sh.style.transform = 'scale(' + k + ')'; w.style.height = sh.offsetHeight * k + 'px';
}
addEventListener('resize', fitPrev);
$('labSize').addEventListener('change', () => { try { localStorage.setItem(LS_LAB, $('labSize').value); } catch (e) {} labCount(); });
$('labPrice').addEventListener('change', labCount);
$('labFill').onclick = () => {
  const marked = items.filter(it => it.cod && labSel.get(it.id) > 0).sort((a, b) => a.cod - b.cod);
  if (!marked.length) { toast('Marca primero los artículos que quieres en la hoja'); return; }
  let t = 0; labSel.forEach(n => { t += n; });
  let free = t % PER_SHEET ? PER_SHEET - t % PER_SHEET : 0;
  if (!free) { toast('La hoja ya está llena (' + PER_SHEET + ' etiquetas)'); return; }
  for (let i = 0; free > 0; i++, free--) { const it = marked[i % marked.length]; labSel.set(it.id, labSel.get(it.id) + 1); }
  renderLabList();
};
$('bLab').onclick = () => { const o = $('pLab').hidden; $('pLab').hidden = !o; $('bLab').setAttribute('aria-expanded', String(o)); if (o) renderLabList(); };
/* Leer con la cámara: en Salida cada código se agrega a la venta y la cámara sigue abierta */
const htmlText = h => { const d = document.createElement('div'); d.innerHTML = h; return d.textContent; };
$('qsCam').onclick = () => openScanner({
  title: 'Escanear productos', continuous: true,
  hint: 'Apunta al código de barras. Cada producto que leas se agrega a la venta. Pulsa «Listo» al terminar.',
  onCode: code => {
    qsSel = null;
    const ok = addToCart(code, qsQ());
    if (ok) $('qsCant').value = 1;
    return { ok, msg: htmlText($('qsInfo').innerHTML) + ($('qsErr').hidden ? '' : ' ' + $('qsErr').textContent) };
  }
});
$('iBarCam').onclick = () => openScanner({
  title: 'Código de barras del producto',
  hint: 'Apunta al código de barras que trae el paquete.',
  onCode: code => {
    const other = items.find(x => x.barras === code && x.id !== editId);
    if (other) return { ok: false, msg: 'Ese código ya es de «' + other.nom + '» (' + fc(other) + ').' };
    $('iBar').value = code; return { ok: true, msg: 'Leído: ' + code };
  }
});
$('bLab2').onclick = () => {
  location.hash = 'entrada';
  $('pLab').hidden = false; $('bLab').setAttribute('aria-expanded', 'true'); renderLabList();
  setTimeout(() => $('pLab').scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
};
$('labX').onclick = () => { $('pLab').hidden = true; $('bLab').setAttribute('aria-expanded', 'false'); };
let labBusy = false;
$('labList').addEventListener('change', e => {
  const id = e.target.dataset.lc || e.target.dataset.ln; if (!id || labBusy) return;
  if (e.target.dataset.lc) labSel.set(id, e.target.checked ? Math.max(1, labSel.get(id) || 0) : 0);
  else labSel.set(id, Math.max(0, Math.floor(num(e.target.value))));
  labBusy = true; try { renderLabList(); } finally { labBusy = false; }
});
$('labAll').onclick = () => { items.filter(it => it.cod).forEach(it => labSel.set(it.id, Math.max(1, labSel.get(it.id) || 0))); renderLabList(); };
$('labStock').onclick = () => { items.filter(it => it.cod).forEach(it => labSel.set(it.id, Math.max(0, calc(it).stock))); renderLabList(); };
$('labPrint').onclick = () => {
  const out = labLabels(); if (!out.length) return;
  const size = $('labSize').value;
  $('labels').className = size === 'termica' ? 'size-termica' : 'size-hoja' + (size === 'a4' ? ' a4' : '');
  let ps = $('pageStyle'); if (!ps) { ps = document.createElement('style'); ps.id = 'pageStyle'; document.head.appendChild(ps); }
  ps.textContent = size === 'termica' ? '@page{size:50mm 25mm;margin:0}' : '@page{size:' + (size === 'a4' ? 'A4' : 'letter') + ';margin:0}';
  $('labels').innerHTML = size === 'termica' ? out.join('') : sheetsHTML(out).join('');
  document.body.classList.add('printlabels');
  setTimeout(() => window.print(), 50);
};
addEventListener('afterprint', () => { document.body.classList.remove('printlabels'); const ps = $('pageStyle'); if (ps) ps.textContent = ''; });
$('tVen').addEventListener('click', async e => {
  const rv = e.target.dataset.rv; if (!rv) return;
  const v = ventas.find(x => x.id === rv); if (!v || v.anulada || v.cerrada) return;
  const it = allItems.get(v.item);
  const ok = await ask('¿Anular esta venta?', v.cant + ' × «' + (it ? it.nom : v.itemNom) + '» a ' + m(v.precio) + '. Las unidades vuelven a la existencia y quedará anotado que la anulaste.', 'Anular venta');
  if (!ok) return;
  const b = writeBatch(db);
  b.update(doc(db, 'ventas', rv), { anulada: true, anuladaPor: by(), anuladaEn: serverTimestamp() });
  if (it && !it.borrado) b.update(doc(db, 'items', it.id), { vendidos: increment(-v.cant), ...firma() });
  log(b, 'anulacion', 'Anuló la venta de ' + v.cant + ' × «' + (it ? it.nom : v.itemNom) + '» a ' + m(v.precio) + ' hecha por ' + ((v.por && v.por.nombre) || '—'));
  send(b);
  toast('Venta anulada');
});

/* ---------- Ganancias ---------- */
function totals() {
  const t = { inv: 0, stock: 0, esp: 0, real: 0, ing: 0, compra: 0, tr: 0 };
  items.forEach(it => {
    const c = calc(it);
    t.inv += c.total; t.compra += c.compra; t.tr += +it.tr || 0;
    t.stock += c.unit * c.stock; t.esp += c.esperada; t.real += c.real; t.ing += c.ingreso;
  });
  return t;
}
function renderTop() {
  const t = totals();
  $('kInv').textContent = m(t.inv); $('kStock').textContent = m(t.stock);
  $('kExp').textContent = m(t.esp); $('kReal').textContent = m(t.real);
}
function renderRep() {
  const t = totals(), list = items.map(it => ({ it, c: calc(it) })).sort((a, b) => b.c.esperada - a.c.esperada);
  $('pName').textContent = neg.nombre || 'Mi negocio';
  $('pOwn').textContent = neg.prop ? 'Propietario(s): ' + neg.prop : '';
  $('pDate').textContent = 'Fecha: ' + today() + ' · preparado por ' + (me ? me.nombre : '');
  if (!list.length) {
    $('gTitle').textContent = 'Informe de ganancias';
    $('gLead').textContent = 'Cuando agreguen artículos verás aquí cuánto le ganas a cada uno.';
    $('bars').innerHTML = '<div class="empty">Sin datos todavía.</div>';
    $('tRep').innerHTML = ''; $('tPer').innerHTML = '';
    return;
  }
  const top = list[0];
  $('gTitle').textContent = 'Ganancia esperada: ' + m(t.esp) + (t.inv ? ' (' + nf.format(t.esp / t.inv * 100) + '% sobre lo invertido)' : '');
  $('gLead').textContent = '«' + top.it.nom + '» es el que más deja (' + m(top.c.esperada) + ' si se vende todo el lote). De lo vendido hasta hoy ya se ganaron ' + m(t.real) + ' sobre ' + m(t.ing) + ' de ingresos.';
  const max = Math.max(...list.map(x => Math.max(x.c.esperada, x.c.real, 0)), 1);
  $('bars').innerHTML = list.map(({ it, c }) => `<div class="bar"><span>${esc(it.nom)}</span><div class="tr"><i style="width:${Math.max(0, c.esperada) / max * 100}%"></i><i class="r" style="width:${Math.max(0, c.real) / max * 100}%"></i></div><span class="v">${m(c.esperada)}</span></div>`).join('');
  const rows = list.map(({ it, c }) => `<tr><td>${codTag(it)}${esc(it.nom)}</td><td class="n">${it.cant}</td><td class="n">${m(c.compra)}</td><td class="n">${m(it.tr)}</td><td class="n">${m(c.unit)}</td><td class="n">${nf.format(+it.margen || 0)}%</td><td class="n">${m(c.precio)}</td><td class="n">${m(c.gu)}</td><td class="n pos">${m(c.esperada)}</td><td class="n">${c.vend}</td><td class="n ${c.real < 0 ? 'neg' : 'pos'}">${m(c.real)}</td></tr>`).join('');
  $('tRep').innerHTML = `<table class="stack"><thead><tr><th>Artículo</th><th class="n">Cant.</th><th class="n">Compra</th><th class="n">Transporte</th><th class="n">Costo unidad</th><th class="n">Margen</th><th class="n">Precio venta</th><th class="n">Ganancia unidad</th><th class="n">Ganancia esperada</th><th class="n">Vendidos</th><th class="n">Ganancia realizada</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>Total</td><td></td><td class="n">${m(t.compra)}</td><td class="n">${m(t.tr)}</td><td></td><td></td><td></td><td></td><td class="n">${m(t.esp)}</td><td></td><td class="n">${m(t.real)}</td></tr></tfoot></table>`;

  const per = new Map();
  ventas.filter(v => !v.anulada && allItems.get(v.item) && !allItems.get(v.item).borrado).forEach(v => {
    const k = (v.por && v.por.uid) || '?', unit = calc(allItems.get(v.item)).unit;
    const r = per.get(k) || { nombre: (v.por && v.por.nombre) || '—', n: 0, u: 0, ing: 0, g: 0 };
    r.n++; r.u += v.cant; r.ing += v.precio * v.cant; r.g += (v.precio - unit) * v.cant;
    per.set(k, r);
  });
  $('tPer').innerHTML = per.size ? `<div class="scroll"><table class="stack"><thead><tr><th>Persona</th><th class="n">Ventas</th><th class="n">Unidades</th><th class="n">Ingresos</th><th class="n">Ganancia</th></tr></thead><tbody>${[...per.values()].sort((a, b) => b.g - a.g).map(r => `<tr><td>${esc(r.nombre)}</td><td class="n">${r.n}</td><td class="n">${r.u}</td><td class="n">${m(r.ing)}</td><td class="n ${r.g < 0 ? 'neg' : 'pos'}">${m(r.g)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Todavía no hay ventas.</div>';
}

const repHead = ['Artículo', 'Cantidad', 'Compra', 'Transporte', 'Costo unidad', 'Margen %', 'Precio venta', 'Ganancia unidad', 'Ganancia esperada', 'Vendidos', 'Ganancia realizada'];
function repRows() {
  const t = totals(), f = n => (+n).toFixed(2);
  return [
    ...items.map(it => { const c = calc(it); return [it.nom, it.cant, f(c.compra), f(it.tr), f(c.unit), it.margen, f(c.precio), f(c.gu), f(c.esperada), c.vend, f(c.real)]; }),
    ['TOTAL', '', f(t.compra), f(t.tr), '', '', '', '', f(t.esp), '', f(t.real)]
  ];
}
$('bCopy').onclick = async () => {
  const lines = [(neg.nombre || 'Mi negocio') + ' — Informe de ganancias', ...(neg.prop ? ['Propietario(s): ' + neg.prop] : []), 'Fecha: ' + today() + '   Moneda: ' + cur() + '   Preparado por: ' + me.nombre, '', repHead.join('\t'), ...repRows().map(r => r.join('\t'))];
  try { await navigator.clipboard.writeText(lines.join('\n')); $('bCopy').textContent = 'Copiado ✓'; }
  catch (e) { $('bCopy').textContent = 'No se pudo copiar'; }
  setTimeout(() => { $('bCopy').textContent = 'Copiar informe'; }, 2000);
};
$('bPrint').onclick = () => window.print();

/* ---------- Cierre del día ---------- */
const pl = (n, w, ws) => n + ' ' + (n === 1 ? w : (ws || w + 's'));
const costOf = v => {
  if (typeof v.costoUnit === 'number' && v.costoUnit > 0) return v.costoUnit;
  const it = allItems.get(v.item); return it ? calc(it).unit : 0;
};
function summarize(list) {
  const t = { ventas: list.length, unidades: 0, ingresos: 0, costo: 0, ganancia: 0 };
  const art = new Map(), per = new Map();
  list.forEach(v => {
    const ing = v.precio * v.cant, cost = costOf(v) * v.cant, g = ing - cost;
    t.unidades += v.cant; t.ingresos += ing; t.costo += cost; t.ganancia += g;
    const it = allItems.get(v.item);
    const a = art.get(v.item) || { item: v.item, nom: it ? it.nom : v.itemNom, unidades: 0, ingreso: 0, costo: 0, ganancia: 0 };
    a.unidades += v.cant; a.ingreso += ing; a.costo += cost; a.ganancia += g; art.set(v.item, a);
    const k = (v.por && v.por.uid) || '?';
    const p = per.get(k) || { nombre: (v.por && v.por.nombre) || '—', ventas: 0, unidades: 0, ingreso: 0, ganancia: 0 };
    p.ventas++; p.unidades += v.cant; p.ingreso += ing; p.ganancia += g; per.set(k, p);
  });
  const r = o => { ['ingresos', 'costo', 'ganancia', 'ingreso'].forEach(f => { if (f in o) o[f] = round2(o[f]); }); return o; };
  return {
    ...r(t),
    articulos: [...art.values()].sort((a, b) => b.ingreso - a.ingreso).map(r),
    personas: [...per.values()].sort((a, b) => b.ingreso - a.ingreso).map(r)
  };
}
const artTable = (rows, withStock) => rows.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Artículo</th><th class="n">Unidades</th><th class="n">Precio promedio</th><th class="n">Ingreso</th><th class="n nv">Costo</th><th class="n nv">Ganancia</th>${withStock ? '<th class="n">Queda en existencia</th>' : ''}</tr></thead><tbody>${rows.map(a => {
  const it = withStock ? allItems.get(a.item) : null, st = it && !it.borrado ? calc(it).stock : null;
  return `<tr><td>${esc(a.nom)}</td><td class="n">${a.unidades}</td><td class="n">${m(a.unidades ? a.ingreso / a.unidades : 0)}</td><td class="n">${m(a.ingreso)}</td><td class="n nv">${m(a.costo)}</td><td class="n nv ${a.ganancia < 0 ? 'neg' : 'pos'}">${m(a.ganancia)}</td>${withStock ? `<td class="n">${st === null ? '—' : st + stTag(st)}</td>` : ''}</tr>`;
}).join('')}</tbody></table></div>` : '<div class="empty">No hay ventas sin cerrar en este día.</div>';
const perTable = rows => rows.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Persona</th><th class="n">Ventas</th><th class="n">Unidades</th><th class="n">Ingreso</th><th class="n nv">Ganancia</th></tr></thead><tbody>${rows.map(p => `<tr><td>${esc(p.nombre)}</td><td class="n">${p.ventas}</td><td class="n">${p.unidades}</td><td class="n">${m(p.ingreso)}</td><td class="n nv ${p.ganancia < 0 ? 'neg' : 'pos'}">${m(p.ganancia)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">—</div>';
const longDate = f => { const [y, mo, d] = f.split('-').map(Number); return new Date(y, mo - 1, d).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); };
let cSum = null, cCaja = null;
/* ---------- Caja chica ---------- */
function cajaDe(f, ingresos) {
  const movs = cajaMovs.filter(x => x.fecha === f && !x.anulado);
  const fondo = round2(movs.filter(x => x.tipo === 'fondo').reduce((a, x) => a + x.monto, 0));
  const retiros = round2(movs.filter(x => x.tipo === 'retiro').reduce((a, x) => a + x.monto, 0));
  return { movs, fondo, retiros, esperado: round2(fondo + ingresos - retiros) };
}
const cajaLines = (c, ing) => `<div class="cjline"><span>Fondo de caja chica</span><b>${m(c.fondo)}</b></div><div class="cjline"><span>+ Ventas del día</span><b>${m(ing)}</b></div><div class="cjline"><span>− Sacado de la caja</span><b>${m(c.retiros)}</b></div><div class="cjline tot"><span>= Debe haber en caja</span><b>${m(c.esperado)}</b></div>`;
const hhmm = t => { const d = t && t.toDate ? t.toDate() : t ? new Date(t) : null; return d && !isNaN(d) ? d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) : ''; };
const movTable = (rows, live) => `<div class="scroll"><table class="stack cjtab"><thead><tr><th>Hora</th><th>Movimiento</th><th class="n">Monto</th><th>Motivo</th><th>Quién</th>${live ? '<th></th>' : ''}</tr></thead><tbody>${rows.map(x => {
  const an = live && x.anulado;
  return `<tr class="${an ? 'anul' : ''}"><td>${esc(hhmm(x.creado || x.hora))}</td><td>${x.tipo === 'fondo' ? '<span class="tag cjin">Puso en caja</span>' : '<span class="tag cjout">Sacó de caja</span>'}</td><td class="n"><b>${x.tipo === 'retiro' ? '−' : '+'}${m(x.monto)}</b></td><td>${esc(x.motivo || '—')}</td><td>${esc((x.por && x.por.nombre) || x.nombre || '')}</td>${live ? `<td class="n">${an ? '<small>Anulado por ' + esc(x.anuladoPor && x.anuladoPor.nombre) + '</small>' : `<button type="button" class="sm ghost del" data-cja="${esc(x.id)}">Anular</button>`}</td>` : ''}</tr>`;
}).join('')}</tbody></table></div>`;
function renderCaja(f) {
  $('cjSum').innerHTML = cajaLines(cCaja, cSum.ingresos);
  const rows = cajaMovs.filter(x => x.fecha === f);
  $('cjList').innerHTML = rows.length ? movTable(rows, true) : '<div class="empty cjempty">Todavía no se ha puesto ni sacado dinero de la caja este día.</div>';
  $('cjBtn').textContent = $('cjTipo').value === 'retiro' ? 'Registrar salida de dinero' : 'Registrar dinero en caja';
}
function cjMode() {
  const r = $('cjTipo').value === 'retiro';
  $('cjMotL').textContent = r ? 'Motivo (obligatorio)' : 'Nota — opcional';
  $('cjMotivo').placeholder = r ? 'Ej. Pago del hielo' : 'Ej. Fondo para dar cambio';
  $('cjBtn').textContent = r ? 'Registrar salida de dinero' : 'Registrar dinero en caja';
  $('pCaja').classList.toggle('out', r);
}
$('cjTipo').addEventListener('change', cjMode);
const cjErr = t => { $('cjErr').textContent = t || ''; $('cjErr').hidden = !t; };
$('fCaja').addEventListener('submit', async e => {
  e.preventDefault(); cjErr('');
  const f = $('cFecha').value || today(), tipo = $('cjTipo').value;
  const monto = round2(num($('cjMonto').value)), motivo = $('cjMotivo').value.trim().slice(0, 120);
  if (f > today()) { cjErr('No se puede anotar dinero en un día que todavía no llega.'); return; }
  if (!(monto > 0)) { cjErr('Escribe el monto.'); $('cjMonto').focus(); return; }
  if (tipo === 'retiro' && !motivo) { cjErr('Escribe para qué se sacó el dinero.'); $('cjMotivo').focus(); return; }
  const c = cajaDe(f, cSum ? cSum.ingresos : 0);
  if (tipo === 'retiro') {
    const after = round2(c.esperado - monto);
    if (!(await ask('¿Sacar ' + m(monto) + ' de la caja?', 'Motivo: ' + motivo + '. Quedará anotado que lo sacaste tú, ' + me.nombre + '.' + (after < 0 ? ' Ojo: según lo registrado, en la caja solo debería haber ' + m(c.esperado) + '.' : ' Después debería quedar ' + m(after) + ' en caja.'), 'Sacar dinero'))) return;
  }
  const b = writeBatch(db);
  b.set(doc(collection(db, 'caja')), { tipo, monto, motivo, fecha: f, anulado: false, cerrado: false, por: by(), creado: serverTimestamp() });
  log(b, 'caja', (tipo === 'fondo' ? 'Puso ' + m(monto) + ' en la caja chica' : 'Sacó ' + m(monto) + ' de la caja chica') + ' (día ' + f + ')' + (motivo ? ': ' + motivo : ''));
  send(b);
  $('cjMonto').value = ''; $('cjMotivo').value = '';
  toast(tipo === 'fondo' ? 'Anotado: ' + m(monto) + ' en caja' : 'Anotado: se sacaron ' + m(monto) + ' de la caja');
});
$('cjList').addEventListener('click', async e => {
  const id = e.target.dataset.cja; if (!id) return;
  const x = cajaMovs.find(y => y.id === id); if (!x || x.anulado || x.cerrado) return;
  if (!(await ask('¿Anular este movimiento?', (x.tipo === 'fondo' ? 'Dinero puesto en caja: ' : 'Dinero sacado de caja: ') + m(x.monto) + (x.motivo ? ' (' + x.motivo + ')' : '') + ', anotado por ' + ((x.por && x.por.nombre) || '—') + '. Quedará anotado que lo anulaste.', 'Anular'))) return;
  const b = writeBatch(db);
  b.update(doc(db, 'caja', id), { anulado: true, anuladoPor: by(), anuladoEn: serverTimestamp() });
  log(b, 'caja', 'Anuló un movimiento de caja chica del ' + x.fecha + ': ' + (x.tipo === 'fondo' ? 'puso ' : 'sacó ') + m(x.monto) + (x.motivo ? ' (' + x.motivo + ')' : '') + ', anotado por ' + ((x.por && x.por.nombre) || '—'));
  send(b);
});
function renderCierre() {
  if (!me) return;
  const f = $('cFecha').value || today();
  const open = ventas.filter(v => !v.anulada && !v.cerrada);
  const list = open.filter(v => v.fecha === f);
  cSum = summarize(list);
  cCaja = cajaDe(f, cSum.ingresos);
  renderCaja(f);
  // ventas o movimientos de caja sin cerrar de días anteriores
  const old = new Map();
  open.filter(v => v.fecha < today()).forEach(v => old.set(v.fecha, (old.get(v.fecha) || 0) + 1));
  cajaMovs.filter(x => !x.anulado && x.fecha < today()).forEach(x => old.set(x.fecha, old.get(x.fecha) || 0));
  $('cierreN').textContent = old.size; $('cierreN').hidden = !old.size;
  const oldOther = [...old].filter(([d]) => d !== f).sort();
  $('cOld').hidden = !oldOther.length;
  $('cOld').innerHTML = oldOther.length ? '<span><b>Hay días sin cerrar:</b> ' + oldOther.map(([d, n]) => `<button type="button" class="sm ghost" data-cd="${esc(d)}">${esc(d)} (${n ? n + (n === 1 ? ' venta' : ' ventas') : 'caja chica'})</button>`).join(' ') + '</span>' : '';
  const done = cierres.filter(c => c.fecha === f);
  $('cTitle').textContent = 'Cierre del ' + longDate(f);
  $('cInfo').textContent = done.length ? (done.length === 1 ? 'Este día ya tiene 1 cierre; lo que ves abajo son las ventas hechas después.' : 'Este día ya tiene ' + done.length + ' cierres; lo que ves abajo son las ventas hechas después.') : '';
  const k = (l, v, main, cls) => `<div class="ck${main ? ' main' : ''}${cls ? ' ' + cls : ''}"><span>${l}</span><b>${v}</b></div>`;
  $('cKpis').innerHTML = k('Ingresos del día', m(cSum.ingresos), true) + k('En artículos (costo de lo vendido)', m(cSum.costo), false, 'nv') + k('Ganancia del día', m(cSum.ganancia), false, 'nv') + k('Ventas', cSum.ventas) + k('Unidades que salieron', cSum.unidades);
  $('cArt').innerHTML = artTable(cSum.articulos, true);
  $('cPer').innerHTML = perTable(cSum.personas);
  const nMov = cCaja.movs.length;
  $('cBtn').disabled = !list.length && !nMov;
  $('cBtn').textContent = list.length ? 'Cerrar el día (' + list.length + (list.length === 1 ? ' venta)' : ' ventas)') : nMov ? 'Cerrar el día (solo caja chica)' : 'No hay ventas para cerrar';
  $('cjClose').innerHTML = cajaLines(cCaja, cSum.ingresos);
  cajaDif();
  $('cList').innerHTML = cierres.length ? cierres.map(c => {
    const dif = typeof c.diferencia === 'number' ? (Math.abs(c.diferencia) < 0.005 ? 'Caja cuadrada' : (c.diferencia > 0 ? 'Sobraron ' : 'Faltaron ') + m(Math.abs(c.diferencia))) : '';
    return `<details class="cl"><summary><span><b>${esc(c.fecha)}</b>${c.numero > 1 ? ' · cierre ' + c.numero : ''}<small>Cerró ${esc(c.por && c.por.nombre)} · ${esc(fdate(c.creado))}</small></span><span><small>Ingresos</small><b>${m(c.ingresos)}</b></span><span class="nv"><small>Ganancia</small><b class="${c.ganancia < 0 ? 'neg' : 'pos'}">${m(c.ganancia)}</b></span><span><small>${pl(c.ventas, 'venta')} · ${pl(c.unidades, 'unidad', 'unidades')}</small>${dif ? `<small>${esc(dif)}</small>` : ''}</span></summary>
    <div class="in"><p class="by"><span class="nv">En artículos (costo) ${m(c.costo)} · </span>${typeof c.esperado === 'number' ? 'Caja chica: fondo ' + m(c.fondo || 0) + ' + ventas ' + m(c.ingresos) + ' − sacado ' + m(c.retiros || 0) + ' = debía haber ' + m(c.esperado) : ''}${typeof c.caja === 'number' ? ' · efectivo contado ' + m(c.caja) : ''}${c.nota ? ' · Nota: ' + esc(c.nota) : ''}</p>${(c.movimientos || []).length ? movTable(c.movimientos, false) : ''}${artTable(c.articulos || [], false)}<h3 style="margin-top:16px">Por persona</h3>${perTable(c.personas || [])}</div></details>`;
  }).join('') : '<div class="empty">Todavía no se ha hecho ningún cierre.</div>';
}
function cajaDif() {
  const v = $('cCaja').value;
  if (v === '' || !cSum) { $('cDif').textContent = ''; return; }
  const esp = cCaja ? cCaja.esperado : cSum.ingresos;
  const d = round2(num(v) - esp);
  $('cDif').textContent = Math.abs(d) < 0.005 ? 'La caja cuadra: hay lo que debe haber.' : (d > 0 ? 'Sobran ' : 'Faltan ') + m(Math.abs(d)) + ' respecto a lo que debe haber en caja (' + m(esp) + ').';
  $('cDif').style.color = Math.abs(d) < 0.005 ? 'var(--pr)' : 'var(--cr)';
}
$('cFecha').addEventListener('input', renderCierre);
$('cCaja').addEventListener('input', cajaDif);
$('cOld').addEventListener('click', e => { const d = e.target.dataset.cd; if (d) { $('cFecha').value = d; renderCierre(); } });
$('cPrint').onclick = () => window.print();
$('fCierre').addEventListener('submit', async e => {
  e.preventDefault();
  const f = $('cFecha').value || today();
  const list = ventas.filter(v => !v.anulada && !v.cerrada && v.fecha === f);
  const cj = cajaDe(f, 0), movAll = cajaMovs.filter(x => x.fecha === f);
  if (!list.length && !cj.movs.length) return;
  if (f > today()) { $('cErr').textContent = 'No se puede cerrar un día que todavía no llega.'; $('cErr').hidden = false; return; }
  const sum = summarize(list);
  const esperado = round2(cj.fondo + sum.ingresos - cj.retiros);
  const cajaV = $('cCaja').value;
  const caja = cajaV === '' ? null : round2(num(cajaV));
  const ok = await ask('¿Cerrar el ' + longDate(f) + '?', pl(sum.ventas, 'venta') + ', ' + pl(sum.unidades, 'unidad', 'unidades') + ', ingresos ' + m(sum.ingresos) + (me.rol === 'admin' ? ', ganancia ' + m(sum.ganancia) : '') + '. Caja: fondo ' + m(cj.fondo) + ' + ventas ' + m(sum.ingresos) + ' − sacado ' + m(cj.retiros) + ' = debe haber ' + m(esperado) + '. Después del cierre estas ventas y movimientos de caja no se podrán anular.', 'Cerrar el día');
  if (!ok) return;
  $('cErr').hidden = true;
  const ref = doc(collection(db, 'cierres'));
  const numero = cierres.filter(c => c.fecha === f).length + 1;
  const data = {
    fecha: f, numero, ventas: sum.ventas, unidades: sum.unidades, ingresos: sum.ingresos, costo: sum.costo, ganancia: sum.ganancia,
    caja, diferencia: caja === null ? null : round2(caja - esperado), nota: $('cNota').value.trim().slice(0, 200),
    fondo: cj.fondo, retiros: cj.retiros, esperado,
    movimientos: cj.movs.map(x => ({ tipo: x.tipo, monto: x.monto, motivo: x.motivo || '', nombre: (x.por && x.por.nombre) || '', hora: x.creado ? x.creado.toDate().toISOString() : '' })),
    movIds: movAll.map(x => x.id),
    articulos: sum.articulos.map(({ nom, unidades, ingreso, costo, ganancia }) => ({ nom, unidades, ingreso, costo, ganancia })),
    personas: sum.personas, ventaIds: list.map(v => v.id), por: by(), creado: serverTimestamp()
  };
  const ids = [...list.map(v => ['ventas', v.id]), ...movAll.map(x => ['caja', x.id])];
  try {
    for (let i = 0; i < ids.length || i === 0; i += 450) {
      const b = writeBatch(db);
      if (i === 0) {
        b.set(ref, data);
        log(b, 'cierre', 'Cerró el ' + f + (numero > 1 ? ' (cierre ' + numero + ')' : '') + ': ' + pl(sum.ventas, 'venta') + ', ' + pl(sum.unidades, 'unidad', 'unidades') + ', ingresos ' + m(sum.ingresos) + ', ganancia ' + m(sum.ganancia) + ', caja chica: fondo ' + m(cj.fondo) + ', sacado ' + m(cj.retiros) + ', debía haber ' + m(esperado) + (caja === null ? '' : ', caja ' + m(caja) + ' (' + (data.diferencia === 0 ? 'cuadrada' : (data.diferencia > 0 ? 'sobran ' : 'faltan ') + m(Math.abs(data.diferencia))) + ')'));
      }
      ids.slice(i, i + 450).forEach(([col, id]) => b.update(doc(db, col, id), col === 'ventas' ? { cerrada: true, cierreId: ref.id } : { cerrado: true, cierreId: ref.id }));
      if (ids.length <= 450) { send(b); break; }
      await b.commit();
    }
    $('cCaja').value = ''; $('cNota').value = '';
    toast('Día cerrado: ' + m(sum.ingresos) + ' en ventas' + (me.rol === 'admin' ? ', ' + m(sum.ganancia) + ' de ganancia' : '') + ' · debía haber ' + m(esperado) + ' en caja');
  } catch (err) { toast(errText(err), true); }
});

/* ---------- Historial ---------- */
const kinds = { entrada: 'Entrada', venta: 'Venta', edicion: 'Edición', precio: 'Precio', borrado: 'Borrado', anulacion: 'Anulación', cierre: 'Cierre', caja: 'Caja chica', negocio: 'Negocio', usuario: 'Usuario', importacion: 'Importación', cuenta: 'Cuenta' };
function renderHistPeople() {
  const sel = $('hPer'), v = sel.value;
  const people = new Map(users.map(u => [u.uid, u.nombre]));
  hist.forEach(h => { if (!people.has(h.uid)) people.set(h.uid, h.nombre); });
  sel.innerHTML = '<option value="">Todas</option>' + [...people].sort((a, b) => String(a[1]).localeCompare(String(b[1]))).map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
  sel.value = v;
}
function renderHist() {
  renderHistPeople();
  const p = $('hPer').value, t = $('hTipo').value, q = $('hQ').value.toLowerCase().trim();
  const list = hist.filter(h => (!p || h.uid === p) && (!t || h.accion === t) && (!q || String(h.detalle).toLowerCase().includes(q)));
  $('hList').innerHTML = list.length
    ? '<ul class="hl">' + list.map(h => `<li><time>${esc(fdate(h.fecha))}</time><div><span class="k ${esc(h.accion)}">${esc(kinds[h.accion] || h.accion)}</span><b>${esc(h.nombre)}</b> · ${esc(h.detalle)}</div></li>`).join('') + '</ul>'
      + (hist.length >= 500 ? '<p class="by">Se muestran los últimos 500 movimientos.</p>' : '')
    : '<div class="empty">' + (hist.length ? 'Ningún movimiento coincide con el filtro.' : 'Todavía no hay movimientos.') + '</div>';
}
['hPer', 'hTipo', 'hQ'].forEach(i => $(i).addEventListener('input', renderHist));

/* ---------- Usuarios (administrador) ---------- */
const estados = { activo: 'Activo', pendiente: 'Pendiente', bloqueado: 'Bloqueado' };
function renderUsers() {
  const pendN = users.filter(u => u.estado === 'pendiente').length;
  $('pendN').textContent = pendN; $('pendN').hidden = !pendN;
  $('pendNote').hidden = !(me && me.rol === 'admin' && pendN);
  $('pendNote').innerHTML = '<span><b>' + pendN + (pendN === 1 ? ' persona espera' : ' personas esperan') + ' aprobación</b> para usar el sistema.</span><a href="#usuarios" style="color:var(--pr);font-weight:600">Ver usuarios</a>';
  if (!me || me.rol !== 'admin') { $('uList').innerHTML = ''; return; }
  const order = { pendiente: 0, activo: 1, bloqueado: 2 };
  const rows = users.slice().sort((a, b) => order[a.estado] - order[b.estado] || String(a.nombre).localeCompare(String(b.nombre))).map(u => {
    const self = u.uid === me.uid, id = esc(u.uid);
    const owner = u.uid === ownerUid, iOwn = me.uid === ownerUid;
    // el dueño no se toca; solo el dueño maneja a otros administradores y nombra o quita administradores
    const acts = self ? '<span class="by">Tú</span>' : owner ? '<span class="by">Dueño</span>' : (!iOwn && u.rol === 'admin') ? '<span class="by">Solo el dueño</span>' : [
      u.estado !== 'activo' ? `<button class="sm" data-u="${id}" data-a="aprobar">${u.estado === 'pendiente' ? 'Aprobar' : 'Desbloquear'}</button>` : '',
      u.estado !== 'bloqueado' ? `<button class="sm del" data-u="${id}" data-a="bloquear">Bloquear</button>` : '',
      iOwn && u.estado === 'activo' ? (u.rol === 'admin' ? `<button class="sm ghost" data-u="${id}" data-a="noadmin">Quitar administrador</button>` : `<button class="sm ghost" data-u="${id}" data-a="admin">Hacer administrador</button>`) : ''
    ].join(' ');
    return `<tr><td>${esc(u.nombre)}<br><span class="by">${esc(u.email)}</span></td><td>${u.uid === ownerUid ? 'Dueño · administrador' : u.rol === 'admin' ? 'Administrador' : 'Vendedor'}</td><td>${esc(estados[u.estado] || u.estado)}</td><td>${esc(fdate(u.creado))}</td><td class="n">${acts}</td></tr>`;
  }).join('');
  $('uList').innerHTML = `<div class="scroll"><table class="stack"><thead><tr><th>Persona</th><th>Rol</th><th>Estado</th><th>Cuenta creada</th><th class="n"></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
const appUrl = location.origin + location.pathname;
$('invUrl').textContent = appUrl;
const invText = () => 'Te invito a usar el inventario de ' + (neg.nombre || 'nuestro negocio') + '. Entra aquí, crea tu cuenta y te apruebo: ' + appUrl;
$('bInvWa').href = 'https://wa.me/?text=' + encodeURIComponent('Te invito a usar el inventario. Entra aquí, crea tu cuenta y te apruebo: ' + appUrl);
$('bInvWa').addEventListener('click', () => { $('bInvWa').href = 'https://wa.me/?text=' + encodeURIComponent(invText()); });
$('bInvCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(invText()); $('bInvCopy').textContent = 'Copiado ✓'; }
  catch (e) { $('bInvCopy').textContent = 'No se pudo copiar'; }
  setTimeout(() => { $('bInvCopy').textContent = 'Copiar enlace'; }, 2000);
};
$('uList').addEventListener('click', async e => {
  const uid = e.target.dataset.u, a = e.target.dataset.a; if (!uid || !a) return;
  const u = users.find(x => x.uid === uid); if (!u) return;
  const plan = {
    aprobar: [{ estado: 'activo' }, (u.estado === 'pendiente' ? 'Aprobó la cuenta de ' : 'Desbloqueó la cuenta de ') + u.nombre],
    bloquear: [{ estado: 'bloqueado' }, 'Bloqueó la cuenta de ' + u.nombre],
    admin: [{ rol: 'admin' }, 'Hizo administrador a ' + u.nombre],
    noadmin: [{ rol: 'usuario' }, 'Quitó el rol de administrador a ' + u.nombre]
  }[a];
  if (a === 'bloquear' && !(await ask('¿Bloquear a ' + u.nombre + '?', 'No podrá ver ni registrar nada hasta que lo desbloquees. Su historial se conserva.', 'Bloquear'))) return;
  if (a === 'admin' && !(await ask('¿Hacer administrador a ' + u.nombre + '?', 'Podrá aprobar y bloquear usuarios, cambiar los datos del negocio e importar datos. Solo tú, como dueño, puedes nombrar o quitar administradores.', 'Hacer administrador'))) return;
  const b = writeBatch(db);
  b.update(doc(db, 'usuarios', uid), plan[0]);
  log(b, 'usuario', plan[1] + ' (' + u.email + ')');
  send(b);
  toast(plan[1]);
});

/* ---------- Datos del negocio y avisos ---------- */
function stTag(st) { const mn = +neg.min || 0; return st <= 0 ? ' <span class="tag">Agotado</span>' : st <= mn ? ' <span class="tag">Poca existencia</span>' : ''; }
function renderBiz() {
  $('bName').textContent = neg.nombre || 'Mi negocio';
  $('bOwn').textContent = neg.prop ? 'Propietario(s): ' + neg.prop : '';
  document.querySelectorAll('.cur').forEach(e => { e.textContent = cur(); });
  document.title = (neg.nombre ? neg.nombre + ' · ' : '') + 'Inventario y Ganancias';
  try { localStorage.setItem('inventario-negocio', neg.nombre || ''); } catch (e) {}
}
function renderLow() {
  const mn = +neg.min || 0, low = items.map(it => ({ it, st: calc(it).stock })).filter(x => x.st <= mn);
  if (!low.length) { $('lowNote').hidden = true; return; }
  $('lowNote').hidden = false;
  $('lowNote').innerHTML = '<span><b>' + low.length + (low.length === 1 ? ' artículo necesita' : ' artículos necesitan') + ' reponerse:</b> ' + low.map(x => esc(x.it.nom) + ' (' + x.st + ')').join(', ') + '</span><a href="#entrada" class="nv" style="color:var(--cr);font-weight:600">Ir a Entrada</a>';
}
function panel(id, btn, open) { $(id).hidden = !open; $(btn).setAttribute('aria-expanded', String(open)); }
function openBiz(o) {
  panel('fBiz', 'bEdit', o);
  if (!o) return;
  panel('pBk', 'bBk', false);
  $('nNom').value = neg.nombre; $('nProp').value = neg.prop; $('nMin').value = neg.min;
  if (![...$('nMon').options].some(op => op.value === neg.moneda)) $('nMon').add(new Option(neg.moneda, neg.moneda));
  $('nMon').value = neg.moneda;
  const admin = me && me.rol === 'admin';
  ['nNom', 'nProp', 'nMon', 'nMin'].forEach(i => { $(i).disabled = !admin; });
  $('fBiz').querySelector('button[type=submit]').hidden = !admin;
  $('nErr').textContent = admin ? '' : 'Solo un administrador puede cambiar estos datos.';
  $('nErr').hidden = admin;
}
$('bEdit').onclick = () => openBiz($('fBiz').hidden);
$('bBizX').onclick = () => openBiz(false);
$('fBiz').addEventListener('submit', e => {
  e.preventDefault();
  if (me.rol !== 'admin') return;
  const nv = { nombre: $('nNom').value.trim().slice(0, 80), prop: $('nProp').value.trim().slice(0, 160), moneda: ($('nMon').value || '$').slice(0, 6), min: Math.floor(num($('nMin').value)) };
  const ch = [];
  if (nv.nombre !== neg.nombre) ch.push('nombre «' + nv.nombre + '»');
  if (nv.prop !== neg.prop) ch.push('propietarios «' + nv.prop + '»');
  if (nv.moneda !== neg.moneda) ch.push('moneda ' + nv.moneda);
  if (nv.min !== neg.min) ch.push('aviso de existencia en ' + nv.min);
  openBiz(false);
  if (!ch.length) return;
  const b = writeBatch(db);
  b.set(doc(db, 'config', 'negocio'), { ...nv, ...firma() });
  log(b, 'negocio', 'Cambió los datos del negocio: ' + ch.join(', '));
  send(b);
});

/* ---------- Copias, informes e importación ---------- */
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fileSlug = () => (neg.nombre || 'inventario').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'inventario';
const bkMsg = (t, bad) => { $('bkMsg').textContent = t; $('bkMsg').style.color = bad ? 'var(--cr)' : 'var(--pr)'; };
$('bBk').onclick = () => { const o = $('pBk').hidden; panel('pBk', 'bBk', o); if (o) { panel('fBiz', 'bEdit', false); bkMsg(''); } };
$('bBkX').onclick = () => panel('pBk', 'bBk', false);
const plain = o => JSON.parse(JSON.stringify(o, (k, v) => (v && typeof v.toDate === 'function') ? v.toDate().toISOString() : v));
$('bExport').onclick = () => {
  const data = { app: 'inventario-ganancias', version: 2, exportado: new Date().toISOString(), exportadoPor: me.nombre,
    neg: { nombre: neg.nombre, prop: neg.prop, moneda: neg.moneda, min: neg.min },
    items: plain(items), ventas: plain(ventas.filter(v => !v.anulada && allItems.get(v.item) && !allItems.get(v.item).borrado)) };
  download(fileSlug() + '-copia-' + today() + '.json', JSON.stringify(data, null, 2), 'application/json');
  bkMsg('Copia descargada. Guárdala en un lugar seguro.');
};
$('bCsv').onclick = () => {
  const q = v => { const s = String(v); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  download(fileSlug() + '-informe-' + today() + '.csv', '﻿' + [repHead, ...repRows()].map(r => r.map(q).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  bkMsg('Informe descargado. Se abre con Excel, Google Sheets o Numbers.');
};
async function importData(text) {
  if (me.rol !== 'admin') { bkMsg('Solo un administrador puede importar datos.', true); return; }
  let d;
  try { d = JSON.parse(text); } catch (e) { d = null; }
  if (!d || !Array.isArray(d.items)) { bkMsg('Ese texto o archivo no es una copia válida del inventario.', true); return; }
  const src = d.items.filter(x => x && typeof x === 'object' && !x.borrado);
  if (!src.length) { bkMsg('La copia no tiene artículos.', true); return; }
  const srcV = (Array.isArray(d.ventas) ? d.ventas : []).filter(v => v && !v.anulada);
  if (!(await ask('¿Importar ' + src.length + ' artículos y ' + srcV.length + ' ventas?', 'Se agregarán a lo que ya hay en el inventario. Quedará anotado en el historial.', 'Importar'))) return;
  const ops = [];
  const idMap = new Map();
  const sold = new Map();
  srcV.forEach(v => sold.set(String(v.item), (sold.get(String(v.item)) || 0) + Math.floor(num(v.cant, 1))));
  src.forEach(x => {
    const ref = doc(collection(db, 'items'));
    idMap.set(String(x.id), ref.id);
    const cant = Math.max(1, Math.floor(num(x.cant)));
    ops.push(b => b.set(ref, {
      nom: String(x.nom || 'Sin nombre').slice(0, 80), cant, costo: round2(num(x.costo)), tr: round2(num(x.tr)), margen: round2(num(x.margen)),
      fecha: /^\d{4}-\d{2}-\d{2}$/.test(x.fecha) ? x.fecha : today(),
      vendidos: Math.min(cant, sold.get(String(x.id)) || 0), borrado: false,
      creadoPor: by(), creado: serverTimestamp(), ...firma()
    }));
  });
  srcV.forEach(v => {
    const nid = idMap.get(String(v.item)); if (!nid) return;
    const it = src.find(x => String(x.id) === String(v.item));
    ops.push(b => b.set(doc(collection(db, 'ventas')), {
      item: nid, itemNom: String(it.nom || '').slice(0, 80), cant: Math.max(1, Math.floor(num(v.cant, 1))), precio: round2(num(v.precio)),
      costoUnit: round2(((Math.max(1, Math.floor(num(it.cant))) * num(it.costo)) + num(it.tr)) / Math.max(1, Math.floor(num(it.cant)))), fecha: /^\d{4}-\d{2}-\d{2}$/.test(v.fecha) ? v.fecha : today(), anulada: false, por: by(), creado: serverTimestamp()
    }));
  });
  if (d.neg && d.neg.nombre && !neg.nombre) {
    ops.push(b => b.set(doc(db, 'config', 'negocio'), {
      nombre: String(d.neg.nombre).slice(0, 80), prop: String(d.neg.prop || '').slice(0, 160),
      moneda: String(d.neg.moneda || '$').slice(0, 6), min: Math.floor(num(d.neg.min ?? 5)), ...firma()
    }));
  }
  bkMsg('Importando…');
  try {
    for (let i = 0; i < ops.length; i += 400) {
      const b = writeBatch(db);
      ops.slice(i, i + 400).forEach(f => f(b));
      if (i + 400 >= ops.length) log(b, 'importacion', 'Importó ' + src.length + ' artículos y ' + srcV.length + ' ventas desde una copia');
      await b.commit();
    }
    bkMsg('Listo: se importaron ' + src.length + ' artículos y ' + srcV.length + ' ventas.');
  } catch (e) { bkMsg(errText(e), true); }
}
$('iFile').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(importData).catch(() => bkMsg('No se pudo leer el archivo.', true));
  e.target.value = '';
});
$('bPaste').onclick = () => importData($('tPaste').value.trim());

function render() {
  if (!me) return;
  renderBiz(); renderLow(); renderTop(); renderIn(); renderOut(); renderRep(); renderUsers(); renderCierre();
}

/* ---------- Pestañas ---------- */
const tabs = ['entrada', 'salida', 'ganancias', 'cierre', 'historial', 'usuarios'];
function route() {
  let h = location.hash.slice(1);
  const adm = me && me.rol === 'admin';
  // El vendedor solo ve Salida y Cierre
  const ok = adm ? tabs : ['salida', 'cierre'];
  if (!ok.includes(h)) h = adm ? 'entrada' : 'salida';
  tabs.forEach(x => {
    $(x).hidden = x !== h;
    const a = document.querySelector('nav a[data-t="' + x + '"]');
    if (x === h) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // en la computadora, el cursor queda listo para el lector de código de barras
  if (h === 'salida' && matchMedia('(pointer:fine)').matches) setTimeout(() => $('qsCod').focus(), 0);
}
addEventListener('hashchange', route);

/* Nombre del negocio en la pantalla de entrada (guardado de la última visita) */
try { const n = localStorage.getItem('inventario-negocio'); if (n) $('aBiz').textContent = n; } catch (e) {}

/* ---------- Apariencia: oscuro, claro o automático ---------- */
const themes = ['dark', 'light', 'auto'], themeName = { dark: 'oscuro', light: 'claro', auto: 'automático' };
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  $('bTheme').textContent = 'Tema: ' + themeName[t];
  const bar = getComputedStyle(document.documentElement).getPropertyValue('--hd').trim();
  document.querySelector('meta[name=theme-color]').setAttribute('content', bar || '#15181b');
  try { localStorage.setItem('inventario-tema', t); } catch (e) {}
}
applyTheme(themes.includes(document.documentElement.dataset.theme) ? document.documentElement.dataset.theme : 'dark');
$('bTheme').onclick = () => applyTheme(themes[(themes.indexOf(document.documentElement.dataset.theme) + 1) % themes.length]);
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme(document.documentElement.dataset.theme));

/* ---------- Instalación y modo sin internet ---------- */
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('bInstall').hidden = false; });
$('bInstall').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; $('bInstall').hidden = true; };
addEventListener('appinstalled', () => { $('bInstall').hidden = true; });
// El service worker se registra en index.html (así funciona aunque este código falle)

/* En el teléfono las tablas se muestran como fichas: cada dato lleva el nombre de su columna */
function labelTables() {
  document.querySelectorAll('table.stack').forEach(t => {
    const hs = [...t.querySelectorAll('thead th')].map(th => th.textContent.trim());
    t.querySelectorAll('tbody tr, tfoot tr').forEach(tr => [...tr.cells].forEach((td, i) => { if (hs[i] && td.dataset.l !== hs[i]) td.dataset.l = hs[i]; }));
  });
}
let labelT = 0;
new MutationObserver(() => { cancelAnimationFrame(labelT); labelT = requestAnimationFrame(labelTables); }).observe(document.body, { childList: true, subtree: true });
