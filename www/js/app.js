import * as L from './logic.js';
import * as D from './device.js';
import * as G from './groups.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let store;
let lastFix = null;          // most recent location
let watchHandle = null;
const arrivalState = {};     // which places we're currently inside
let sheet = { mode: null, id: null, seg: 'fresh' }; // detail | arrival | group | review

// ---------- helpers ----------
function toast(msg, ms = 2400) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

async function save() {
  try { await D.saveStore(store); } catch (e) { toast('Could not save: ' + e.message); }
}
let saveTimer;
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); }

function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = s / 60; if (m < 60) return `${Math.floor(m)} min ago`;
  const h = m / 60; if (h < 24) return `${Math.floor(h)} h ago`;
  const d = h / 24; if (d < 30) return `${Math.floor(d)} day${d >= 2 ? 's' : ''} ago`;
  return new Date(ts).toLocaleDateString();
}

const distTo = (p) => (lastFix ? L.distanceMetres(lastFix.latitude, lastFix.longitude, p.lat, p.lng) : null);
const groupOf = (p) => (p.group ? store.groups[p.group] : null);
const isAdminOf = (gid) => ['owner', 'admin'].includes(store.groups[gid]?.role);
const th = (p) => L.thresholdFor(store, p);
const myId = (p) => (p.group ? G.currentUid() : store.me.id);
const roleLabel = { owner: 'Owner', admin: 'Admin', member: 'Member' };

async function attempt(fn, okMsg) {
  try {
    await fn();
    if (okMsg) toast(okMsg);
    return true;
  } catch (e) {
    console.error(e);
    toast(e.message || 'Something went wrong', 3500);
    return false;
  }
}

function statusText(r, threshold) {
  if (!r.current) return 'No code yet';
  const t = L.tally(r.current);
  const parts = [];
  if (r.disputed) parts.push('⚠️ Reported as not working');
  else if (r.adminApproved) parts.push('✓ Approved by admin');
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

function groupPlaces(gid) {
  return L.livePlaces(store).filter((p) => p.group === gid);
}

function reviewCount(gid) {
  const q = L.reviewQueue(groupPlaces(gid), store.groups[gid].threshold || 3);
  return q.fresh.length + q.liked.length + q.disliked.length;
}

// ---------- tabs ----------
function currentTab() {
  return document.querySelector('.tab.active')?.id.replace('tab-', '');
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  if (name === 'nearby') renderList();
  if (name === 'add') prepareAdd();
  if (name === 'groups') renderGroups();
  if (name === 'settings') renderSettings();
}

function renderReviewDot() {
  const any = Object.keys(store.groups).some((gid) => isAdminOf(gid) && reviewCount(gid) > 0);
  $('reviewDot').classList.toggle('hidden', !any);
}

// ---------- nearby list ----------
function renderList() {
  const q = $('search').value.trim().toLowerCase();
  let places = L.livePlaces(store).map((p) => ({ p, d: distTo(p), r: L.resolvePlace(p, th(p)) }));
  if (q) places = places.filter(({ p }) => (p.name + ' ' + p.note + ' ' + (groupOf(p)?.name || '')).toLowerCase().includes(q));
  places.sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity) || a.p.name.localeCompare(b.p.name));

  $('emptyNearby').classList.toggle('hidden', L.livePlaces(store).length > 0);
  $('placeList').innerHTML = places.map(({ p, d, r }) => `
    <li data-id="${esc(p.id)}">
      <div class="info">
        <div class="name">${esc(p.name)}</div>
        <div class="meta">${d != null ? esc(L.formatDistance(d)) + ' · ' : ''}${badge(r)}${p.group ? ` <span class="badge group">${esc(groupOf(p)?.name || 'Group')}</span>` : ''}</div>
      </div>
      <div class="code">${esc(r.current ? r.current.value : '—')}</div>
    </li>`).join('');
  $('posStatus').textContent = lastFix
    ? `Location ±${Math.round(lastFix.accuracy || 0)} m · ${timeAgo(lastFix.time || Date.now())}`
    : 'Tap ⟳ to sort places by distance.';
  renderReviewDot();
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

