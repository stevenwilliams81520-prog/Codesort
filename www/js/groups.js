// Group sync: shares codes with everyone in a group through Firebase.
// Names, addresses, locations and codes are encrypted on the phone with the
// group's key (which only travels inside the invite code), so the server -
// and whoever runs it - can't read them.

import * as F from './vendor/firebase.js';
import * as C from './crypto.js';
import { firebaseConfig } from './firebase-config.js';

export const configured = !!(firebaseConfig?.apiKey && !firebaseConfig.apiKey.startsWith('PASTE'));

let auth = null;
let db = null;
let uid = null;
let store = null;
let onChange = () => {};
const subs = {};   // groupId -> [unsubscribe functions]
const cache = {};  // groupId -> raw decrypted docs
const timers = {};

export function currentUid() { return uid; }

export async function init(theStore, changeHandler) {
  store = theStore;
  onChange = changeHandler;
  if (!configured) return;
  const app = F.initializeApp(firebaseConfig);
  auth = F.initializeAuth(app, { persistence: [F.indexedDBLocalPersistence, F.browserLocalPersistence] });
  try {
    db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentSingleTabManager() }) });
  } catch {
    db = F.initializeFirestore(app, {});
  }
  await new Promise((resolve) => {
    const stop = F.onAuthStateChanged(auth, (u) => { uid = u?.uid || null; stop(); resolve(); });
  });
  for (const gid of Object.keys(store.groups || {})) listen(gid);
}

export function setStore(s) { store = s; }

export async function ensureSignedIn() {
  if (!configured) throw new Error("Groups aren't set up in this version of the app yet.");
  if (auth.currentUser) return (uid = auth.currentUser.uid);
  try {
    const cred = await F.signInAnonymously(auth);
    return (uid = cred.user.uid);
  } catch (e) {
    throw new Error('Could not connect. Check you have signal and try again.');
  }
}

const gref = (gid, ...path) => F.doc(db, 'groups', gid, ...path);
const gcol = (gid, name) => F.collection(db, 'groups', gid, name);
const secretOf = (gid) => store.groups[gid].secret;

// ---------- create / join / leave ----------
export async function createGroup(name, myName) {
  await ensureSignedIn();
  const gid = C.randomId(12);
  const secret = C.newGroupSecret();
  const batch = F.writeBatch(db);
  batch.set(gref(gid), {
    ownerUid: uid,
    createdAt: Date.now(),
    joinHash: await C.joinHash(secret),
    nameEnc: await C.encryptJSON(secret, { name }),
    threshold: 3,
  });
  batch.set(gref(gid, 'members', uid), {
    role: 'owner',
    nameEnc: await C.encryptJSON(secret, { name: myName }),
    joinedAt: Date.now(),
    proof: await C.joinProof(secret),
  });
  await batch.commit();
  store.groups[gid] = { id: gid, secret, name, role: 'owner', threshold: 3, members: {} };
  listen(gid);
  return gid;
}

export async function joinGroup(inviteText, myName) {
  const { groupId: gid, secret } = C.parseInvite(inviteText);
  if (store.groups[gid]) throw new Error("You're already in this group.");
  await ensureSignedIn();
  try {
    await F.setDoc(gref(gid, 'members', uid), {
      role: 'member',
      nameEnc: await C.encryptJSON(secret, { name: myName }),
      joinedAt: Date.now(),
      proof: await C.joinProof(secret),
    });
  } catch (e) {
    if (/permission/i.test(e.code || e.message)) {
      throw new Error("That invite code wasn't accepted. The group may have been deleted, or you may already be a member.");
    }
    throw new Error('Could not join. Check you have signal and try again.');
  }
  const snap = await F.getDoc(gref(gid));
  let name = 'Group';
  try { name = (await C.decryptJSON(secret, snap.data().nameEnc)).name; } catch {}
  store.groups[gid] = { id: gid, secret, name, role: 'member', threshold: snap.data()?.threshold || 3, members: {} };
  listen(gid);
  return gid;
}

export function inviteFor(gid) {
  return C.makeInvite(gid, secretOf(gid));
}

export async function leaveGroup(gid) {
  const g = store.groups[gid];
  if (g.role === 'owner') {
    await F.deleteDoc(gref(gid)); // deleting the group locks everyone out
  }
  try { await F.deleteDoc(gref(gid, 'members', uid)); } catch {}
  forget(gid);
}

function forget(gid) {
  if (!store.groups[gid]) return;
  (subs[gid] || []).forEach((u) => u());
  delete subs[gid];
  delete cache[gid];
  delete store.groups[gid];
  for (const p of Object.values(store.places)) if (p.group === gid) delete store.places[p.id];
  onChange(gid);
}

