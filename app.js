/* Inventario y Ganancias
   Todo se guarda en localStorage de este dispositivo. Sin servidor. */
'use strict';
(() => {
const KEY = 'inventario-v1';
const BK_KEY = 'inventario-ultima-copia';
const VERSION = 1;

const nf = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = (v, min = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.max(min, n) : min; };
const clone = o => JSON.parse(JSON.stringify(o));

const defNeg = () => ({ nombre: '', prop: '', moneda: '$', min: 5 });
const sample = () => ({
  sample: true, neg: defNeg(),
  items: [
    { id: 's1', nom: 'Camiseta algodón (ejemplo)', cant: 40, costo: 4.5, tr: 30, margen: 60, fecha: today() },
    { id: 's2', nom: 'Gorra bordada (ejemplo)', cant: 25, costo: 6, tr: 15, margen: 45, fecha: today() },
    { id: 's3', nom: 'Botella térmica (ejemplo)', cant: 12, costo: 9.75, tr: 18, margen: 35, fecha: today() }
  ],
  ventas: [
    { id: 'v1', item: 's1', cant: 15, precio: 8, fecha: today() },
    { id: 'v2', item: 's2', cant: 6, precio: 9.5, fecha: today() }
  ]
});

/* Limpia y valida datos (de localStorage o de un archivo importado) */
function normalize(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.items)) return null;
  const items = d.items.filter(x => x && typeof x === 'object').map(x => ({
    id: String(x.id || uid()),
    nom: String(x.nom ?? '').slice(0, 80) || 'Sin nombre',
    cant: Math.floor(num(x.cant)),
    costo: num(x.costo),
    tr: num(x.tr),
    margen: num(x.margen),
    fecha: /^\d{4}-\d{2}-\d{2}$/.test(x.fecha) ? x.fecha : today()
  }));
  const ids = new Set(items.map(i => i.id));
  const ventas = (Array.isArray(d.ventas) ? d.ventas : []).filter(v => v && ids.has(String(v.item))).map(v => ({
    id: String(v.id || uid()), item: String(v.item),
    cant: Math.floor(num(v.cant, 1)), precio: num(v.precio),
    fecha: /^\d{4}-\d{2}-\d{2}$/.test(v.fecha) ? v.fecha : today()
  }));
  const n = d.neg && typeof d.neg === 'object' ? d.neg : {};
  const neg = {
    nombre: String(n.nombre ?? '').slice(0, 80),
    prop: String(n.prop ?? '').slice(0, 160),
    moneda: String(n.moneda || '$').slice(0, 6),
    min: Math.floor(num(n.min ?? 5))
  };
  const out = { v: VERSION, neg, items, ventas };
  if (d.sample) out.sample = true;
  return out;
}

let S = null;
try { S = normalize(JSON.parse(localStorage.getItem(KEY))); } catch (e) { S = null; }
const firstRun = !S;
if (!S) S = normalize(sample());

let editId = null, undo = null;
const fresh = () => ({ v: VERSION, items: [], ventas: [], neg: S.neg });
const cur = () => S.neg.moneda || '$';
const m = v => (v < 0 ? '-' : '') + cur() + nf.format(Math.abs(v || 0));

const calc = it => {
  const compra = it.cant * it.costo, total = compra + (+it.tr || 0), unit = it.cant ? total / it.cant : 0;
  const precio = unit * (1 + (+it.margen || 0) / 100), gu = precio - unit;
  const vs = S.ventas.filter(v => v.item === it.id);
  const vend = vs.reduce((a, v) => a + v.cant, 0);
  const real = vs.reduce((a, v) => a + (v.precio - unit) * v.cant, 0);
  const ingreso = vs.reduce((a, v) => a + v.precio * v.cant, 0);
  return { compra, total, unit, precio, gu, vend, stock: it.cant - vend, esperada: gu * it.cant, real, ingreso };
};

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(S));
    syncText();
  } catch (e) {
    $('sync').textContent = 'No se pudo guardar: el almacenamiento está lleno o bloqueado';
  }
}
function syncText() {
  let last = null;
  try { last = localStorage.getItem(BK_KEY); } catch (e) {}
  if (S.sample || !S.items.length) { $('sync').textContent = 'Guardado en este dispositivo'; return; }
  if (!last) { $('sync').textContent = 'Guardado en este dispositivo · aún no hay copia de seguridad'; return; }
  const days = Math.floor((Date.now() - Number(last)) / 864e5);
  $('sync').textContent = 'Guardado en este dispositivo · última copia ' + (days < 1 ? 'hoy' : days === 1 ? 'ayer' : 'hace ' + days + ' días');
}
function commit() { save(); render(); }

