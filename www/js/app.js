import * as L from './logic.js';
import * as D from './device.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let store;
let lastFix = null;          // most recent location
let watchHandle = null;
const arrivalState = {};     // which places we're currently inside
let openPlaceId = null;
let sheetMode = null;        // 'detail' | 'arrival'

// ---------- helpers ----------
function toast(msg, ms = 2200) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

async function save() {
  try { await D.saveStore(store); } catch (e) { toast('Could not save: ' + e.message); }
}

function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = s / 60; if (m < 60) return `${Math.floor(m)} min ago`;
  const h = m / 60; if (h < 24) return `${Math.floor(h)} h ago`;
  const d = h / 24; if (d < 30) return `${Math.floor(d)} day${d >= 2 ? 's' : ''} ago`;
  return new Date(ts).toLocaleDateString();
}

function distTo(p) {
  return lastFix ? L.distanceMetres(lastFix.latitude, lastFix.longitude, p.lat, p.lng) : null;
}

function statusText(r, threshold) {
  if (!r.current) return 'No code yet';
  const t = L.tally(r.current);
  const parts = [];
  if (r.disputed) parts.push('⚠️ Reported as not working');
  else if (r.status === 'approved') parts.push('✓ Approved');
  else parts.push(`Unconfirmed: needs ${Math.max(0, threshold - t.net)} more 👍`);
  parts.push(`👍 ${t.up}  👎 ${t.down}`);
  parts.push(`confirmed ${timeAgo(L.lastConfirmed(r.current))}`);
  return parts.join(' · ');
}

function badge(r) {
  if (r.disputed) return '<span class="badge disputed">Disputed</span>';
  if (r.proposed.length) return '<span class="badge new">New code?</span>';
  if (r.status === 'approved') return '<span class="badge approved">Approved</span>';
  return '<span class="badge unconfirmed">Unconfirmed</span>';
}

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  if (name === 'nearby') renderList();
  if (name === 'add') prepareAdd();
  if (name === 'share') renderShare();
  if (name === 'settings') renderSettings();
}

// ---------- nearby list ----------
function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const th = store.settings.threshold;
  let places = L.livePlaces(store).map((p) => ({ p, d: distTo(p), r: L.resolvePlace(p, th) }));
  if (q) places = places.filter(({ p }) => (p.name + ' ' + p.note).toLowerCase().includes(q));
  places.sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity) || a.p.name.localeCompare(b.p.name));

  $('emptyNearby').classList.toggle('hidden', L.livePlaces(store).length > 0);
  $('placeList').innerHTML = places.map(({ p, d, r }) => `
    <li data-id="${esc(p.id)}">
      <div class="info">
        <div class="name">${esc(p.name)}</div>
        <div class="meta">${d != null ? esc(L.formatDistance(d)) + ' · ' : ''}${badge(r)}</div>
      </div>
      <div class="code">${esc(r.current ? r.current.value : '—')}</div>
    </li>`).join('');
  $('posStatus').textContent = lastFix
    ? `Location ±${Math.round(lastFix.accuracy || 0)} m · ${timeAgo(lastFix.time || Date.now())}`
    : 'Tap ⟳ to sort places by distance.';
}

async function refreshPosition(quiet = false) {
  try {
    if (!quiet) $('posStatus').textContent = 'Getting your location…';
    lastFix = await D.getPosition();
  } catch (e) {
    if (!quiet) toast(e.message);
  }
  renderList();
}

// ---------- place sheet ----------
function openSheet(placeId, mode = 'detail') {
  openPlaceId = placeId;
  sheetMode = mode;
  renderSheet();
  $('sheet').classList.remove('hidden');
}

function closeSheet() {
  $('sheet').classList.add('hidden');
  openPlaceId = null;
  sheetMode = null;
}

function voteButtons(p, c, labels = ['👍 Works', '👎 Wrong']) {
  const mine = c.votes[store.me.id]?.v || 0;
  return `<div class="votes">
    <button type="button" data-vote="1" data-code="${esc(c.id)}" class="${mine > 0 ? 'mine-up' : ''}">${labels[0]}</button>
    <button type="button" data-vote="-1" data-code="${esc(c.id)}" class="${mine < 0 ? 'mine-down' : ''}">${labels[1]}</button>
  </div>`;
}

function codeItem(p, c) {
  const t = L.tally(c);
  return `<div class="codeitem">
    <div class="v">${esc(c.value)}</div>
    <div class="muted small">${esc(c.byName)} · ${timeAgo(c.at)} · 👍 ${t.up} 👎 ${t.down}${c.note ? ' · ' + esc(c.note) : ''}</div>
    ${voteButtons(p, c)}
  </div>`;
}

