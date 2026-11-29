// 루틴(습관). 요일을 정해 반복하고 날마다 체크. 할 일과 같이 드라이브로 동기화(sync.js).
// log: { 'YYYY-MM-DD': { v: 1(함)|0(취소), t: 고친 시각 } } — 날짜별로 더 나중에 고친 쪽이 이김
import * as store from './store.js';
import { uid, ymd, parseYmd, addDays } from './util.js';

let items = [], deleted = {};
const listeners = new Set();
export const onChange = fn => listeners.add(fn);

const norm = r => ({ days: [], start: '', color: '#3B6EF5', log: {}, order: 0, ...r, updated: r.updated || r.created || 0 });
export async function load() {
  items = ((await store.get('routines')) || []).map(norm);
  deleted = (await store.get('routineDeleted')) || {};
}
const persist = (notify = true) => {
  store.set('routines', items); store.set('routineDeleted', deleted);
  if (notify) listeners.forEach(fn => fn());
};
export const all = () => [...items].sort((a, b) => a.order - b.order || a.created - b.created);

export function add({ name, days, start, color }) {
  const now = Date.now();
  const r = norm({ id: 'r' + uid(), name, days, start: start || ymd(new Date()), color, created: now, updated: now, order: Math.max(0, ...items.map(x => x.order)) + 1 });
  items.push(r); persist(); return r;
}
export function update(id, patch) {
  const r = items.find(x => x.id === id); if (!r) return;
  Object.assign(r, patch, { updated: Date.now() }); persist(); return r;
}
export function remove(id) { items = items.filter(x => x.id !== id); deleted[id] = Date.now(); persist(); }
export function replaceAll(list) { const now = Date.now(); items = list.map(r => ({ ...norm(r), updated: now })); persist(); }

export const isScheduled = (r, key) => (!r.start || key >= r.start) && (!r.days.length || r.days.includes(parseYmd(key).getDay()));
export const isDone = (r, key) => r.log[key]?.v === 1;
export const scheduledOn = key => all().filter(r => isScheduled(r, key));

export function toggle(id, key) {
  const r = items.find(x => x.id === id); if (!r) return;
  r.log = { ...r.log, [key]: { v: isDone(r, key) ? 0 : 1, t: Date.now() } };
  persist(); return isDone(r, key);
}

// 연속: 오늘(아직 안 했으면 어제)부터 거슬러 올라가며, 해야 하는 날을 빠짐없이 한 횟수
export function streak(r, today = ymd(new Date())) {
  let d = parseYmd(today), n = 0;
  if (isScheduled(r, today) && !isDone(r, today)) d = addDays(d, -1);
  for (let i = 0; i < 3660; i++, d = addDays(d, -1)) {
    const k = ymd(d);
    if (r.start && k < r.start) break;
    if (!isScheduled(r, k)) continue;
    if (!isDone(r, k)) break;
    n++;
  }
  return n;
}

export function stats(r, today = ymd(new Date())) {
  const t = parseYmd(today);
  const monthStart = ymd(new Date(t.getFullYear(), t.getMonth(), 1));
  let planned = 0, done = 0, best = 0, run = 0, total = 0;
  const from = r.start || Object.keys(r.log).sort()[0] || today;
  for (let d = parseYmd(from); ymd(d) <= today; d = addDays(d, 1)) {
    const k = ymd(d);
    if (!isScheduled(r, k)) continue;
    const ok = isDone(r, k);
    if (ok) { total++; run++; best = Math.max(best, run); } else if (k !== today) run = 0;
    if (k >= monthStart) { planned++; if (ok) done++; }
  }
  return { rate: planned ? Math.round((done / planned) * 100) : 0, monthDone: done, monthPlanned: planned, best, total, streak: streak(r, today) };
}

// ---- 동기화용 ----
export const snapshot = () => ({ items, deleted });
const mergeLog = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) if (!out[k] || v.t > out[k].t) out[k] = v;
  return out;
};
export function merge(remote) {
  if (!remote || !Array.isArray(remote.items)) return false;
  const before = JSON.stringify(snapshot());
  const del = { ...deleted };
  for (const [id, ts] of Object.entries(remote.deleted || {})) del[id] = Math.max(del[id] || 0, ts);
  const map = new Map(items.map(r => [r.id, r]));
  for (const rr of remote.items.map(norm)) {
    const l = map.get(rr.id);
    if (!l) { map.set(rr.id, rr); continue; }
    const base = rr.updated > l.updated ? rr : l;
    map.set(rr.id, { ...base, log: mergeLog(l.log, rr.log) });
  }
  const cutoff = Date.now() - 90 * 864e5;
  for (const [id, ts] of Object.entries(del)) if (ts < cutoff) delete del[id];
  items = [...map.values()].filter(r => !(del[r.id] >= r.updated));
  deleted = del;
  const changed = JSON.stringify(snapshot()) !== before;
  if (changed) persist(false);
  return changed;
}
