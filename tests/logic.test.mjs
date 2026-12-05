import assert from 'node:assert/strict';
import * as L from '../www/js/logic.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

function userStore(name) {
  const s = L.emptyStore();
  s.me.name = name;
  return s;
}

test('creating a place adds the first code, upvoted by its creator', () => {
  const s = userStore('Steve');
  const p = L.createPlace(s, { name: '12 High St', lat: 53.3, lng: -3.8, code: '1234' });
  const r = L.resolvePlace(p, 3);
  assert.equal(r.current.value, '1234');
  assert.equal(r.status, 'unconfirmed');
  assert.equal(L.score(r.current), 1);
});

test('a new code only replaces the old one once it reaches the threshold', () => {
  const a = userStore('A');
  const p = L.createPlace(a, { name: 'Gate', lat: 0, lng: 0, code: '1111' });
  const c2 = L.addCode(a, p.id, '2222');
  // 2222 has 1 vote, 1111 has 1 vote → tie, older one shown
  assert.equal(L.resolvePlace(p, 3).current.value, '1111');
  assert.equal(L.resolvePlace(p, 3).proposed[0].value, '2222');
  // two more users upvote 2222
  c2.votes['u_b'] = { v: 1, at: Date.now() };
  c2.votes['u_c'] = { v: 1, at: Date.now() };
  const r = L.resolvePlace(p, 3);
  assert.equal(r.current.value, '2222');
  assert.equal(r.status, 'approved');
});

test('downvotes mark a code as disputed', () => {
  const a = userStore('A');
  const p = L.createPlace(a, { name: 'Gate', lat: 0, lng: 0, code: '1111' });
  const c = Object.values(p.codes)[0];
  c.votes['u_b'] = { v: -1, at: 1 };
  c.votes['u_c'] = { v: -1, at: 1 };
  assert.equal(L.resolvePlace(p, 3).disputed, true);
});

test('adding a duplicate code upvotes the existing one', () => {
  const a = userStore('A');
  const p = L.createPlace(a, { name: 'X', lat: 0, lng: 0, code: '999' });
  a.me.id = 'u_other';
  L.addCode(a, p.id, ' 999 ');
  assert.equal(Object.keys(p.codes).length, 1);
  assert.equal(L.score(Object.values(p.codes)[0]), 2);
});

test('share packs merge both ways without losing anything', () => {
  const a = userStore('A');
  const b = userStore('B');
  const p = L.createPlace(a, { name: 'Flats', lat: 1, lng: 1, code: '4321' });
  // A shares with B
  const res1 = L.mergePack(b, L.parsePack(JSON.stringify(L.makePack(a))));
  assert.equal(res1.newPlaces, 1);
  // B upvotes and suggests a new code, then shares back
  const codeId = Object.keys(b.places[p.id].codes)[0];
  L.vote(b, p.id, codeId, 1);
  L.addCode(b, p.id, '5555');
  const res2 = L.mergePack(a, L.parsePack(JSON.stringify(L.makePack(b))));
  assert.equal(res2.newCodes, 1);
  assert.ok(res2.votes >= 1);
  assert.equal(L.score(a.places[p.id].codes[codeId]), 2);
  // merging the same pack again changes nothing
  const res3 = L.mergePack(a, L.parsePack(JSON.stringify(L.makePack(b))));
  assert.deepEqual(res3, { newPlaces: 0, newCodes: 0, votes: 0, updatedPlaces: 0 });
});

test('newest vote from the same person wins on merge', () => {
  const a = userStore('A');
  const p = L.createPlace(a, { name: 'X', lat: 0, lng: 0, code: '1' });
  const b = structuredClone(a);
  const cid = Object.keys(p.codes)[0];
  a.places[p.id].codes[cid].votes[a.me.id] = { v: -1, at: Date.now() + 1000 };
  L.mergePack(b, L.makePack(a));
  assert.equal(b.places[p.id].codes[cid].votes[a.me.id].v, -1);
});