function renderSheet() {
  const p = store.places[openPlaceId];
  if (!p) return closeSheet();
  const th = store.settings.threshold;
  const r = L.resolvePlace(p, th);
  const d = distTo(p);
  const c = r.current;
  const header = sheetMode === 'arrival' ? `<div class="arrived">You've arrived</div>` : '';

  $('sheetContent').innerHTML = `
    ${header}
    <h2>${esc(p.name)}</h2>
    <div class="muted small">${d != null ? esc(L.formatDistance(d)) + ' away · ' : ''}alerts within ${p.radius} m${p.note ? ' · ' + esc(p.note) : ''}</div>
    <div class="bigcode ${r.disputed ? 'disputed' : ''}" id="bigcode">${esc(c ? c.value : '—')}</div>
    ${c && c.note ? `<p class="center small">${esc(c.note)}</p>` : ''}
    <div class="status">${esc(statusText(r, th))}</div>
    ${c ? `<button type="button" id="copyCode">Copy code</button>${voteButtons(p, c, ['👍 It worked', "👎 Didn't work"])}` : ''}

    ${r.proposed.length ? `<div class="section-title">New code suggested, vote if it works</div>${r.proposed.map((x) => codeItem(p, x)).join('')}` : ''}

    <div class="section-title">Code changed?</div>
    <div class="inline" style="margin-top:8px">
      <input id="newCode" type="text" placeholder="Enter the new code" autocomplete="off" autocapitalize="characters" />
      <button type="button" class="primary" id="addNewCode">Suggest</button>
    </div>
    <p class="muted small">It becomes the main code once it has ${th} net 👍 votes.</p>

    ${r.others.length ? `<details><summary>Older codes (${r.others.length})</summary>${r.others.map((x) => codeItem(p, x)).join('')}</details>` : ''}

    <div class="section-title">Place</div>
    <button type="button" id="sharePlace">Share just this place</button>
    <button type="button" id="movePlace">Move pin to where I'm standing</button>
    <button type="button" id="renamePlace">Rename / change alert distance</button>
    <button type="button" class="danger" id="deletePlace">Delete place</button>
  `;
}

async function handleSheetClick(e) {
  const btn = e.target.closest('button, [data-close]');
  if (!btn) return;
  if (btn.hasAttribute('data-close')) return closeSheet();
  const p = store.places[openPlaceId];
  if (!p) return;

  if (btn.dataset.vote) {
    const v = Number(btn.dataset.vote);
    const cur = p.codes[btn.dataset.code]?.votes[store.me.id]?.v || 0;
    L.vote(store, p.id, btn.dataset.code, cur === v ? 0 : v); // tap again to undo
    await save();
    renderSheet();
    renderList();
    if (cur !== v && v < 0) toast('Thanks. If you know the new code, add it below.');
    return;
  }
  switch (btn.id) {
    case 'copyCode': {
      const r = L.resolvePlace(p, store.settings.threshold);
      if (r.current && (await D.copyText(r.current.value))) toast('Code copied');
      break;
    }
    case 'addNewCode': {
      const v = $('newCode').value.trim();
      if (!v) return toast('Type the new code first');
      L.addCode(store, p.id, v);
      await save();
      renderSheet();
      renderList();
      toast('Code suggested. Share with your team so they can vote.');
      break;
    }
    case 'sharePlace': {
      const pack = L.makePack(store, [p.id]);
      try {
        await D.shareFile(JSON.stringify(pack), `codespot-${slug(p.name)}.json`, `Code Sort: ${p.name}`);
      } catch (err) { if (!/cancel/i.test(err.message || '')) toast(err.message); }
      break;
    }
    case 'movePlace': {
      if (!confirm(`Move "${p.name}" to your current position?`)) return;
      try {
        const fix = await D.getPosition();
        lastFix = fix;
        p.lat = fix.latitude; p.lng = fix.longitude; p.updatedAt = Date.now();
        await save(); renderSheet(); renderList();
        toast('Location updated');
      } catch (err) { toast(err.message); }
      break;
    }
    case 'renamePlace': {
      const name = prompt('Place name', p.name);
      if (name === null) return;
      const rad = prompt('Alert distance in metres', String(p.radius));
      if (rad === null) return;
      const n = Number(rad);
      if (name.trim()) p.name = name.trim();
      if (n >= 10 && n <= 1000) p.radius = Math.round(n);
      p.updatedAt = Date.now();
      await save(); renderSheet(); renderList();
      break;
    }
    case 'deletePlace': {
      if (!confirm(`Delete "${p.name}"? If you share codes afterwards, it will be deleted for colleagues who import them too.`)) return;
      L.deletePlace(store, p.id);
      await save(); closeSheet(); renderList();
      toast('Deleted');
      break;
    }
  }
}

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'place';
}