// ---------- data actions (personal = this phone, group = synced) ----------
const Actions = {
  async vote(p, codeId, v) {
    if (p.group) return G.vote(p.group, p.id, codeId, v);
    L.vote(store, p.id, codeId, v);
    await save();
  },
  async addCode(p, value) {
    if (p.group) return G.addCode(p.group, p.id, value, '', store.me.name);
    L.addCode(store, p.id, value);
    await save();
  },
  async updatePlace(p) {
    p.updatedAt = Date.now();
    if (p.group) return G.updatePlace(p);
    await save();
  },
  async deletePlace(p) {
    if (p.group) return G.deletePlace(p);
    L.deletePlace(store, p.id);
    await save();
  },
  async review(p, codeId, action) {
    return G.review(p.group, p.id, codeId, action);
  },
};

// ---------- sheet ----------
function openSheet(id, mode = 'detail') {
  sheet = { mode, id, seg: sheet.mode === 'review' && mode === 'review' ? sheet.seg : 'fresh' };
  renderSheet();
  $('sheet').classList.remove('hidden');
}

function closeSheet() {
  $('sheet').classList.add('hidden');
  sheet = { mode: null, id: null, seg: 'fresh' };
}

function renderSheet() {
  if (!sheet.mode) return;
  if (sheet.mode === 'group') return renderGroupSheet();
  if (sheet.mode === 'review') return renderReviewSheet();
  renderPlaceSheet();
}

function voteButtons(p, c, labels = ['👍 Works', '👎 Wrong']) {
  const mine = c.votes[myId(p)]?.v || 0;
  return `<div class="votes">
    <button type="button" data-act="vote" data-v="1" data-code="${esc(c.id)}" class="${mine > 0 ? 'mine-up' : ''}">${labels[0]}</button>
    <button type="button" data-act="vote" data-v="-1" data-code="${esc(c.id)}" class="${mine < 0 ? 'mine-down' : ''}">${labels[1]}</button>
  </div>`;
}

function reviewButtons(p, c) {
  if (!p.group || !isAdminOf(p.group)) return '';
  const a = c.review?.action;
  return `<div class="minirow">
    <button type="button" class="mini ${a === 'approve' ? 'approve' : ''}" data-act="review" data-action="${a === 'approve' ? '' : 'approve'}" data-code="${esc(c.id)}">${a === 'approve' ? '✓ Approved (undo)' : 'Approve'}</button>
    <button type="button" class="mini ${a === 'reject' ? 'reject' : ''}" data-act="review" data-action="${a === 'reject' ? '' : 'reject'}" data-code="${esc(c.id)}">${a === 'reject' ? '✕ Rejected (undo)' : 'Reject'}</button>
  </div>`;
}

function reviewTag(c) {
  if (c.review?.action === 'approve') return ' · <span class="tag ok">admin approved</span>';
  if (c.review?.action === 'reject') return ' · <span class="tag bad">admin rejected</span>';
  return '';
}

function codeItem(p, c) {
  const t = L.tally(c);
  return `<div class="codeitem">
    <div class="v">${esc(c.value)}</div>
    <div class="muted small">${esc(c.byName)} · ${timeAgo(c.at)} · 👍 ${t.up} 👎 ${t.down}${c.note ? ' · ' + esc(c.note) : ''}${reviewTag(c)}</div>
    ${c.review?.action === 'reject' ? '' : voteButtons(p, c)}
    ${reviewButtons(p, c)}
  </div>`;
}

