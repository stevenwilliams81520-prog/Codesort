// End-to-end encryption for group data.
// Each group has a random 256-bit key that only exists on members' phones
// and inside the invite code. The server only ever sees encrypted data.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes) {
  let s = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomId(bytes = 12) {
  return b64url(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));
}

export function newGroupSecret() {
  return b64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

const keyCache = new Map();
async function importKey(secret) {
  if (!keyCache.has(secret)) {
    keyCache.set(secret, subtle.importKey('raw', unb64url(secret), 'AES-GCM', false, ['encrypt', 'decrypt']));
  }
  return keyCache.get(secret);
}

export async function encryptJSON(secret, obj) {
  const key = await importKey(secret);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return b64url(iv) + '.' + b64url(ct);
}

export async function decryptJSON(secret, blob) {
  const [ivS, ctS] = String(blob).split('.');
  const key = await importKey(secret);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64url(ivS) }, key, unb64url(ctS));
  return JSON.parse(dec.decode(pt));
}

async function sha256Hex(text) {
  const h = await subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Proof that someone holds the invite code, without revealing the key.
// The server stores sha256(proof) and checks a joining member's proof against it.
export async function joinProof(secret) {
  return sha256Hex('codesort-join:' + secret);
}
export async function joinHash(secret) {
  return sha256Hex(await joinProof(secret));
}

// Invite code: CS1.<groupId>.<secret>
export function makeInvite(groupId, secret) {
  return `CS1.${groupId}.${secret}`;
}

export function parseInvite(text) {
  const m = String(text).trim().match(/CS1\.([A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{43})/);
  if (!m) throw new Error("That isn't a valid Code Sort invite code.");
  return { groupId: m[1], secret: m[2] };
}