// ---------- add ----------
let addFix = null;
async function prepareAdd() {
  $('addRadius').value = String(store.settings.radius);
  $('addNearbyWarn').classList.add('hidden');
  const box = $('addPos');
  box.className = 'poscard';
  box.textContent = 'Getting your location…';
  try {
    addFix = await D.getPosition();
    lastFix = addFix;
    const acc = Math.round(addFix.accuracy || 0);
    box.className = 'poscard' + (acc <= 30 ? ' good' : '');
    box.textContent = `📍 Location found (accurate to about ${acc} m)${acc > 50 ? '. Step outside or wait a moment for a better fix.' : ''}`;
    checkNearbyExisting();
  } catch (e) {
    addFix = null;
    box.textContent = '⚠️ ' + e.message;
  }
}

function checkNearbyExisting() {
  const warn = $('addNearbyWarn');
  if (!addFix) return;
  const near = L.livePlaces(store)
    .map((p) => ({ p, d: L.distanceMetres(addFix.latitude, addFix.longitude, p.lat, p.lng) }))
    .filter((x) => x.d < 25)
    .sort((a, b) => a.d - b.d)[0];
  if (!near) { warn.classList.add('hidden'); return; }
  warn.innerHTML = `There's already a saved place here: <strong>${esc(near.p.name)}</strong>. If it's the same door, open it and suggest the new code there instead.
    <button type="button" id="openExisting">Open ${esc(near.p.name)}</button>`;
  warn.classList.remove('hidden');
  $('openExisting').onclick = () => openSheet(near.p.id);
}

async function saveNew() {
  const name = $('addName').value.trim();
  const code = $('addCode').value.trim();
  if (!addFix) return toast('Waiting for your location');
  if (!name) return toast('Give the place a name');
  if (!code) return toast('Enter the code');
  const p = L.createPlace(store, {
    name, code,
    note: $('addNote').value,
    lat: addFix.latitude, lng: addFix.longitude,
    radius: Number($('addRadius').value),
  });
  await save();
  $('addName').value = ''; $('addCode').value = ''; $('addNote').value = '';
  arrivalState[p.id] = { inside: true, lastAlert: Date.now() }; // don't alert for the place you just added
  toast('Saved');
  showTab('nearby');
}

// ---------- share ----------
function renderShare() {
  const n = L.livePlaces(store).length;
  const codes = L.livePlaces(store).reduce((s, p) => s + Object.keys(p.codes).length, 0);
  $('shareCount').textContent = `${n} place${n === 1 ? '' : 's'}, ${codes} code${codes === 1 ? '' : 's'} on this phone.`;
}

async function doImport(text) {
  try {
    const pack = L.parsePack(text);
    const r = L.mergePack(store, pack);
    await save();
    renderList();
    const from = pack.from?.name ? ` from ${pack.from.name}` : '';
    const bits = [];
    if (r.newPlaces) bits.push(`${r.newPlaces} new place${r.newPlaces > 1 ? 's' : ''}`);
    if (r.newCodes) bits.push(`${r.newCodes} new code${r.newCodes > 1 ? 's' : ''}`);
    if (r.votes) bits.push(`${r.votes} vote${r.votes > 1 ? 's' : ''}`);
    if (r.updatedPlaces) bits.push(`${r.updatedPlaces} updated`);
    toast(bits.length ? `Imported${from}: ${bits.join(', ')}` : 'Already up to date', 3500);
    renderShare();
  } catch (e) {
    toast(e.message, 3500);
  }
}

// ---------- settings ----------
function renderSettings() {
  $('setName').value = store.me.name;
  $('setThreshold').value = store.settings.threshold;
  $('setRadius').value = String(store.settings.radius);
  $('setShowCode').checked = store.settings.showCodeInNotification;
  renderAlertsUI();
}

function renderAlertsUI() {
  const on = !!watchHandle;
  const pill = $('alertsPill');
  pill.textContent = on ? 'Alerts on' : 'Alerts off';
  pill.className = 'pill ' + (on ? 'on' : 'off');
  $('setAlerts').textContent = on ? 'Turn alerts off' : 'Turn alerts on';
  $('setAlerts').className = on ? '' : 'primary';
}

// ---------- background alerts ----------
function onFix(fix) {
  lastFix = fix;
  const arrivals = L.checkArrivals(L.livePlaces(store), fix, arrivalState);
  for (const { place } of arrivals) alertArrival(place);
  if (document.visibilityState === 'visible' && $('tab-nearby').classList.contains('active')) renderList();
}

