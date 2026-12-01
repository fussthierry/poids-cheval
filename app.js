'use strict';

/* =========================================================
   Poids du cheval — formule de Martin-Rosset (IFCE)
   Poids (kg) = 4,3 × TP (cm) + 3 × HG (cm) − 785
   ========================================================= */

const TP_MIN = 120, TP_MAX = 250;
const HG_MIN = 100, HG_MAX = 190;

const $app = document.getElementById('app');
const $title = document.getElementById('title');
const $back = document.getElementById('btn-back');
const $logo = document.getElementById('logo');
const $toast = document.getElementById('toast');

function estimerPoids(tp, hg) {
  return Math.round(4.3 * tp + 3 * hg - 785);
}

/* ---------- Utilitaires ---------- */

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function parseNum(v) {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return parseFloat(s);
}

function fmtNum(n) { return String(n).replace('.', ','); }

function today() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* stockage indisponible */ } }

let toastTimer;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 2800);
}

function sortMeasures(ms) {
  return ms.slice().sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

/* ---------- IndexedDB ---------- */

const DB_NAME = 'poids-cheval';
const DB_VERSION = 1;
let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('horses')) {
          db.createObjectStore('horses', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('measures')) {
          const s = db.createObjectStore('measures', { keyPath: 'id', autoIncrement: true });
          s.createIndex('horseId', 'horseId');
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}

function reqP(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function store(name, mode = 'readonly') {
  const db = await openDB();
  return db.transaction(name, mode).objectStore(name);
}

const DB = {
  all: async name => reqP((await store(name)).getAll()),
  get: async (name, id) => reqP((await store(name)).get(id)),
  put: async (name, value) => reqP((await store(name, 'readwrite')).put(value)),
  del: async (name, id) => reqP((await store(name, 'readwrite')).delete(id)),
  measuresOf: async horseId => reqP((await store('measures')).index('horseId').getAll(horseId)),

  async deleteHorse(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = db.transaction(['horses', 'measures'], 'readwrite');
      t.objectStore('horses').delete(id);
      const cur = t.objectStore('measures').index('horseId').openCursor(IDBKeyRange.only(id));
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) { c.delete(); c.continue(); }
      };
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  },

  async replaceAll(horses, measures) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = db.transaction(['horses', 'measures'], 'readwrite');
      const hs = t.objectStore('horses');
      const ms = t.objectStore('measures');
      hs.clear();
      ms.clear();
      horses.forEach(h => hs.put(h));
      measures.forEach(m => ms.put(m));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
};

/* ---------- Navigation ---------- */

let backTarget = '#/';

function setHeader(title, back) {
  $title.textContent = title;
  document.title = title === 'Poids du cheval' ? title : `${title} – Poids du cheval`;
  $back.hidden = !back;
  $logo.hidden = !!back;
  backTarget = back || '#/';
}

$back.addEventListener('click', () => { location.hash = backTarget; });

window.addEventListener('hashchange', () => {
  editingMeasureId = null; // quitter une page annule une modification de mesure en cours
  render(true);
});

async function render(scrollTop = false) {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  try {
    if (parts[0] === 'nouveau') await viewHorseForm(null);
    else if (parts[0] === 'cheval' && parts[1]) {
      const id = Number(parts[1]);
      if (parts[2] === 'modifier') await viewHorseForm(id);
      else await viewHorse(id);
    } else await viewHome();
  } catch (e) {
    console.error(e);
    setHeader('Erreur', '#/');
    $app.innerHTML = `<div class="card"><p>Une erreur est survenue : ${esc(e.message || e)}</p>
      <p class="note">Si vous utilisez la navigation privée, le stockage des données peut être bloqué.</p></div>`;
  }
  if (scrollTop) window.scrollTo(0, 0);
}

function notFound() {
  setHeader('Introuvable', '#/');
  $app.innerHTML = `<div class="card"><p>Ce cheval n’existe pas ou a été supprimé.</p>
    <a class="btn primary big" href="#/">Retour à la liste</a></div>`;
}