// ---------- live sync ----------
function listen(gid) {
  (subs[gid] || []).forEach((u) => u());
  cache[gid] = { group: null, members: {}, places: {}, codes: {}, votes: {}, decisions: {} };
  const secret = secretOf(gid);

  const onError = (e) => {
    console.warn('group sync error', gid, e);
    if (e.code === 'permission-denied' && store.groups[gid]) {
      // removed from the group, or the group was deleted
      const name = store.groups[gid].name;
      forget(gid);
      onChange(gid, { removed: name || 'a group' });
    }
  };

  const watchCol = (name, decrypt) =>
    F.onSnapshot(gcol(gid, name), async (snap) => {
      const out = {};
      await Promise.all(snap.docs.map(async (d) => {
        try { out[d.id] = await decrypt(d.data(), d.id); } catch (e) { /* skip unreadable docs */ }
      }));
      cache[gid][name] = out;
      scheduleRebuild(gid);
    }, onError);

  subs[gid] = [
    F.onSnapshot(gref(gid), async (snap) => {
      if (!snap.exists()) {
        if (!snap.metadata.fromCache && store.groups[gid]) { const n = store.groups[gid].name; forget(gid); onChange(gid, { removed: n }); }
        return;
      }
      const data = snap.data();
      let name = store.groups[gid]?.name;
      try { name = (await C.decryptJSON(secret, data.nameEnc)).name; } catch {}
      cache[gid].group = { ...data, name };
      scheduleRebuild(gid);
    }, onError),
    watchCol('members', async (d) => ({ role: d.role, joinedAt: d.joinedAt, name: (await C.decryptJSON(secret, d.nameEnc)).name })),
    watchCol('places', async (d) => ({ ...(await C.decryptJSON(secret, d.enc)), createdBy: d.createdBy, updatedAt: d.updatedAt })),
    watchCol('codes', async (d) => ({ ...(await C.decryptJSON(secret, d.enc)), placeId: d.placeId, by: d.by, at: d.at })),
    watchCol('votes', async (d) => d),
    watchCol('decisions', async (d) => d),
  ];
}

function scheduleRebuild(gid) {
  clearTimeout(timers[gid]);
  timers[gid] = setTimeout(() => rebuild(gid), 60);
}

function rebuild(gid) {
  const c = cache[gid];
  const g = store.groups[gid];
  if (!c || !g) return;
  if (c.group) {
    g.name = c.group.name || g.name;
    g.threshold = c.group.threshold || 3;
    g.ownerUid = c.group.ownerUid;
  }
  g.members = c.members;
  if (c.members[uid]) g.role = c.members[uid].role;

  for (const p of Object.values(store.places)) if (p.group === gid) delete store.places[p.id];
  for (const [pid, d] of Object.entries(c.places)) {
    store.places[pid] = {
      id: pid, group: gid,
      name: d.name, note: d.note || '', lat: d.lat, lng: d.lng, radius: d.radius || 60,
      createdBy: d.createdBy, createdAt: d.createdAt || d.updatedAt, updatedAt: d.updatedAt,
      deleted: null, codes: {},
    };
  }
  for (const [cid, d] of Object.entries(c.codes)) {
    const p = store.places[d.placeId];
    if (!p || p.group !== gid) continue;
    const dec = c.decisions[cid];
    p.codes[cid] = {
      id: cid, value: d.value, note: d.note || '', by: d.by, byName: d.byName || 'Someone', at: d.at,
      votes: {}, review: dec ? { action: dec.action, by: dec.by, at: dec.at } : null,
    };
  }
  for (const v of Object.values(c.votes)) {
    const p = store.places[v.placeId];
    const code = p?.codes[v.codeId];
    if (code && p.group === gid) code.votes[v.uid] = { v: v.v, at: v.at };
  }
  onChange(gid);
}

// ---------- writes (work offline; Firebase sends them when there's signal) ----------
export async function addPlace(gid, { name, note = '', lat, lng, radius, code, codeNote = '', byName }) {
  const pid = C.randomId(12);
  await F.setDoc(gref(gid, 'places', pid), {
    enc: await C.encryptJSON(secretOf(gid), { name: name.trim(), note: note.trim(), lat, lng, radius, createdAt: Date.now() }),
    createdBy: uid,
    updatedAt: Date.now(),
  });
  if (code && code.trim()) await addCode(gid, pid, code, codeNote, byName);
  return pid;
}

export async function updatePlace(place) {
  const gid = place.group;
  await F.setDoc(gref(gid, 'places', place.id), {
    enc: await C.encryptJSON(secretOf(gid), {
      name: place.name, note: place.note, lat: place.lat, lng: place.lng, radius: place.radius, createdAt: place.createdAt,
    }),
    createdBy: place.createdBy,
    updatedAt: Date.now(),
  });
}

export async function deletePlace(place) {
  await F.deleteDoc(gref(place.group, 'places', place.id));
}

export async function addCode(gid, placeId, value, note = '', byName = 'Someone') {
  const v = value.trim();
  const existing = Object.values(store.places[placeId]?.codes || {}).find((c) => c.value === v);
  if (existing) return vote(gid, placeId, existing.id, 1);
  const cid = C.randomId(12);
  await F.setDoc(gref(gid, 'codes', cid), {
    placeId,
    enc: await C.encryptJSON(secretOf(gid), { value: v, note: note.trim(), byName }),
    by: uid,
    at: Date.now(),
  });
  await vote(gid, placeId, cid, 1);
}

export async function vote(gid, placeId, codeId, v) {
  const ref = gref(gid, 'votes', `${codeId}_${uid}`);
  if (!v) return F.deleteDoc(ref);
  return F.setDoc(ref, { uid, codeId, placeId, v, at: Date.now() });
}

export async function review(gid, placeId, codeId, action) {
  const ref = gref(gid, 'decisions', codeId);
  if (!action) return F.deleteDoc(ref);
  return F.setDoc(ref, { placeId, action, by: uid, at: Date.now() });
}

export async function setRole(gid, memberUid, role) {
  return F.updateDoc(gref(gid, 'members', memberUid), { role });
}

export async function removeMember(gid, memberUid) {
  return F.deleteDoc(gref(gid, 'members', memberUid));
}

export async function setThreshold(gid, n) {
  return F.updateDoc(gref(gid), { threshold: n });
}

export async function renameGroup(gid, name) {
  return F.updateDoc(gref(gid), { nameEnc: await C.encryptJSON(secretOf(gid), { name }) });
}
