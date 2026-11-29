// 할 일 (지금은 이 기기에만 저장. 나중에 Google Tasks 동기화 예정)
import * as store from './store.js';
import { uid } from './util.js';

let items = [];
export async function load() { items = (await store.get('todos')) || []; }
export const all = () => items;
const persist = () => store.set('todos', items);

export function add(title, due = '') {
  const t = { id: 't' + uid(), title, done: false, due, memo: '', created: Date.now(), doneAt: 0 };
  items.unshift(t); persist(); return t;
}
export function update(id, patch) {
  const t = items.find(x => x.id === id);
  if (!t) return;
  if ('done' in patch && patch.done !== t.done) t.doneAt = patch.done ? Date.now() : 0;
  Object.assign(t, patch); persist(); return t;
}
export function remove(id) { items = items.filter(x => x.id !== id); persist(); }
export function replaceAll(list) { items = list; persist(); }
export const dueOn = key => items.filter(t => t.due === key);