function toast(msg, prev) {
  undo = prev || null;
  $('tMsg').textContent = msg;
  $('tUndo').hidden = !undo;
  $('toast').hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { $('toast').hidden = true; undo = null; }, 6000);
}
$('tUndo').onclick = () => { if (undo) { S = undo; undo = null; commit(); } $('toast').hidden = true; };

/* ---------- Entrada ---------- */
const fv = () => ({
  nom: $('iNom').value.trim(),
  cant: Math.floor(num($('iCant').value)),
  costo: num($('iCosto').value),
  tr: num($('iTr').value),
  fecha: $('iFecha').value || today()
});
function live() {
  const v = fv(), c = calc({ ...v, id: '_' });
  $('rCalc').textContent = v.cant + ' × ' + m(v.costo);
  $('rCompra').textContent = m(c.compra);
  $('rTot').textContent = m(c.compra);
  $('rTr').textContent = m(v.tr);
  $('rAll').textContent = m(c.total);
  $('rUnit').textContent = m(c.unit);
}
['iCant', 'iCosto', 'iTr'].forEach(i => $(i).addEventListener('input', live));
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
  if (editId) {
    const it = S.items.find(x => x.id === editId);
    if (it) {
      const vend = calc(it).vend;
      if (v.cant < vend) { inErr('Ya se vendieron ' + vend + ' unidades de este artículo; la cantidad no puede ser menor.'); return; }
      Object.assign(it, v);
    }
  } else {
    if (S.sample) S = fresh();
    S.items.unshift({ id: uid(), margen: 30, ...v });
  }
  resetForm(); commit();
});

const match = (it, q) => !q || it.nom.toLowerCase().includes(q.toLowerCase().trim());

