// 할 일 (지금은 이 기기에만 저장. 나중에 Google Tasks 동기화 예정)
// status: 'todo' | 'doing' | 'done'  (done 과 항상 같이 맞춤)
import * as store from './store.js';
import { uid } from './util.js';

export const STATUSES = [
  { id: 'todo', name: '할 일' },
  { id: 'doing', name: '진행 중' },
  { id: 'done', name: '완료' },
];

let items = [];
const norm = t => ({
  memo: '', start: '', due: '', checklist: [], doneAt: 0, ...t,
  status: t.status || (t.done ? 'done' : 'todo'),
  order: t.order ?? -(t.created || 0),
});
export async function load() { items = ((await store.get('todos')) || []).map(norm); }
export const all = () => items;
const persist = () => store.set('todos', items);
const minOrder = () => Math.min(0, ...items.map(t => t.order)) - 1;

export function add(title, due = '', status = 'todo') {
  const t = norm({ id: 't' + uid(), title, done: status === 'done', status, due, created: Date.now(), order: minOrder(), doneAt: status === 'done' ? Date.now() : 0 });
  items.unshift(t); persist(); return t;
}
export function update(id, patch) {
  const t = items.find(x => x.id === id);
  if (!t) return;
  patch = { ...patch };
  if ('status' in patch && !('done' in patch)) patch.done = patch.status === 'done';
  if ('done' in patch && !('status' in patch)) patch.status = patch.done ? 'done' : t.status === 'done' ? 'todo' : t.status;
  if (patch.done !== undefined && patch.done !== t.done) patch.doneAt = patch.done ? Date.now() : 0;
  Object.assign(t, patch); persist(); return t;
}
export function remove(id) { items = items.filter(x => x.id !== id); persist(); }
export function replaceAll(list) { items = list.map(norm); persist(); }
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
