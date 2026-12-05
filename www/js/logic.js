// Pure data logic: no device APIs here, so it can be unit-tested in Node.

export const PACK_APP = 'codespot';
export const PACK_VERSION = 1;

export function uid(prefix = '') {
  const rand = Math.random().toString(36).slice(2, 10);
  return prefix + Date.now().toString(36) + rand;
}

export function emptyStore() {
  return {
    version: 1,
    me: { id: uid('u_'), name: '' },
    settings: {
      threshold: 3,          // net upvotes needed to approve a new code (personal codes)
      radius: 60,            // default alert radius in metres
      showCodeInNotification: false,
      alertsOn: false,
    },
    places: {},
    groups: {},            // groupId -> { id, secret, name, role, threshold }
  };
}

export function thresholdFor(store, place) {
  if (place.group && store.groups?.[place.group]) return store.groups[place.group].threshold || 3;
  return store.settings.threshold;
}

// ---------- distance ----------
export function distanceMetres(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function formatDistance(m) {
  if (m == null || !isFinite(m)) return '';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

// ---------- places & codes ----------
export function createPlace(store, { name, note = '', lat, lng, radius, code, codeNote = '' }) {
  const now = Date.now();
  const place = {
    id: uid('p_'),
    name: name.trim(),
    note: note.trim(),
    lat, lng,
    radius: radius || store.settings.radius,
    createdBy: store.me.id,
    createdAt: now,
    updatedAt: now,
    deleted: null,
    codes: {},
  };
  store.places[place.id] = place;
  if (code && code.trim()) addCode(store, place.id, code, codeNote);
  return place;
}

export function addCode(store, placeId, value, note = '') {
  const place = store.places[placeId];
  if (!place) throw new Error('Unknown place');
  const v = value.trim();
  // If this exact code already exists, just upvote it rather than duplicating.
  const existing = Object.values(place.codes).find((c) => c.value === v);
  if (existing) {
    vote(store, placeId, existing.id, 1);
    return existing;
  }
  const now = Date.now();
  const code = {
    id: uid('c_'),
    value: v,
    note: note.trim(),
    by: store.me.id,
    byName: store.me.name || 'Someone',
    at: now,
    votes: { [store.me.id]: { v: 1, at: now } }, // submitter backs their own code
  };
  place.codes[code.id] = code;
  place.updatedAt = now;
  return code;
}

// v: 1 (up), -1 (down), 0 (clear)
export function vote(store, placeId, codeId, v) {
  const code = store.places[placeId]?.codes[codeId];
  if (!code) throw new Error('Unknown code');
  code.votes[store.me.id] = { v, at: Date.now() };
}

export function score(code) {
  return Object.values(code.votes).reduce((s, x) => s + (x.v || 0), 0);
}

export function tally(code) {
  let up = 0, down = 0;
  for (const x of Object.values(code.votes)) {
    if (x.v > 0) up++;
    else if (x.v < 0) down++;
  }
  return { up, down, net: up - down };
}

export function lastConfirmed(code) {
  let t = 0;
  for (const x of Object.values(code.votes)) if (x.v > 0 && x.at > t) t = x.at;
  return t || code.at;
}

/**
 * Works out which code to show for a place.
 * - Codes an admin rejected are never shown as the current code.
 * - "approved": the newest code that an admin approved, or whose net
 *   score has reached the threshold.
 * - otherwise "unconfirmed": the best-scoring code (oldest wins a tie).
 * - "disputed" is set when the shown code has more down than up votes.
 * - "proposed" lists newer codes that are still collecting votes.
 */
export function resolvePlace(place, threshold) {
  const all = Object.values(place.codes).sort((a, b) => a.at - b.at);
  const codes = all.filter((c) => c.review?.action !== 'reject');
  const rejected = all.filter((c) => c.review?.action === 'reject');
  if (!codes.length) return { current: null, status: 'none', disputed: false, proposed: [], others: rejected };

  const approved = codes.filter((c) => c.review?.action === 'approve' || score(c) >= threshold);
  let current, status;
  if (approved.length) {
    current = approved[approved.length - 1];
    status = 'approved';
  } else {
    current = codes.reduce((best, c) => (score(c) > score(best) ? c : best), codes[0]);
    status = 'unconfirmed';
  }
  const t = tally(current);
  const disputed = t.down > t.up;
  const idx = codes.indexOf(current);
  const proposed = codes.slice(idx + 1).filter((c) => score(c) > -threshold);
  const others = codes.filter((c) => c !== current && !proposed.includes(c)).concat(rejected);
  return { current, status, disputed, adminApproved: current.review?.action === 'approve', proposed, others };
}

/**
 * Admin review lists for a set of places.
 * - fresh: codes nobody has reviewed yet that haven't reached the threshold
 * - liked: unreviewed codes that reached the threshold on votes alone
 * - disliked: codes (not already rejected) with thumbs down at least
 *   matching their thumbs up
 */
export function reviewQueue(places, threshold) {
  const fresh = [], liked = [], disliked = [];
  for (const p of places) {
    for (const c of Object.values(p.codes)) {
      if (c.review?.action === 'reject') continue;
      const t = tally(c);
      const item = { place: p, code: c, tally: t };
      const bad = t.down > 0 && t.down >= t.up;
      if (bad) disliked.push(item);
      if (c.review) continue;
      if (t.net >= threshold) liked.push(item);
      else if (!bad) fresh.push(item);
    }
  }
  const newest = (a, b) => b.code.at - a.code.at;
  fresh.sort(newest);
  liked.sort((a, b) => b.tally.net - a.tally.net || newest(a, b));
  disliked.sort((a, b) => (b.tally.down - b.tally.up) - (a.tally.down - a.tally.up) || newest(a, b));
  return { fresh, liked, disliked };
}

export function deletePlace(store, placeId) {
  const p = store.places[placeId];
  if (!p) return;
  p.deleted = { by: store.me.id, at: Date.now() };
  p.updatedAt = Date.now();
}

export function livePlaces(store) {
  return Object.values(store.places).filter((p) => !p.deleted);
}

// ---------- sharing ----------
export function makePack(store, placeIds = null) {
  const places = Object.values(store.places).filter(
    (p) => !p.group && (!placeIds || placeIds.includes(p.id))
  );
  return {
    app: PACK_APP,
    v: PACK_VERSION,
    exportedAt: Date.now(),
    from: { id: store.me.id, name: store.me.name },
    places,
  };
}

export function parsePack(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That doesn't look like a Code Sort share file.");
  }
  if (!data || data.app !== PACK_APP || !Array.isArray(data.places)) {
    throw new Error("That doesn't look like a Code Sort share file.");
  }
  for (const p of data.places) {
    if (!p.id || typeof p.lat !== 'number' || typeof p.lng !== 'number' || typeof p.codes !== 'object') {
      throw new Error('The share file is damaged or incomplete.');
    }
  }
  return data;
}

/**
 * Merges an incoming pack into the store. Nothing is ever lost:
 * places and codes are combined, and for each person's vote the most
 * recent one wins. Returns counts for a summary message.
 */
export function mergePack(store, pack) {
  const res = { newPlaces: 0, newCodes: 0, votes: 0, updatedPlaces: 0 };
  for (const inc of pack.places) {
    if (inc.group) continue; // group codes only travel through the group
    const cur = store.places[inc.id];
    if (!cur) {
      store.places[inc.id] = structuredClone(inc);
      res.newPlaces++;
      res.newCodes += Object.keys(inc.codes).length;
      continue;
    }
    // place details: newest edit wins
    if ((inc.updatedAt || 0) > (cur.updatedAt || 0)) {
      for (const k of ['name', 'note', 'lat', 'lng', 'radius', 'updatedAt']) cur[k] = inc[k];
      res.updatedPlaces++;
    }
    // deletion is kept if either side deleted it
    if (inc.deleted && !cur.deleted) cur.deleted = inc.deleted;

    for (const ic of Object.values(inc.codes)) {
      const cc = cur.codes[ic.id];
      if (!cc) {
        cur.codes[ic.id] = structuredClone(ic);
        res.newCodes++;
        continue;
      }
      for (const [u, iv] of Object.entries(ic.votes || {})) {
        const cv = cc.votes[u];
        if (!cv || iv.at > cv.at) {
          cc.votes[u] = { ...iv };
          res.votes++;
        }
      }
    }
  }
  return res;
}

// ---------- proximity ----------
/**
 * Given a location fix, returns places the user has just arrived at.
 * `state` keeps which places we're inside so we only alert on arrival,
 * and only alert again after leaving (well outside the radius).
 */
export function checkArrivals(places, fix, state, { minGapMs = 10 * 60 * 1000 } = {}) {
  const arrivals = [];
  const now = fix.time || Date.now();
  for (const p of places) {
    const d = distanceMetres(fix.latitude, fix.longitude, p.lat, p.lng);
    const inside = d <= p.radius;
    const s = state[p.id] || { inside: false, lastAlert: 0 };
    if (inside && !s.inside) {
      s.inside = true;
      if (now - s.lastAlert >= minGapMs) {
        s.lastAlert = now;
        arrivals.push({ place: p, distance: d });
      }
    } else if (!inside && s.inside && d > p.radius * 2 + 30) {
      s.inside = false; // properly left, so the next arrival alerts again
    }
    state[p.id] = s;
  }
  return arrivals;
}