test('rejects files that are not share packs', () => {
  assert.throws(() => L.parsePack('hello'));
  assert.throws(() => L.parsePack('{"app":"other","places":[]}'));
});

test('arrival alerts fire once on entry and again only after leaving', () => {
  const s = userStore('A');
  const p = L.createPlace(s, { name: 'X', lat: 53.0, lng: -3.0, radius: 50, code: '1' });
  const state = {};
  const far = { latitude: 53.01, longitude: -3.0, time: 0 };
  const near = { latitude: 53.0002, longitude: -3.0, time: 1 }; // ~22 m
  assert.equal(L.checkArrivals([p], far, state).length, 0);
  assert.equal(L.checkArrivals([p], near, state, { minGapMs: 0 }).length, 1);
  assert.equal(L.checkArrivals([p], near, state, { minGapMs: 0 }).length, 0);
  L.checkArrivals([p], far, state, { minGapMs: 0 });
  assert.equal(L.checkArrivals([p], near, state, { minGapMs: 0 }).length, 1);
});

test('distance calculation is sensible', () => {
  const d = L.distanceMetres(53.0, -3.0, 53.001, -3.0);
  assert.ok(d > 105 && d < 117, String(d));
});

test('admin approval makes a code current straight away', () => {
  const a = userStore('A');
  const p = L.createPlace(a, { name: 'G', lat: 0, lng: 0, code: '1111' });
  const c2 = L.addCode(a, p.id, '2222');
  assert.equal(L.resolvePlace(p, 3).current.value, '1111');
  c2.review = { action: 'approve', by: 'admin', at: Date.now() };
  const r = L.resolvePlace(p, 3);
  assert.equal(r.current.value, '2222');
  assert.equal(r.adminApproved, true);
});

test('rejected codes are never shown as current', () => {
  const a = userStore('A');
  const p = L.createPlace(a, { name: 'G', lat: 0, lng: 0, code: '1111' });
  const c1 = Object.values(p.codes)[0];
  c1.votes.x = { v: 1, at: 1 }; c1.votes.y = { v: 1, at: 1 };
  c1.review = { action: 'reject', by: 'admin', at: 2 };
  const r = L.resolvePlace(p, 3);
  assert.equal(r.current, null);
  assert.equal(r.others.length, 1);
});

test('review queue sorts codes into new, thumbs up and thumbs down', () => {
  const a = userStore('A');
  const p = L.createPlace(a, { name: 'G', lat: 0, lng: 0, code: 'NEW1' });
  const liked = L.addCode(a, p.id, 'LIKED');
  liked.votes.x = { v: 1, at: 1 }; liked.votes.y = { v: 1, at: 1 };
  const bad = L.addCode(a, p.id, 'BAD');
  bad.votes.x = { v: -1, at: 1 }; bad.votes.y = { v: -1, at: 1 };
  const done = L.addCode(a, p.id, 'DONE');
  done.review = { action: 'approve', by: 'z', at: 1 };
  const tie = L.addCode(a, p.id, 'TIE'); // 1 up (creator), 1 down
  tie.votes.x = { v: -1, at: 1 };
  const q = L.reviewQueue([p], 3);
  assert.deepEqual(q.fresh.map((i) => i.code.value), ['NEW1']);
  assert.deepEqual(q.liked.map((i) => i.code.value), ['LIKED']);
  assert.deepEqual(q.disliked.map((i) => i.code.value), ['BAD', 'TIE']);
});

test('personal share files never include group codes', () => {
  const a = userStore('A');
  L.createPlace(a, { name: 'Mine', lat: 0, lng: 0, code: '1' });
  const g = L.createPlace(a, { name: 'Work', lat: 0, lng: 0, code: '2' });
  g.group = 'grp1';
  const pack = L.makePack(a);
  assert.deepEqual(pack.places.map((p) => p.name), ['Mine']);
});

console.log(`\n${passed} tests passed`);