/* ---------- Écran d'accueil ---------- */

const WARNING_HTML = `<div class="warning" role="note"><strong>Estimation uniquement.</strong>
  Formule valable pour les chevaux de selle adultes, marge d’erreur ±5 à 10 %.
  Seule une balance donne un poids exact.</div>`;

const HOWTO_HTML = `
  <summary>Comment mesurer ?</summary>
  <div class="howto-body">
    <dl>
      <dt>TP – Tour de poitrine</dt>
      <dd>Faites le tour du corps juste derrière le garrot et les coudes, à l’emplacement de la sangle.
        Lisez la mesure quand le cheval a fini d’expirer.</dd>
      <dt>HG – Hauteur au garrot</dt>
      <dd>Cheval placé d’aplomb sur un sol plat, mesurez à la toise du sol jusqu’au point le plus haut du garrot.</dd>
    </dl>
    <p class="tip">Il est important de toujours faire les mesures dans les mêmes conditions
      (même ruban, même endroit, même moment de la journée) pour pouvoir suivre l’évolution.</p>
  </div>`;

// Ouvert par défaut à la première utilisation, jusqu'à ce que l'utilisateur le referme ;
// ensuite il reste replié (l'utilisateur peut toujours le rouvrir).
let howtoOpen = lsGet('howtoClosed') !== '1';

let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  const b = document.getElementById('btn-install');
  if (b) b.hidden = false;
});

function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

function lastExportText() {
  const d = lsGet('lastExport');
  if (!d) return 'Aucun export effectué sur ce téléphone.';
  return `Dernier export : ${fmtDate(d.slice(0, 10))}.`;
}

async function viewHome() {
  setHeader('Poids du cheval', null);
  const horses = (await DB.all('horses')).sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  const measures = await DB.all('measures');

  const lastByHorse = new Map();
  for (const m of sortMeasures(measures)) lastByHorse.set(m.horseId, m);

  const list = horses.length
    ? `<ul class="horse-list">${horses.map(h => {
        const last = lastByHorse.get(h.id);
        return `<li><a class="horse-item" href="#/cheval/${h.id}">
          <span class="info"><span class="name">${esc(h.name)}</span></span>
          <span class="weight">${last ? `${estimerPoids(last.tp, last.hg)} kg<small>${fmtDate(last.date)}</small>` : '<small>Aucune mesure</small>'}</span>
          <span class="chev" aria-hidden="true">›</span>
        </a></li>`;
      }).join('')}</ul>`
    : `<p class="empty">Aucun cheval enregistré pour l’instant.</p>`;

  const showIosHint = isIos() && !isStandalone();

  $app.innerHTML = `
    ${WARNING_HTML}
    <details class="card howto" id="howto" ${howtoOpen ? 'open' : ''}>${HOWTO_HTML}</details>

    <section>
      <h2>Mes chevaux</h2>
      ${list}
      <a class="btn primary big" href="#/nouveau">+ Ajouter un cheval</a>
    </section>

    <section class="card">
      <h2>Sauvegarde des données</h2>
      <p class="note">Les données sont enregistrées <strong>uniquement sur ce téléphone</strong>.
        En cas de changement de téléphone (ou d’effacement des données du navigateur) sans export préalable,
        elles sont <strong>définitivement perdues</strong>. Pensez à exporter régulièrement
        et à conserver le fichier (e-mail, cloud…).</p>
      <p class="note" id="last-export">${esc(lastExportText())}</p>
      <div class="btn-row">
        <button class="btn" type="button" id="btn-export">Exporter</button>
        <button class="btn" type="button" id="btn-import">Importer</button>
      </div>
      <input type="file" id="file-import" accept="application/json,.json" hidden>
    </section>

    ${isStandalone() ? '' : `
    <section class="card" id="install-card">
      <h2>Installer l’application</h2>
      <button class="btn primary big" type="button" id="btn-install" ${installPrompt ? '' : 'hidden'}>Installer sur ce téléphone</button>
      ${showIosHint
        ? `<p class="note">Sur iPhone : dans Safari, touchez le bouton <strong>Partager</strong> puis
           <strong>« Sur l’écran d’accueil »</strong>.</p>`
        : `<p class="note">Sur Android : menu ⋮ de Chrome puis <strong>« Installer l’application »</strong>
           ou <strong>« Ajouter à l’écran d’accueil »</strong>. Sur iPhone : Safari, bouton Partager,
           <strong>« Sur l’écran d’accueil »</strong>.</p>`}
    </section>`}

    <p class="formula">Formule de Martin-Rosset (IFCE) :<br>Poids (kg) = 4,3 × TP (cm) + 3 × HG (cm) − 785</p>

    <footer class="signature">
      <hr class="filet">
      <p>Poids du cheval · by OpenIAVet &amp; <span class="marque">horse<span class="quatre">4</span>hoof</span></p>
    </footer>
  `;

  document.getElementById('howto').addEventListener('toggle', e => {
    howtoOpen = e.target.open;
    if (!howtoOpen) lsSet('howtoClosed', '1');
  });
  document.getElementById('btn-export').addEventListener('click', exportData);
  const fileInput = document.getElementById('file-import');
  document.getElementById('btn-import').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    fileInput.value = '';
    if (f) importData(f);
  });
  const btnInstall = document.getElementById('btn-install');
  if (btnInstall) {
    btnInstall.addEventListener('click', async () => {
      if (!installPrompt) return;
      installPrompt.prompt();
      await installPrompt.userChoice;
      installPrompt = null;
      btnInstall.hidden = true;
    });
  }
}