function renderPlaceSheet() {
  const p = store.places[sheet.id];
  if (!p || p.deleted) return closeSheet();
  const threshold = th(p);
  const r = L.resolvePlace(p, threshold);
  const d = distTo(p);
  const c = r.current;
  const g = groupOf(p);
  const canDelete = !p.group || isAdminOf(p.group) || p.createdBy === G.currentUid();

  $('sheetContent').innerHTML = `
    ${sheet.mode === 'arrival' ? `<div class="arrived">You've arrived</div>` : ''}
    <h2>${esc(p.name)}</h2>
    <div class="muted small">${g ? `👥 ${esc(g.name)} · ` : ''}${d != null ? esc(L.formatDistance(d)) + ' away · ' : ''}alerts within ${p.radius} m${p.note ? ' · ' + esc(p.note) : ''}</div>
    <div class="bigcode ${r.disputed ? 'disputed' : ''}">${esc(c ? c.value : '—')}</div>
    ${c && c.note ? `<p class="center small">${esc(c.note)}</p>` : ''}
    <div class="status">${esc(statusText(r, threshold))}</div>
    ${c ? `<button type="button" data-act="copy">Copy code</button>${voteButtons(p, c, ['👍 It worked', "👎 Didn't work"])}${reviewButtons(p, c)}` : ''}

    ${r.proposed.length ? `<div class="section-title">New code suggested, vote if it works</div>${r.proposed.map((x) => codeItem(p, x)).join('')}` : ''}

    <div class="section-title">Code changed?</div>
    <div class="inline" style="margin-top:8px">
      <input id="newCode" type="text" placeholder="Enter the new code" autocomplete="off" autocapitalize="characters" />
      <button type="button" class="primary" data-act="addCode">Suggest</button>
    </div>
    <p class="muted small">It becomes the main code once it has ${threshold} net 👍 votes${p.group ? ' or an admin approves it' : ''}.</p>

    ${r.others.length ? `<details><summary>Older and rejected codes (${r.others.length})</summary>${r.others.map((x) => codeItem(p, x)).join('')}</details>` : ''}

    <div class="section-title">Place</div>
    ${p.group ? '' : `<button type="button" data-act="sharePlace">Share just this place</button>`}
    <button type="button" data-act="move">Move pin to where I'm standing</button>
    <button type="button" data-act="rename">Rename / change alert distance</button>
    ${canDelete ? `<button type="button" class="danger" data-act="delete">Delete place</button>` : ''}
  `;
}

async function handlePlaceAction(act, btn) {
  const p = store.places[sheet.id];
  if (!p) return;
  switch (act) {
    case 'vote': {
      const v = Number(btn.dataset.v);
      const cur = p.codes[btn.dataset.code]?.votes[myId(p)]?.v || 0;
      const nv = cur === v ? 0 : v; // tap again to undo
      await attempt(() => Actions.vote(p, btn.dataset.code, nv));
      renderSheet(); renderList();
      if (nv < 0) toast('Thanks. If you know the new code, add it below.');
      break;
    }
    case 'review':
      await attempt(() => Actions.review(p, btn.dataset.code, btn.dataset.action || null));
      break;
    case 'copy': {
      const r = L.resolvePlace(p, th(p));
      if (r.current && (await D.copyText(r.current.value))) toast('Code copied');
      break;
    }
    case 'addCode': {
      const v = $('newCode').value.trim();
      if (!v) return toast('Type the new code first');
      if (await attempt(() => Actions.addCode(p, v), p.group ? 'Code suggested to the group' : 'Code suggested')) {
        renderSheet(); renderList();
      }
      break;
    }
    case 'sharePlace': {
      const pack = L.makePack(store, [p.id]);
      try {
        await D.shareFile(JSON.stringify(pack), `codesort-${slug(p.name)}.json`, `Code Sort: ${p.name}`);
      } catch (err) { if (!/cancel/i.test(err.message || '')) toast(err.message); }
      break;
    }
    case 'move': {
      if (!confirm(`Move "${p.name}" to your current position?`)) return;
      try {
        const fix = await D.getPosition();
        lastFix = fix;
        p.lat = fix.latitude; p.lng = fix.longitude;
        await attempt(() => Actions.updatePlace(p), 'Location updated');
        renderSheet(); renderList();
      } catch (err) { toast(err.message); }
      break;
    }
    case 'rename': {
      const name = prompt('Place name', p.name);
      if (name === null) return;
      const rad = prompt('Alert distance in metres', String(p.radius));
      if (rad === null) return;
      const n = Number(rad);
      if (name.trim()) p.name = name.trim();
      if (n >= 10 && n <= 1000) p.radius = Math.round(n);
      await attempt(() => Actions.updatePlace(p));
      renderSheet(); renderList();
      break;
    }
    case 'delete': {
      const msg = p.group
        ? `Delete "${p.name}" for everyone in ${groupOf(p)?.name || 'the group'}?`
        : `Delete "${p.name}"? If you share codes afterwards, it will be deleted for colleagues who import them too.`;
      if (!confirm(msg)) return;
      if (await attempt(() => Actions.deletePlace(p), 'Deleted')) { closeSheet(); renderList(); }
      break;
    }
  }
}

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'place';
}

// ---------- groups tab ----------
function renderGroups() {
  $('groupsOff').classList.toggle('hidden', G.configured);
  $('groupActions').classList.toggle('hidden', !G.configured);
  const groups = Object.values(store.groups);
  $('groupList').innerHTML = groups.map((g) => {
    const n = Object.keys(g.members || {}).length;
    const rc = isAdminOf(g.id) ? reviewCount(g.id) : 0;
    return `<li data-group="${esc(g.id)}">
      <div class="info">
        <div class="name">👥 ${esc(g.name)}</div>
        <div class="meta">${roleLabel[g.role] || 'Member'} · ${n || '…'} member${n === 1 ? '' : 's'} · ${groupPlaces(g.id).length} place${groupPlaces(g.id).length === 1 ? '' : 's'}</div>
      </div>
      ${rc ? `<span class="count" title="Codes to review">${rc}</span>` : ''}
    </li>`;
  }).join('');
  const mine = L.livePlaces(store).filter((p) => !p.group);
  const codes = mine.reduce((s, p) => s + Object.keys(p.codes).length, 0);
  $('shareCount').textContent = `${mine.length} personal place${mine.length === 1 ? '' : 's'}, ${codes} code${codes === 1 ? '' : 's'} on this phone.`;
  renderReviewDot();
}

function renderGroupSheet() {
  const g = store.groups[sheet.id];
  if (!g) return closeSheet();
  const admin = isAdminOf(g.id);
  const owner = g.role === 'owner';
  const me = G.currentUid();
  const members = Object.entries(g.members || {}).sort((a, b) =>
    ['owner', 'admin', 'member'].indexOf(a[1].role) - ['owner', 'admin', 'member'].indexOf(b[1].role) || a[1].name.localeCompare(b[1].name));
  const rc = admin ? reviewCount(g.id) : 0;

  $('sheetContent').innerHTML = `
    <h2>👥 ${esc(g.name)}</h2>
    <div class="muted small">You're ${owner ? 'the owner' : g.role === 'admin' ? 'an admin' : 'a member'} · ${groupPlaces(g.id).length} place${groupPlaces(g.id).length === 1 ? '' : 's'}</div>

    ${admin ? `<button type="button" class="primary" data-act="openReview">Review codes${rc ? ` (${rc})` : ''}</button>` : ''}

    <div class="section-title">Invite people</div>
    <p class="muted small">Anyone with this code can join and see the group's codes. Only send it to people you trust.</p>
    <div class="invite">${esc(G.inviteFor(g.id))}</div>
    <div class="minirow">
      <button type="button" data-act="shareInvite">Send invite</button>
      <button type="button" data-act="copyInvite">Copy</button>
    </div>

    <div class="section-title">Members (${members.length})</div>
    ${members.map(([uid, m]) => `
      <div class="member">
        <span class="n">${esc(m.name)}${uid === me ? ' (you)' : ''}</span>
        ${m.role !== 'member' ? `<span class="badge ${m.role === 'owner' ? 'admin' : 'approved'}">${roleLabel[m.role]}</span>` : ''}
        ${owner && uid !== me ? `<button type="button" data-act="role" data-uid="${esc(uid)}" data-role="${m.role === 'admin' ? 'member' : 'admin'}">${m.role === 'admin' ? 'Remove admin' : 'Make admin'}</button>` : ''}
        ${uid !== me && (owner || (admin && m.role === 'member')) ? `<button type="button" data-act="kick" data-uid="${esc(uid)}">Remove</button>` : ''}
      </div>`).join('')}

    ${admin ? `
      <div class="section-title">Settings</div>
      <label>Votes needed to approve a new code
        <input id="groupThreshold" type="number" min="1" max="50" inputmode="numeric" value="${g.threshold || 3}" />
      </label>
      <button type="button" data-act="saveThreshold">Save</button>
      <button type="button" data-act="renameGroup">Rename group</button>` : ''}

    <button type="button" class="danger" data-act="leave">${owner ? 'Delete group for everyone' : 'Leave group'}</button>
  `;
}

async function handleGroupAction(act, btn) {
  const g = store.groups[sheet.id];
  if (!g) return;
  switch (act) {
    case 'openReview': openSheet(g.id, 'review'); break;
    case 'copyInvite':
      if (await D.copyText(G.inviteFor(g.id))) toast('Invite code copied');
      break;
    case 'shareInvite': {
      const text = `Join "${g.name}" on Code Sort. Open Code Sort → Groups → Join a group, and paste this code:\n\n${G.inviteFor(g.id)}`;
      try {
        if (D.isNative && window.Capacitor?.Plugins?.Share) await window.Capacitor.Plugins.Share.share({ title: 'Code Sort invite', text });
        else if (navigator.share) await navigator.share({ text });
        else if (await D.copyText(text)) toast('Invite copied');
      } catch (e) { if (!/cancel/i.test(e.message || '')) toast(e.message); }
      break;
    }
    case 'role':
      await attempt(() => G.setRole(g.id, btn.dataset.uid, btn.dataset.role),
        btn.dataset.role === 'admin' ? 'Now an admin' : 'Admin removed');
      break;
    case 'kick': {
      const m = g.members[btn.dataset.uid];
      if (!confirm(`Remove ${m?.name || 'this person'} from ${g.name}? They'll stop receiving new codes.`)) return;
      await attempt(() => G.removeMember(g.id, btn.dataset.uid), 'Removed');
      break;
    }
    case 'saveThreshold': {
      const n = Math.min(50, Math.max(1, Math.round(Number($('groupThreshold').value) || 3)));
      await attempt(() => G.setThreshold(g.id, n), 'Saved');
      break;
    }
    case 'renameGroup': {
      const name = prompt('Group name', g.name);
      if (name && name.trim()) await attempt(() => G.renameGroup(g.id, name.trim()), 'Renamed');
      break;
    }
    case 'leave': {
      const msg = g.role === 'owner'
        ? `Delete "${g.name}"? Everyone will lose access to its codes. This can't be undone.`
        : `Leave "${g.name}"? Its codes will be removed from this phone.`;
      if (!confirm(msg)) return;
      if (await attempt(() => G.leaveGroup(g.id), g.role === 'owner' ? 'Group deleted' : 'You left the group')) {
        closeSheet(); await save(); renderGroups(); renderList();
      }
      break;
    }
  }
}

