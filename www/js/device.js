// Thin wrappers over Capacitor plugins, with browser fallbacks so the
// app can be tried in a normal browser during development.

const Cap = window.Capacitor;
export const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const P = (Cap && Cap.Plugins) || {};
const STORE_KEY = 'codespot.store.v1';

// ---------- storage (on the phone only) ----------
export async function loadStore() {
  try {
    if (isNative && P.Preferences) {
      const { value } = await P.Preferences.get({ key: STORE_KEY });
      return value ? JSON.parse(value) : null;
    }
    const v = localStorage.getItem(STORE_KEY);
    return v ? JSON.parse(v) : null;
  } catch (e) {
    console.error('loadStore failed', e);
    return null;
  }
}

export async function saveStore(store) {
  const text = JSON.stringify(store);
  if (isNative && P.Preferences) await P.Preferences.set({ key: STORE_KEY, value: text });
  else localStorage.setItem(STORE_KEY, text);
}

// ---------- one-off position ----------
export async function getPosition() {
  if (isNative && P.Geolocation) {
    let perm = await P.Geolocation.checkPermissions();
    if (perm.location !== 'granted') perm = await P.Geolocation.requestPermissions();
    if (perm.location === 'denied') throw new Error('Location permission is off. Turn it on in Settings.');
    const pos = await P.Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000 });
    return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy, time: pos.timestamp };
  }
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available on this device.'));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy, time: pos.timestamp }),
      (err) => reject(new Error(err.message || 'Could not get your location.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 }
    );
  });
}

// ---------- background watching ----------
export async function startWatch(onFix, onError) {
  if (isNative && P.BackgroundGeolocation) {
    const id = await P.BackgroundGeolocation.addWatcher(
      {
        backgroundTitle: 'Code Sort is watching for places',
        backgroundMessage: "You'll get an alert when you reach a place with a saved code.",
        requestPermissions: true,
        stale: false,
        distanceFilter: 10,
      },
      (location, error) => {
        if (error) {
          if (error.code === 'NOT_AUTHORIZED') {
            onError && onError(new Error('NOT_AUTHORIZED'));
          } else {
            onError && onError(error);
          }
          return;
        }
        if (location) onFix(location);
      }
    );
    return { native: true, id };
  }
  if (!navigator.geolocation) throw new Error('Location is not available.');
  const id = navigator.geolocation.watchPosition(
    (pos) => onFix({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy, time: pos.timestamp }),
    (err) => onError && onError(err),
    { enableHighAccuracy: true }
  );
  return { native: false, id };
}

export async function stopWatch(handle) {
  if (!handle) return;
  if (handle.native) await P.BackgroundGeolocation.removeWatcher({ id: handle.id });
  else navigator.geolocation.clearWatch(handle.id);
}

export async function openLocationSettings() {
  if (isNative && P.BackgroundGeolocation) await P.BackgroundGeolocation.openSettings();
}

// ---------- notifications ----------
export async function ensureNotificationPermission() {
  if (isNative && P.LocalNotifications) {
    let p = await P.LocalNotifications.checkPermissions();
    if (p.display !== 'granted') p = await P.LocalNotifications.requestPermissions();
    return p.display === 'granted';
  }
  if ('Notification' in window) {
    if (Notification.permission === 'granted') return true;
    return (await Notification.requestPermission()) === 'granted';
  }
  return false;
}

function idFor(placeId) {
  let h = 0;
  for (let i = 0; i < placeId.length; i++) h = (h * 31 + placeId.charCodeAt(i)) | 0;
  return Math.abs(h) % 2000000000;
}

export async function notify({ placeId, title, body }) {
  if (isNative && P.LocalNotifications) {
    await P.LocalNotifications.schedule({
      notifications: [{ id: idFor(placeId), title, body, extra: { placeId } }],
    });
  } else if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(title, { body });
  }
}

export function onNotificationTap(cb) {
  if (isNative && P.LocalNotifications) {
    P.LocalNotifications.addListener('localNotificationActionPerformed', (e) => {
      const placeId = e?.notification?.extra?.placeId;
      if (placeId) cb(placeId);
    });
  }
}

// ---------- sharing ----------
export async function shareFile(text, filename, title) {
  if (isNative && P.Filesystem && P.Share) {
    const res = await P.Filesystem.writeFile({ path: filename, data: text, directory: 'CACHE', encoding: 'utf8' });
    await P.Share.share({ title, dialogTitle: title, files: [res.uri] });
    return;
  }
  const file = new File([text], filename, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ title, files: [file] });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