function renderIn() {
  if (!S.items.length) { $('tIn').innerHTML = '<div class="empty">Aún no hay artículos. Agrega el primero con el formulario.</div>'; return; }
  const q = $('qIn').value;
  const list = S.items.filter(it => match(it, q));
  if (!list.length) { $('tIn').innerHTML = '<div class="empty">Ningún artículo coincide con la búsqueda.</div>'; return; }
  const T = { compra: 0, tr: 0, total: 0 };
  const rows = list.map(it => {
    const c = calc(it); T.compra += c.compra; T.tr += +it.tr || 0; T.total += c.total;
    return `<tr><td>${esc(it.nom)}<br><small style="color:var(--mut)">${esc(it.fecha)}</small></td><td class="n">${it.cant}</td><td class="n">${m(it.costo)}</td><td class="n">${m(c.compra)}</td><td class="n">${m(it.tr)}</td><td class="n">${m(c.unit)}</td><td class="n">${c.stock}${stTag(c.stock)}</td><td class="n"><button class="sm ghost" data-ed="${esc(it.id)}">Editar</button> <button class="sm del" data-rm="${esc(it.id)}">Borrar</button></td></tr>`;
  }).join('');
  $('tIn').innerHTML = `<div class="scroll"><table class="stack"><thead><tr><th>Artículo</th><th class="n">Cantidad</th><th class="n">Costo unidad</th><th class="n">Total gastado</th><th class="n">Transporte</th><th class="n">Costo real unidad</th><th class="n">Existencia</th><th class="n"></th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>Totales${q ? ' (filtrados)' : ''}</td><td></td><td></td><td class="n">${m(T.compra)}</td><td class="n">${m(T.tr)}</td><td class="n">${m(T.total)}</td><td></td><td></td></tr></tfoot></table></div>`;
}
$('qIn').addEventListener('input', renderIn);
$('tIn').addEventListener('click', e => {
  const ed = e.target.dataset.ed, rm = e.target.dataset.rm;
  if (ed) {
    const it = S.items.find(x => x.id === ed); if (!it) return;
    editId = ed; inErr('');
    $('iNom').value = it.nom; $('iCant').value = it.cant; $('iCosto').value = it.costo; $('iTr').value = it.tr; $('iFecha').value = it.fecha;
    $('fTitle').textContent = 'Editando: ' + it.nom;
    $('bSave').textContent = 'Guardar cambios';
    $('bCancel').hidden = false;
    live();
    $('fIn').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (rm) {
    const prev = clone(S), it = S.items.find(x => x.id === rm);
    S.items = S.items.filter(x => x.id !== rm);
    S.ventas = S.ventas.filter(v => v.item !== rm);
    if (editId === rm) resetForm();
    commit();
    toast('Se borró «' + (it ? it.nom : '') + '» y sus ventas', prev);
  }
});

/* ---------- Salida ---------- */
function renderOut() {
  const q = $('qOut').value;
  const list = S.items.filter(it => match(it, q));
  if (!S.items.length) $('cards').innerHTML = '<div class="empty">Agrega artículos en Entrada para ponerles precio de venta.</div>';
  else if (!list.length) $('cards').innerHTML = '<div class="empty">Ningún artículo coincide con la búsqueda.</div>';
  else $('cards').innerHTML = list.map(it => {
    const c = calc(it), id = esc(it.id);
    return `<div class="card" data-id="${id}"><h3>${esc(it.nom)}</h3><div class="meta">Costo real ${m(c.unit)} por unidad · existencia ${c.stock} de ${it.cant}${stTag(c.stock)}</div>
  <label for="mg-${id}">Porcentaje de ganancia</label>
  <div class="mg"><input type="range" min="0" max="200" step="1" value="${Math.min(200, +it.margen || 0)}" data-mr aria-label="Porcentaje de ganancia"><input type="number" id="mg-${id}" min="0" step="0.5" value="${+it.margen || 0}" data-mn inputmode="decimal"></div>
  <div class="price"><span>Precio de venta<br><small style="color:var(--mut)" data-gu>Ganas ${m(c.gu)} por unidad</small></span><b data-p>${m(c.precio)}</b></div>
  <div class="sale"><label>Cantidad vendida<input type="number" min="1" step="1" max="${Math.max(0, c.stock)}" value="1" data-sc inputmode="numeric"></label><label>Precio cobrado (${esc(cur())})<input type="number" min="0" step="0.01" value="${c.precio.toFixed(2)}" data-sp inputmode="decimal"></label><button class="sm" data-sell ${c.stock < 1 ? 'disabled' : ''}>Registrar venta</button></div>
  <div class="warn" data-w hidden></div></div>`;
  }).join('');

  if (!S.ventas.length) { $('tVen').innerHTML = '<div class="empty">Todavía no hay ventas registradas.</div>'; return; }
  const rows = S.ventas.slice().reverse().map(v => {
    const it = S.items.find(x => x.id === v.item); if (!it) return '';
    const c = calc(it), g = (v.precio - c.unit) * v.cant;
    return `<tr><td>${esc(v.fecha)}</td><td>${esc(it.nom)}</td><td class="n">${v.cant}</td><td class="n">${m(v.precio)}</td><td class="n">${m(v.precio * v.cant)}</td><td class="n ${g < 0 ? 'neg' : 'pos'}">${m(g)}</td><td class="n"><button class="sm del" data-rv="${esc(v.id)}">Anular</button></td></tr>`;
  }).join('');
  $('tVen').innerHTML = `<div class="scroll"><table class="stack"><thead><tr><th>Fecha</th><th>Artículo</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Ingreso</th><th class="n">Ganancia</th><th class="n"></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
$('qOut').addEventListener('input', renderOut);

function setMargin(card, val, from) {
  const it = S.items.find(x => x.id === card.dataset.id); if (!it) return;
  it.margen = num(val);
  const c = calc(it);
  if (from !== 'r') card.querySelector('[data-mr]').value = Math.min(200, it.margen);
  if (from !== 'n') card.querySelector('[data-mn]').value = it.margen;
  card.querySelector('[data-p]').textContent = m(c.precio);
  card.querySelector('[data-gu]').textContent = 'Ganas ' + m(c.gu) + ' por unidad';
  card.querySelector('[data-sp]').value = c.precio.toFixed(2);
  card.querySelector('[data-w]').hidden = true;
  save(); renderTop(); renderRep();
}
function cardWarn(card, t) { const w = card.querySelector('[data-w]'); w.textContent = t || ''; w.hidden = !t; }
$('cards').addEventListener('input', e => {
  const card = e.target.closest('.card'); if (!card) return;
  if (e.target.matches('[data-mr]')) setMargin(card, e.target.value, 'r');
  if (e.target.matches('[data-mn]')) setMargin(card, e.target.value, 'n');
  if (e.target.matches('[data-sp]')) {
    const it = S.items.find(x => x.id === card.dataset.id);
    if (it) cardWarn(card, +e.target.value < calc(it).unit ? 'Ese precio está por debajo del costo real: venderías con pérdida.' : '');
  }
});
$('cards').addEventListener('click', e => {
  if (!e.target.matches('[data-sell]')) return;
  const card = e.target.closest('.card'), it = S.items.find(x => x.id === card.dataset.id); if (!it) return;
  const c = calc(it);
  const q = Math.floor(num(card.querySelector('[data-sc]').value));
  const p = num(card.querySelector('[data-sp]').value);
  if (q < 1) { cardWarn(card, 'La cantidad vendida debe ser 1 o más.'); return; }
  if (q > c.stock) { cardWarn(card, 'Solo quedan ' + c.stock + ' en existencia.'); card.querySelector('[data-sc]').value = c.stock; return; }
  const prev = clone(S);
  if (S.sample) delete S.sample;
  S.ventas.push({ id: uid(), item: it.id, cant: q, precio: p, fecha: today() });
  commit();
  toast('Venta registrada: ' + q + ' × ' + it.nom, prev);
});
$('tVen').addEventListener('click', e => {
  const rv = e.target.dataset.rv; if (!rv) return;
  const prev = clone(S);
  S.ventas = S.ventas.filter(v => v.id !== rv);
  commit();
  toast('Venta anulada', prev);
});

/* ---------- Ganancias ---------- */
function totals() {
  const t = { inv: 0, stock: 0, esp: 0, real: 0, ing: 0, compra: 0, tr: 0 };
  S.items.forEach(it => {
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
  const t = totals(), list = S.items.map(it => ({ it, c: calc(it) })).sort((a, b) => b.c.esperada - a.c.esperada);
  $('pName').textContent = S.neg.nombre || 'Mi negocio';
  $('pOwn').textContent = S.neg.prop ? 'Propietario(s): ' + S.neg.prop : '';
  $('pDate').textContent = 'Fecha: ' + today();
  if (!list.length) {
    $('gTitle').textContent = 'Informe de ganancias';
    $('gLead').textContent = 'Cuando agregues artículos verás aquí cuánto le ganas a cada uno.';
    $('bars').innerHTML = '<div class="empty">Sin datos todavía.</div>';
    $('tRep').innerHTML = '';
    return;
  }
  const top = list[0];
  $('gTitle').textContent = 'Ganancia esperada: ' + m(t.esp) + (t.inv ? ' (' + nf.format(t.esp / t.inv * 100) + '% sobre lo invertido)' : '');
  $('gLead').textContent = '«' + top.it.nom + '» es el que más deja (' + m(top.c.esperada) + ' si vendes todo el lote). De lo vendido hasta hoy ya ganaste ' + m(t.real) + ' sobre ' + m(t.ing) + ' de ingresos.';
  const max = Math.max(...list.map(x => Math.max(x.c.esperada, x.c.real, 0)), 1);
  $('bars').innerHTML = list.map(({ it, c }) => `<div class="bar"><span>${esc(it.nom)}</span><div class="tr"><i style="width:${Math.max(0, c.esperada) / max * 100}%"></i><i class="r" style="width:${Math.max(0, c.real) / max * 100}%"></i></div><span class="v">${m(c.esperada)}</span></div>`).join('');
  const rows = list.map(({ it, c }) => `<tr><td>${esc(it.nom)}</td><td class="n">${it.cant}</td><td class="n">${m(c.compra)}</td><td class="n">${m(it.tr)}</td><td class="n">${m(c.unit)}</td><td class="n">${nf.format(+it.margen || 0)}%</td><td class="n">${m(c.precio)}</td><td class="n">${m(c.gu)}</td><td class="n pos">${m(c.esperada)}</td><td class="n">${c.vend}</td><td class="n ${c.real < 0 ? 'neg' : 'pos'}">${m(c.real)}</td></tr>`).join('');
  $('tRep').innerHTML = `<table class="stack"><thead><tr><th>Artículo</th><th class="n">Cant.</th><th class="n">Compra</th><th class="n">Transporte</th><th class="n">Costo unidad</th><th class="n">Margen</th><th class="n">Precio venta</th><th class="n">Ganancia unidad</th><th class="n">Ganancia esperada</th><th class="n">Vendidos</th><th class="n">Ganancia realizada</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>Total</td><td></td><td class="n">${m(t.compra)}</td><td class="n">${m(t.tr)}</td><td></td><td></td><td></td><td></td><td class="n">${m(t.esp)}</td><td></td><td class="n">${m(t.real)}</td></tr></tfoot></table>`;
}

const repHead = ['Artículo', 'Cantidad', 'Compra', 'Transporte', 'Costo unidad', 'Margen %', 'Precio venta', 'Ganancia unidad', 'Ganancia esperada', 'Vendidos', 'Ganancia realizada'];
function repRows() {
  const t = totals(), f = n => (+n).toFixed(2);
  return [
    ...S.items.map(it => { const c = calc(it); return [it.nom, it.cant, f(c.compra), f(it.tr), f(c.unit), it.margen, f(c.precio), f(c.gu), f(c.esperada), c.vend, f(c.real)]; }),
    ['TOTAL', '', f(t.compra), f(t.tr), '', '', '', '', f(t.esp), '', f(t.real)]
  ];
}
$('bCopy').onclick = async () => {
  const n = S.neg;
  const lines = [(n.nombre || 'Mi negocio') + ' — Informe de ganancias', ...(n.prop ? ['Propietario(s): ' + n.prop] : []), 'Fecha: ' + today() + '   Moneda: ' + cur(), '', repHead.join('\t'), ...repRows().map(r => r.join('\t'))];
  try { await navigator.clipboard.writeText(lines.join('\n')); $('bCopy').textContent = 'Copiado ✓'; }
  catch (e) { $('bCopy').textContent = 'No se pudo copiar'; }
  setTimeout(() => { $('bCopy').textContent = 'Copiar informe'; }, 2000);
};
$('bPrint').onclick = () => window.print();

/* ---------- Datos del negocio y avisos ---------- */
function stTag(st) { const mn = +S.neg.min || 0; return st <= 0 ? ' <span class="tag">Agotado</span>' : st <= mn ? ' <span class="tag">Poca existencia</span>' : ''; }
function renderBiz() {
  const n = S.neg;
  $('bName').textContent = n.nombre || 'Mi negocio';
  $('bOwn').textContent = n.prop ? 'Propietario(s): ' + n.prop : '';
  document.querySelectorAll('.cur').forEach(e => { e.textContent = cur(); });
  document.title = (n.nombre ? n.nombre + ' · ' : '') + 'Inventario y Ganancias';
}
function renderLow() {
  const mn = +S.neg.min || 0, low = S.items.map(it => ({ it, st: calc(it).stock })).filter(x => x.st <= mn);
  if (!low.length) { $('lowNote').hidden = true; return; }
  $('lowNote').hidden = false;
  $('lowNote').innerHTML = '<span><b>' + low.length + (low.length === 1 ? ' artículo necesita' : ' artículos necesitan') + ' reponerse:</b> ' + low.map(x => esc(x.it.nom) + ' (' + x.st + ')').join(', ') + '</span><a href="#entrada" style="color:var(--cr);font-weight:600">Ir a Entrada</a>';
}
function panel(id, btn, open) {
  $(id).hidden = !open; $(btn).setAttribute('aria-expanded', String(open));
}
function openBiz(o) {
  panel('fBiz', 'bEdit', o);
  if (!o) return;
  panel('pBk', 'bBk', false);
  const n = S.neg;
  $('nNom').value = n.nombre; $('nProp').value = n.prop; $('nMin').value = n.min;
  if (![...$('nMon').options].some(op => op.value === n.moneda)) $('nMon').add(new Option(n.moneda, n.moneda));
  $('nMon').value = n.moneda;
  $('nNom').focus();
}
$('bEdit').onclick = () => openBiz($('fBiz').hidden);
$('bBizX').onclick = () => openBiz(false);
$('fBiz').addEventListener('submit', e => {
  e.preventDefault();
  S.neg = { nombre: $('nNom').value.trim(), prop: $('nProp').value.trim(), moneda: $('nMon').value || '$', min: Math.floor(num($('nMin').value)) };
  openBiz(false); commit(); live();
});

/* ---------- Copia de seguridad ---------- */
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const slug = () => (S.neg.nombre || 'inventario').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'inventario';
const bkMsg = (t, bad) => { $('bkMsg').textContent = t; $('bkMsg').style.color = bad ? 'var(--cr)' : 'var(--pr)'; };
$('bBk').onclick = () => { const o = $('pBk').hidden; panel('pBk', 'bBk', o); if (o) { panel('fBiz', 'bEdit', false); bkMsg(''); } };
$('bBkX').onclick = () => panel('pBk', 'bBk', false);
$('bExport').onclick = () => {
  download(slug() + '-copia-' + today() + '.json', JSON.stringify({ ...S, exportado: new Date().toISOString() }, null, 2), 'application/json');
  try { localStorage.setItem(BK_KEY, String(Date.now())); } catch (e) {}
  syncText();
  bkMsg('Copia descargada. Guárdala en un lugar seguro.');
};
$('bCsv').onclick = () => {
  const q = v => { const s = String(v); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = [repHead, ...repRows()].map(r => r.map(q).join(',')).join('\r\n');
  download(slug() + '-informe-' + today() + '.csv', '﻿' + csv, 'text/csv;charset=utf-8');
  bkMsg('Informe descargado. Se abre con Excel, Google Sheets o Numbers.');
};
function restore(text) {
  let d;
  try { d = normalize(JSON.parse(text)); } catch (e) { d = null; }
  if (!d) { bkMsg('Ese archivo no es una copia válida del inventario.', true); return; }
  const prev = clone(S);
  delete d.sample;
  S = d; commit(); live();
  const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  bkMsg('Datos restaurados: ' + pl(d.items.length, 'artículo') + ' y ' + pl(d.ventas.length, 'venta') + '.');
  toast('Datos restaurados', prev);
}
$('iFile').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(restore).catch(() => bkMsg('No se pudo leer el archivo.', true));
  e.target.value = '';
});
$('bPaste').onclick = () => restore($('tPaste').value.trim());

$('clearSample').onclick = () => { const prev = clone(S); S = fresh(); commit(); toast('Ejemplos borrados', prev); };

function render() {
  $('sampleNote').hidden = !S.sample;
  renderBiz(); renderLow(); renderTop(); renderIn(); renderOut(); renderRep();
}

/* ---------- Pestañas ---------- */
const tabs = ['entrada', 'salida', 'ganancias'];
function route() {
  const h = location.hash.slice(1), t = tabs.includes(h) ? h : 'entrada';
  tabs.forEach(x => {
    $(x).hidden = x !== t;
    const a = document.querySelector('nav a[data-t="' + x + '"]');
    if (x === t) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}
addEventListener('hashchange', route);
addEventListener('beforeprint', () => { if (location.hash !== '#ganancias') { location.hash = 'ganancias'; route(); } });

/* Otra pestaña abierta cambió los datos: recargar */
addEventListener('storage', e => {
  if (e.key !== KEY) return;
  try { const d = normalize(JSON.parse(e.newValue)); if (d) { S = d; render(); live(); } } catch (err) {}
});

resetForm(); route(); render(); syncText();
if (firstRun) { save(); openBiz(true); }

/* ---------- Instalación y modo sin internet ---------- */
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('bInstall').hidden = false; });
$('bInstall').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; $('bInstall').hidden = true; };
addEventListener('appinstalled', () => { $('bInstall').hidden = true; });
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