// ---------- admin review ----------
function renderReviewSheet() {
  const g = store.groups[sheet.id];
  if (!g || !isAdminOf(g.id)) return closeSheet();
  const q = L.reviewQueue(groupPlaces(g.id), g.threshold || 3);
  const segs = [
    ['fresh', `New (${q.fresh.length})`],
    ['liked', `👍 Thumbs up (${q.liked.length})`],
    ['disliked', `👎 Thumbs down (${q.disliked.length})`],
  ];
  const items = q[sheet.seg];
  const help = {
    fresh: 'New codes nobody has reviewed yet.',
    liked: `Codes with ${g.threshold || 3}+ net thumbs up. They're already shown to everyone. Approve them to confirm.`,
    disliked: "Codes people have given a thumbs down. They may be out of date. Reject them, or approve them if they still work.",
  }[sheet.seg];

  $('sheetContent').innerHTML = `
    <button type="button" class="mini" data-act="backToGroup" style="margin:0 0 8px">‹ ${esc(g.name)}</button>
    <h2>Review codes</h2>
    <div class="segs">${segs.map(([k, label]) => `<button type="button" data-act="seg" data-seg="${k}" class="${sheet.seg === k ? 'on' : ''}">${label}</button>`).join('')}</div>
    <p class="muted small">${help}</p>
    ${items.length ? items.map(({ place, code, tally }) => `
      <div class="codeitem reviewitem">
        <div class="place">${esc(place.name)}</div>
        <div class="v">${esc(code.value)}</div>
        <div class="muted small">${esc(code.byName)} · ${timeAgo(code.at)} · 👍 ${tally.up} 👎 ${tally.down}${code.note ? ' · ' + esc(code.note) : ''}</div>
        <div class="minirow">
          <button type="button" class="mini approve" data-act="rv" data-action="approve" data-place="${esc(place.id)}" data-code="${esc(code.id)}">Approve</button>
          <button type="button" class="mini reject" data-act="rv" data-action="reject" data-place="${esc(place.id)}" data-code="${esc(code.id)}">Reject</button>
          <button type="button" class="mini" data-act="openPlace" data-place="${esc(place.id)}">Open place</button>
        </div>
      </div>`).join('') : `<p class="empty muted">Nothing to review here.</p>`}
  `;
}