/* ---------- Fiche cheval (création / modification) ---------- */

async function viewHorseForm(id) {
  let horse = { name: '' };
  let count = 0;
  if (id !== null) {
    horse = await DB.get('horses', id);
    if (!horse) return notFound();
    count = (await DB.measuresOf(id)).length;
  }
  const back = id === null ? '#/' : `#/cheval/${id}`;
  setHeader(id === null ? 'Nouveau cheval' : `Modifier ${horse.name}`, back);

  $app.innerHTML = `
    <form class="card" id="horse-form" novalidate>
      <div class="field">
        <label for="f-name">Nom du cheval</label>
        <input id="f-name" name="name" type="text" autocomplete="off" autocapitalize="words"
          maxlength="80" value="${esc(horse.name)}" aria-describedby="err-name">
        <div class="err" id="err-name"></div>
      </div>
      <div class="stack">
        <button class="btn primary big" type="submit">Enregistrer</button>
        <a class="btn big" href="${back}">Annuler</a>
      </div>
    </form>
    ${id !== null ? `<button class="btn danger big" type="button" id="btn-del-horse">Supprimer ce cheval</button>` : ''}
  `;

  const form = document.getElementById('horse-form');
  const nameInput = form.elements.name;
  if (id === null) nameInput.focus();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const name = nameInput.value.trim();
    const errName = document.getElementById('err-name');
    if (!name) {
      errName.textContent = 'Le nom du cheval est obligatoire.';
      nameInput.setAttribute('aria-invalid', 'true');
      nameInput.focus();
      return;
    }
    const data = id === null ? { name } : { id, name };
    const newId = await DB.put('horses', data);
    toast(id === null ? `${name} ajouté` : 'Fiche mise à jour');
    location.replace(`#/cheval/${newId}`);
  });
  nameInput.addEventListener('input', () => {
    if (nameInput.value.trim()) {
      document.getElementById('err-name').textContent = '';
      nameInput.removeAttribute('aria-invalid');
    }
  });

  const del = document.getElementById('btn-del-horse');
  if (del) {
    del.addEventListener('click', async () => {
      const msg = `Supprimer ${horse.name}${count ? ` et ses ${count} mesure${count > 1 ? 's' : ''}` : ''} ?\n\nCette action est irréversible.`;
      if (!confirm(msg)) return;
      await DB.deleteHorse(id);
      toast(`${horse.name} supprimé`);
      location.replace('#/');
    });
  }
}

