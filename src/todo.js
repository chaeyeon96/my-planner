// 할 일. 이 기기(IndexedDB)에 저장하고, 구글에 연결되면 드라이브 숨김 공간과 동기화(sync.js).
// status: 'todo' | 'doing' | 'done'  (done 과 항상 같이 맞춤)
// updated: 마지막으로 고친 시각 — 기기 사이에서 더 나중에 고친 쪽이 이김
// deleted: { id: 지운 시각 } — 지운 것도 다른 기기에 전하려고 기억
import * as store from './store.js';
import { uid } from './util.js';

export const STATUSES = [
  { id: 'todo', name: '할 일' },
  { id: 'doing', name: '진행 중' },
  { id: 'done', name: '완료' },
];

let items = [], deleted = {};
const listeners = new Set();
export const onChange = fn => listeners.add(fn);

const norm = t => ({
  memo: '', start: '', due: '', checklist: [], doneAt: 0, ...t,
  status: t.status || (t.done ? 'done' : 'todo'),
  order: t.order ?? -(t.created || 0),
  updated: t.updated || t.created || 0,
});
export async function load() {
  items = ((await store.get('todos')) || []).map(norm);
  deleted = (await store.get('todoDeleted')) || {};
}
export const all = () => items;
const persist = (notify = true) => {
  store.set('todos', items); store.set('todoDeleted', deleted);
  if (notify) listeners.forEach(fn => fn());
};
const minOrder = () => Math.min(0, ...items.map(t => t.order)) - 1;

export function add(title, due = '', status = 'todo') {
  const now = Date.now();
  const t = norm({ id: 't' + uid(), title, done: status === 'done', status, due, created: now, updated: now, order: minOrder(), doneAt: status === 'done' ? now : 0 });
  items.unshift(t); persist(); return t;
}
export function update(id, patch) {
  const t = items.find(x => x.id === id);
  if (!t) return;
  patch = { ...patch };
  if ('status' in patch && !('done' in patch)) patch.done = patch.status === 'done';
  if ('done' in patch && !('status' in patch)) patch.status = patch.done ? 'done' : t.status === 'done' ? 'todo' : t.status;
  if (patch.done !== undefined && patch.done !== t.done) patch.doneAt = patch.done ? Date.now() : 0;
  Object.assign(t, patch, { updated: Date.now() }); persist(); return t;
}
export function remove(id) { items = items.filter(x => x.id !== id); deleted[id] = Date.now(); persist(); }
export function replaceAll(list) { const now = Date.now(); items = list.map(t => ({ ...norm(t), updated: now })); persist(); }
// 그 날짜에 걸치는 할 일 (start ~ due 기간, start가 없으면 due 하루)
export const dueOn = key => items.filter(t => t.due && (t.start || t.due) <= key && key <= t.due);
export const byStatus = s => items.filter(t => t.status === s).sort((a, b) => a.order - b.order);

// 보드에서 카드를 status 칸의 index 위치로 옮김
export function moveTo(id, status, index) {
  const col = byStatus(status).filter(t => t.id !== id);
  index = Math.max(0, Math.min(index, col.length));
  const before = col[index - 1], after = col[index];
  let order;
  if (!before && !after) order = 0;
  else if (!before) order = after.order - 1;
  else if (!after) order = before.order + 1;
  else order = (before.order + after.order) / 2;
  return update(id, { status, order });
}

// ---- 동기화용 ----
export const snapshot = () => ({ v: 1, items, deleted });

// 다른 기기의 내용과 합침. 바뀐 게 있으면 true
export function merge(remote) {
  if (!remote || !Array.isArray(remote.items)) return false;
  const before = JSON.stringify(snapshot());
  const del = { ...deleted };
  for (const [id, ts] of Object.entries(remote.deleted || {})) del[id] = Math.max(del[id] || 0, ts);
  const map = new Map(items.map(t => [t.id, t]));
  for (const r of remote.items.map(norm)) {
    const l = map.get(r.id);
    if (!l || r.updated > l.updated) map.set(r.id, r);
  }
  const cutoff = Date.now() - 90 * 864e5; // 90일 지난 삭제 기록은 정리
  for (const [id, ts] of Object.entries(del)) if (ts < cutoff) delete del[id];
  items = [...map.values()].filter(t => !(del[t.id] >= t.updated));
  deleted = del;
  const changed = JSON.stringify(snapshot()) !== before;
  if (changed) persist(false);
  return changed;
}