async function handleReviewAction(act, btn) {
  const g = store.groups[sheet.id];
  switch (act) {
    case 'seg': sheet.seg = btn.dataset.seg; renderReviewSheet(); break;
    case 'backToGroup': openSheet(g.id, 'group'); break;
    case 'openPlace': openSheet(btn.dataset.place, 'detail'); break;
    case 'rv': {
      const p = store.places[btn.dataset.place];
      if (p) await attempt(() => Actions.review(p, btn.dataset.code, btn.dataset.action),
        btn.dataset.action === 'approve' ? 'Approved' : 'Rejected');
      break;
    }
  }
}

async function handleSheetClick(e) {
  const btn = e.target.closest('button, [data-close]');
  if (!btn) return;
  if (btn.hasAttribute('data-close')) return closeSheet();
  const act = btn.dataset.act;
  if (!act) return;
  if (sheet.mode === 'group') return handleGroupAction(act, btn);
  if (sheet.mode === 'review') return handleReviewAction(act, btn);
  return handlePlaceAction(act, btn);
}

async function createGroup() {
  if (!store.me.name) return toast('Add your name in Settings first');
  const name = prompt('Group name (e.g. your company or depot)');
  if (!name || !name.trim()) return;
  let gid;
  if (await attempt(async () => { gid = await G.createGroup(name.trim(), store.me.name); await adoptUid(); }, 'Group created')) {
    await save();
    renderGroups();
    openSheet(gid, 'group');
  }
}