/* ---------- Page d'un cheval : mesures, graphique, historique ---------- */

let editingMeasureId = null;

function validateField(kind, raw) {
  const isTp = kind === 'tp';
  const label = isTp ? 'Tour de poitrine' : 'Hauteur au garrot';
  const min = isTp ? TP_MIN : HG_MIN;
  const max = isTp ? TP_MAX : HG_MAX;
  if (String(raw).trim() === '') return { error: `${label} : veuillez saisir une valeur en cm.` };
  const v = parseNum(raw);
  if (Number.isNaN(v)) return { error: `${label} : saisissez un nombre (ex. ${isTp ? '185' : '160'}).` };
  if (v < min || v > max) {
    return { error: `${label} hors limites (${fmtNum(v)} cm) : la valeur doit être comprise entre ${min} et ${max} cm. Vérifiez la mesure.` };
  }
  return { value: v };
}

async function viewHorse(id) {
  const horse = await DB.get('horses', id);
  if (!horse) return notFound();
  const measures = sortMeasures(await DB.measuresOf(id));
  const editing = editingMeasureId !== null ? measures.find(m => m.id === editingMeasureId) : null;
  if (!editing) editingMeasureId = null;
  const last = measures[measures.length - 1];

  setHeader(horse.name, '#/');

  const formDate = editing ? editing.date : today();
  const formTp = editing ? fmtNum(editing.tp) : '';
  const formHg = editing ? fmtNum(editing.hg) : (last ? fmtNum(last.hg) : '');

  $app.innerHTML = `
    <div class="horse-head">
      <a class="btn small" href="#/cheval/${id}/modifier">Renommer ou supprimer</a>
    </div>

    <section class="card" id="measure-card">
      <h2>${editing ? `Modifier la mesure du ${fmtDate(editing.date)}` : 'Nouvelle mesure'}</h2>
      <form id="measure-form" novalidate>
        <div class="field">
          <label for="m-date">Date</label>
          <input id="m-date" name="date" type="date" max="${today()}" value="${esc(formDate)}" aria-describedby="err-date">
          <div class="err" id="err-date"></div>
        </div>
        <div class="field">
          <label for="m-tp">Tour de poitrine (TP) <span class="hint">entre ${TP_MIN} et ${TP_MAX} cm</span></label>
          <div class="unit-wrap">
            <input id="m-tp" name="tp" type="text" inputmode="decimal" autocomplete="off"
              placeholder="ex. 185" value="${esc(formTp)}" aria-describedby="err-tp">
            <span class="unit">cm</span>
          </div>
          <div class="err" id="err-tp"></div>
        </div>
        <div class="field">
          <label for="m-hg">Hauteur au garrot (HG) <span class="hint">entre ${HG_MIN} et ${HG_MAX} cm${!editing && last ? ' · reprise de la dernière mesure' : ''}</span></label>
          <div class="unit-wrap">
            <input id="m-hg" name="hg" type="text" inputmode="decimal" autocomplete="off"
              placeholder="ex. 160" value="${esc(formHg)}" aria-describedby="err-hg">
            <span class="unit">cm</span>
          </div>
          <div class="err" id="err-hg"></div>
        </div>
        <div class="result" aria-live="polite">
          <span class="label">Poids estimé</span>
          <span class="value" id="result-value">— kg</span>
        </div>
        <div class="stack">
          <button class="btn primary big" type="submit">${editing ? 'Mettre à jour la mesure' : 'Enregistrer la mesure'}</button>
          ${editing ? '<button class="btn big" type="button" id="btn-cancel-edit">Annuler la modification</button>' : ''}
        </div>
      </form>
      ${WARNING_HTML.replace('class="warning"', 'class="warning small"')}
    </section>

    <section class="card">
      <h2>Évolution du poids</h2>
      <div class="chart">${chartSvg(measures)}</div>
    </section>

    <section class="card">
      <h2>Historique des mesures${measures.length ? ` (${measures.length})` : ''}</h2>
      ${historyHtml(measures)}
    </section>
  `;

  const form = document.getElementById('measure-form');
  const fields = { tp: form.elements.tp, hg: form.elements.hg };
  const resultEl = document.getElementById('result-value');

  function showError(kind, msg) {
    const input = fields[kind] || form.elements[kind];
    document.getElementById(`err-${kind}`).textContent = msg || '';
    if (msg) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function updateResult() {
    const tp = validateField('tp', fields.tp.value);
    const hg = validateField('hg', fields.hg.value);
    resultEl.textContent = (tp.error || hg.error) ? '— kg' : `${estimerPoids(tp.value, hg.value)} kg`;
  }

  for (const kind of ['tp', 'hg']) {
    fields[kind].addEventListener('input', () => {
      // On efface l'erreur dès que la valeur devient correcte ; on ne la signale qu'en quittant le champ.
      if (!validateField(kind, fields[kind].value).error) showError(kind, '');
      updateResult();
    });
    fields[kind].addEventListener('blur', () => {
      if (fields[kind].value.trim() !== '') showError(kind, validateField(kind, fields[kind].value).error);
    });
  }
  updateResult();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const date = form.elements.date.value;
    const tp = validateField('tp', fields.tp.value);
    const hg = validateField('hg', fields.hg.value);
    let ok = true;
    if (!date) { showError('date', 'Veuillez indiquer la date de la mesure.'); ok = false; }
    else if (date > today()) { showError('date', 'La date ne peut pas être dans le futur.'); ok = false; }
    else showError('date', '');
    showError('tp', tp.error);
    showError('hg', hg.error);
    if (tp.error || hg.error) ok = false;
    if (!ok) {
      const firstBad = form.querySelector('[aria-invalid="true"]');
      if (firstBad) firstBad.focus();
      return;
    }
    const m = { horseId: id, date, tp: tp.value, hg: hg.value };
    if (editing) m.id = editing.id;
    await DB.put('measures', m);
    const kg = estimerPoids(tp.value, hg.value);
    toast(editing ? `Mesure mise à jour : ${kg} kg` : `Mesure enregistrée : ${kg} kg`);
    editingMeasureId = null;
    await render();
  });

  const cancel = document.getElementById('btn-cancel-edit');
  if (cancel) cancel.addEventListener('click', async () => { editingMeasureId = null; await render(); });

  $app.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', async () => {
    editingMeasureId = Number(b.dataset.edit);
    await render();
    document.getElementById('measure-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  $app.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    const m = measures.find(x => x.id === Number(b.dataset.del));
    if (!m) return;
    if (!confirm(`Supprimer la mesure du ${fmtDate(m.date)} (${estimerPoids(m.tp, m.hg)} kg) ?\n\nCette action est irréversible.`)) return;
    await DB.del('measures', m.id);
    if (editingMeasureId === m.id) editingMeasureId = null;
    toast('Mesure supprimée');
    await render();
  }));
}

