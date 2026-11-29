// 아주 작은 IndexedDB 키-값 저장소 (일정 캐시·이 기기 일정)
let dbp;
const open = () => (dbp ||= new Promise((res, rej) => {
  const r = indexedDB.open('my-planner', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
}));
const tx = async (mode, fn) => {
  const db = await open();
  return new Promise((res, rej) => {
    const q = fn(db.transaction('kv', mode).objectStore('kv'));
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
};
export const get = k => tx('readonly', s => s.get(k)).catch(() => undefined);
export const set = (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => {});
export const del = k => tx('readwrite', s => s.delete(k)).catch(() => {});

export const prefs = (() => { try { return JSON.parse(localStorage.getItem('prefs')) || {}; } catch { return {}; } })();
export const savePrefs = () => { try { localStorage.setItem('prefs', JSON.stringify(prefs)); } catch {} };