async function joinGroup() {
  if (!store.me.name) return toast('Add your name in Settings first');
  const text = $('inviteText').value.trim();
  if (!text) return toast('Paste the invite code first');
  let gid;
  if (await attempt(async () => { gid = await G.joinGroup(text, store.me.name); await adoptUid(); }, 'Joined')) {
    $('inviteText').value = '';
    await save();
    renderGroups();
  }
}

// Once signed in, use the same ID for personal votes as for group votes.
async function adoptUid() {
  const uid = G.currentUid();
  if (!uid || store.me.id === uid) return;
  const old = store.me.id;
  for (const p of Object.values(store.places)) {
    if (p.group) continue;
    if (p.createdBy === old) p.createdBy = uid;
    for (const c of Object.values(p.codes)) {
      if (c.by === old) c.by = uid;
      if (c.votes[old]) { c.votes[uid] = c.votes[old]; delete c.votes[old]; }
    }
  }
  store.me.id = uid;
}

// ---------- add ----------
let addFix = null;
function fillTargets() {
  const sel = $('addTarget');
  const opts = [['', 'Just me (this phone)'], ...Object.values(store.groups).map((g) => [g.id, `👥 ${g.name}`])];
  const want = store.settings.lastTarget && store.groups[store.settings.lastTarget] ? store.settings.lastTarget : (sel.value || '');
  sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  sel.value = opts.some(([v]) => v === want) ? want : '';
}