function historyHtml(measures) {
  if (!measures.length) return '<p class="empty">Aucune mesure enregistrée.</p>';
  const rows = [];
  for (let i = measures.length - 1; i >= 0; i--) {
    const m = measures[i];
    const w = estimerPoids(m.tp, m.hg);
    let diff = '';
    if (i > 0) {
      const d = w - estimerPoids(measures[i - 1].tp, measures[i - 1].hg);
      const cls = d > 0 ? 'up' : d < 0 ? 'down' : 'same';
      const txt = d > 0 ? `▲ +${d} kg` : d < 0 ? `▼ −${Math.abs(d)} kg` : '= 0 kg';
      const label = d > 0 ? `hausse de ${d} kg` : d < 0 ? `baisse de ${Math.abs(d)} kg` : 'poids stable';
      diff = `<span class="diff ${cls}" aria-label="${label}">${txt}</span>`;
    }
    rows.push(`<li class="${m.id === editingMeasureId ? 'editing' : ''}">
      <div class="line1"><span class="date">${fmtDate(m.date)}</span><span class="w">${w} kg</span></div>
      <div class="line2"><span>TP ${fmtNum(m.tp)} cm · HG ${fmtNum(m.hg)} cm</span>${diff}</div>
      <div class="btn-row">
        <button class="btn small" type="button" data-edit="${m.id}">Modifier</button>
        <button class="btn small danger" type="button" data-del="${m.id}">Supprimer</button>
      </div>
    </li>`);
  }
  return `<ul class="history">${rows.join('')}</ul>`;
}