async function alertArrival(place) {
  const r = L.resolvePlace(place, store.settings.threshold);
  if (!r.current) return;
  if (document.visibilityState === 'visible') {
    openSheet(place.id, 'arrival');
    if (navigator.vibrate) navigator.vibrate(200);
    return;
  }
  const body = store.settings.showCodeInNotification
    ? `Code: ${r.current.value}${r.disputed ? ' (reported as not working)' : ''}`
    : 'Tap to see the code';
  try {
    await D.notify({ placeId: place.id, title: `📍 ${place.name}`, body });
  } catch (e) { console.error(e); }
}

async function startAlerts() {
  await D.ensureNotificationPermission();
  try {
    watchHandle = await D.startWatch(onFix, (err) => {
      if (err.message === 'NOT_AUTHORIZED') {
        if (confirm('Code Sort needs location access, set to "Always", to alert you when you arrive. Open Settings?')) D.openLocationSettings();
        stopAlerts();
      } else {
        console.warn('location error', err);
      }
    });
    store.settings.alertsOn = true;
    await save();
    toast('Alerts on. You can leave the app in the background.');
  } catch (e) {
    toast(e.message);
  }
  renderAlertsUI();
}

async function stopAlerts() {
  try { await D.stopWatch(watchHandle); } catch {}
  watchHandle = null;
  store.settings.alertsOn = false;
  await save();
  renderAlertsUI();
}

function toggleAlerts() {
  return watchHandle ? stopAlerts() : startAlerts();
}

// ---------- wiring ----------
function wire() {
  document.querySelectorAll('.tabbar button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('search').addEventListener('input', renderList);
  $('refreshPos').addEventListener('click', () => refreshPosition());
  $('placeList').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (li) openSheet(li.dataset.id);
  });
  $('sheet').addEventListener('click', handleSheetClick);
  $('addSave').addEventListener('click', saveNew);
  $('alertsPill').addEventListener('click', toggleAlerts);
  $('setAlerts').addEventListener('click', toggleAlerts);

  $('shareFile').addEventListener('click', async () => {
    if (!L.livePlaces(store).length) return toast('Nothing to share yet');
    try {
      const date = new Date().toISOString().slice(0, 10);
      await D.shareFile(JSON.stringify(L.makePack(store)), `codespot-codes-${date}.json`, 'Code Sort codes');
    } catch (e) { if (!/cancel/i.test(e.message || '')) toast(e.message); }
  });
  $('shareCopy').addEventListener('click', async () => {
    if (await D.copyText(JSON.stringify(L.makePack(store)))) toast('Copied. Paste it into a message.');
  });
  $('importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) await doImport(await f.text());
    e.target.value = '';
  });
  $('importPaste').addEventListener('click', async () => {
    const t = $('importText').value.trim();
    if (!t) return toast('Paste the text first');
    await doImport(t);
    $('importText').value = '';
  });

  $('setName').addEventListener('change', async (e) => { store.me.name = e.target.value.trim(); await save(); });
  $('setThreshold').addEventListener('change', async (e) => {
    const n = Math.min(20, Math.max(1, Math.round(Number(e.target.value) || 3)));
    store.settings.threshold = n; e.target.value = n; await save();
  });
  $('setRadius').addEventListener('change', async (e) => { store.settings.radius = Number(e.target.value); await save(); });
  $('setShowCode').addEventListener('change', async (e) => { store.settings.showCodeInNotification = e.target.checked; await save(); });
  $('wipe').addEventListener('click', async () => {
    if (!confirm('Delete every code and place on this phone? This cannot be undone.')) return;
    const me = store.me;
    store = L.emptyStore();
    store.me = me;
    await save();
    renderList();
    toast('All codes deleted');
  });

  $('welcomeGo').addEventListener('click', async () => {
    const n = $('welcomeName').value.trim();
    if (!n) return toast('Enter your name');
    store.me.name = n;
    await save();
    $('welcome').classList.add('hidden');
  });

  D.onNotificationTap((placeId) => {
    showTab('nearby');
    openSheet(placeId, 'arrival');
  });
}

async function init() {
  store = (await D.loadStore()) || L.emptyStore();
  // fill in any settings added in later versions
  store.settings = { ...L.emptyStore().settings, ...store.settings };
  await save();
  wire();
  renderList();
  if (!store.me.name) $('welcome').classList.remove('hidden');
  if (store.settings.alertsOn) startAlerts();
  refreshPosition(true);
}

init();