async function prepareAdd() {
  fillTargets();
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
  const target = $('addTarget').value || null;
  const near = L.livePlaces(store)
    .filter((p) => (p.group || null) === target)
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
  const target = $('addTarget').value || null;
  if (!addFix) return toast('Waiting for your location');
  if (!name) return toast('Give the place a name');
  if (!code) return toast('Enter the code');
  const data = {
    name, code,
    note: $('addNote').value,
    lat: addFix.latitude, lng: addFix.longitude,
    radius: Number($('addRadius').value),
  };
  let pid;
  const ok = await attempt(async () => {
    if (target) pid = await G.addPlace(target, { ...data, byName: store.me.name });
    else pid = L.createPlace(store, data).id;
  });
  if (!ok) return;
  store.settings.lastTarget = target || '';
  await save();
  $('addName').value = ''; $('addCode').value = ''; $('addNote').value = '';
  arrivalState[pid] = { inside: true, lastAlert: Date.now() }; // don't alert for the place you just added
  toast(target ? `Saved and shared with ${store.groups[target].name}` : 'Saved');
  showTab('nearby');
}

// ---------- personal file sharing ----------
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
    renderGroups();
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
  if (document.visibilityState === 'visible' && currentTab() === 'nearby') renderList();
}

async function alertArrival(place) {
  const r = L.resolvePlace(place, th(place));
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

const toggleAlerts = () => (watchHandle ? stopAlerts() : startAlerts());

// ---------- group sync updates ----------
function onGroupChange(gid, info) {
  saveSoon();
  if (info?.removed) toast(`You're no longer in ${info.removed}`, 3500);
  const tab = currentTab();
  if (tab === 'nearby') renderList();
  else if (tab === 'groups') renderGroups();
  else renderReviewDot();
  if (sheet.mode && !$('sheet').classList.contains('hidden')) {
    // don't wipe what someone is typing
    if (document.activeElement?.tagName !== 'INPUT') renderSheet();
  }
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
  $('groupList').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-group]');
    if (li) openSheet(li.dataset.group, 'group');
  });
  $('sheet').addEventListener('click', handleSheetClick);
  $('addSave').addEventListener('click', saveNew);
  $('addTarget').addEventListener('change', checkNearbyExisting);
  $('alertsPill').addEventListener('click', toggleAlerts);
  $('setAlerts').addEventListener('click', toggleAlerts);
  $('createGroup').addEventListener('click', createGroup);
  $('joinGroup').addEventListener('click', joinGroup);

  $('shareFile').addEventListener('click', async () => {
    if (!L.makePack(store).places.length) return toast('No personal codes to share');
    try {
      const date = new Date().toISOString().slice(0, 10);
      await D.shareFile(JSON.stringify(L.makePack(store)), `codesort-codes-${date}.json`, 'Code Sort codes');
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
    if (!confirm('Delete every personal code on this phone? Group codes stay in their groups. This cannot be undone.')) return;
    for (const p of Object.values(store.places)) if (!p.group) delete store.places[p.id];
    await save();
    renderList();
    toast('Personal codes deleted');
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
  const fresh = L.emptyStore();
  store.settings = { ...fresh.settings, ...store.settings };
  store.groups = store.groups || {};
  await save();
  wire();
  renderList();
  if (!store.me.name) $('welcome').classList.remove('hidden');
  if (store.settings.alertsOn) startAlerts();
  refreshPosition(true);
  try {
    await G.init(store, onGroupChange);
    await adoptUid();
  } catch (e) {
    console.warn('groups unavailable', e);
  }
}

init();