/* ---------- Graphique (SVG, sans bibliothèque) ---------- */

function chartSvg(measures) {
  if (!measures.length) return '<p class="empty">Le graphique apparaîtra après la première mesure.</p>';

  const W = 360, H = 230, L = 40, R = 14, T = 26, B = 32, IN = 22; // IN : marge intérieure horizontale
  const DAY = 86400000;
  const pts = measures.map(m => ({ t: Date.parse(m.date + 'T12:00:00Z'), w: estimerPoids(m.tp, m.hg), date: m.date }));

  let tmin = pts[0].t, tmax = pts[pts.length - 1].t;
  if (tmax - tmin < DAY) { tmin -= 15 * DAY; tmax += 15 * DAY; }

  const ws = pts.map(p => p.w);
  let wmin = Math.min(...ws), wmax = Math.max(...ws);
  const pad = Math.max(10, (wmax - wmin) * 0.15);
  wmin -= pad; wmax += pad;
  const step = [5, 10, 20, 25, 50, 100, 200].find(s => (wmax - wmin) / s <= 5) || 500;
  const y0 = Math.floor(wmin / step) * step;
  const y1 = Math.ceil(wmax / step) * step;

  const x = t => L + IN + (t - tmin) / (tmax - tmin) * (W - L - R - 2 * IN);
  const y = w => T + (1 - (w - y0) / (y1 - y0)) * (H - T - B);

  let grid = '';
  for (let v = y0; v <= y1 + 0.001; v += step) {
    grid += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>
      <text class="axis-label" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }

  // Dates en abscisse : première, dernière et (si la place le permet) celle du milieu.
  const idx = pts.length === 1 ? [0] : pts.length === 2 ? [0, 1] : [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
  const xLabels = [...new Set(idx)].map((i, k, arr) => {
    const anchor = arr.length === 1 ? 'middle' : k === 0 ? 'start' : k === arr.length - 1 ? 'end' : 'middle';
    const lx = anchor === 'start' ? x(pts[i].t) - 18 : anchor === 'end' ? x(pts[i].t) + 18 : x(pts[i].t);
    return `<text class="axis-label" x="${lx}" y="${H - 10}" text-anchor="${anchor}">${fmtDate(pts[i].date)}</text>`;
  }).join('');

  const line = pts.length > 1
    ? `<polyline class="line" points="${pts.map(p => `${x(p.t).toFixed(1)},${y(p.w).toFixed(1)}`).join(' ')}"/>`
    : '';

  const showAllLabels = pts.length <= 8;
  const dots = pts.map((p, i) => {
    const label = showAllLabels || i === 0 || i === pts.length - 1
      ? `<text class="dot-label" x="${x(p.t)}" y="${y(p.w) - 12}" text-anchor="middle">${p.w}</text>` : '';
    return `<circle class="dot" cx="${x(p.t)}" cy="${y(p.w)}" r="5.5"><title>${fmtDate(p.date)} : ${p.w} kg</title></circle>${label}`;
  }).join('');

  const first = pts[0], lastP = pts[pts.length - 1];
  const aria = pts.length === 1
    ? `Une mesure : ${first.w} kg le ${fmtDate(first.date)}`
    : `Évolution du poids de ${first.w} kg le ${fmtDate(first.date)} à ${lastP.w} kg le ${fmtDate(lastP.date)}`;

  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
    <text class="axis-label" x="${L - 6}" y="12" text-anchor="end">kg</text>
    ${grid}${line}${dots}${xLabels}
  </svg>`;
}

/* ---------- Export / import ---------- */

async function exportData() {
  const horses = await DB.all('horses');
  const measures = sortMeasures(await DB.all('measures'));
  const data = {
    application: 'Poids du cheval',
    format: 1,
    exportedAt: new Date().toISOString(),
    formule: 'Poids (kg) = 4,3 × TP (cm) + 3 × HG (cm) − 785 (Martin-Rosset, IFCE)',
    horses,
    measures: measures.map(m => ({ ...m, poidsEstime: estimerPoids(m.tp, m.hg) }))
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `poids-chevaux-${today()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  lsSet('lastExport', new Date().toISOString());
  const el = document.getElementById('last-export');
  if (el) el.textContent = lastExportText();
  toast(`Export : ${horses.length} cheval${horses.length > 1 ? 'aux' : ''}, ${measures.length} mesure${measures.length > 1 ? 's' : ''}`);
}

function cleanImport(data) {
  if (!data || !Array.isArray(data.horses) || !Array.isArray(data.measures)) {
    throw new Error('ce fichier n’est pas une sauvegarde de l’application.');
  }
  const ids = new Set();
  const horses = data.horses.map((h, i) => {
    if (!h || !Number.isInteger(h.id) || h.id < 1 || typeof h.name !== 'string' || !h.name.trim()) {
      throw new Error(`cheval n°${i + 1} invalide.`);
    }
    if (ids.has(h.id)) throw new Error(`identifiant de cheval en double (${h.id}).`);
    ids.add(h.id);
    return { id: h.id, name: h.name.trim() };
  });
  const mids = new Set();
  const measures = data.measures.map((m, i) => {
    const ok = m && Number.isInteger(m.id) && m.id >= 1 && ids.has(m.horseId) &&
      typeof m.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.date) &&
      Number.isFinite(m.tp) && m.tp > 0 && Number.isFinite(m.hg) && m.hg > 0;
    if (!ok) throw new Error(`mesure n°${i + 1} invalide.`);
    if (mids.has(m.id)) throw new Error(`identifiant de mesure en double (${m.id}).`);
    mids.add(m.id);
    return { id: m.id, horseId: m.horseId, date: m.date, tp: m.tp, hg: m.hg };
  });
  return { horses, measures };
}

async function importData(file) {
  let parsed;
  try {
    parsed = cleanImport(JSON.parse(await file.text()));
  } catch (e) {
    alert(`Import impossible : ${e instanceof SyntaxError ? 'le fichier n’est pas un fichier JSON valide.' : e.message}`);
    return;
  }
  const { horses, measures } = parsed;
  const current = (await DB.all('horses')).length;
  const msg = `Importer ${horses.length} cheval${horses.length > 1 ? 'aux' : ''} et ${measures.length} mesure${measures.length > 1 ? 's' : ''} ?` +
    (current ? `\n\nAttention : les ${current} cheval${current > 1 ? 'aux' : ''} actuellement enregistré${current > 1 ? 's' : ''} sur ce téléphone seront remplacés par le contenu du fichier.` : '');
  if (!confirm(msg)) return;
  await DB.replaceAll(horses, measures);
  toast('Données importées');
  await render(true);
}

/* ---------- Démarrage ---------- */

if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js').catch(err => console.warn('Service worker :', err));
  });
}

render();
