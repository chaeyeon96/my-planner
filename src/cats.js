// 카테고리: 구글 캘린더 일정 색(colorId 1~11)에 이름을 붙인 것.
// 일정은 colorId로 구글에 그대로 저장되고, 할 일도 같은 colorId를 씀. 드라이브로 동기화(sync.js).
import * as store from './store.js';
import { G_COLORS } from './util.js';

export const COLOR_NAMES = { 1: '라벤더', 2: '세이지', 3: '포도', 4: '플라밍고', 5: '바나나', 6: '귤', 7: '공작', 8: '흑연', 9: '블루베리', 10: '바질', 11: '토마토' };
const DEFAULT = { 9: '업무', 2: '개인', 5: '약속', 11: '중요' };

let data = { map: { ...DEFAULT }, updated: 0 };
const listeners = new Set();
export const onChange = fn => listeners.add(fn);

export async function load() { data = (await store.get('cats')) || data; }
const persist = (notify = true) => { store.set('cats', data); if (notify) listeners.forEach(fn => fn()); };

// 이름 붙은 카테고리 [{ id, name, color }]
export const list = () => Object.keys(G_COLORS).filter(id => data.map[id]).map(id => ({ id, name: data.map[id], color: G_COLORS[id] }));
export const name = id => (id && data.map[id]) || '';
export const color = id => (id && G_COLORS[id]) || '';
export const map = () => ({ ...data.map });
export function setName(id, v) {
  const m = { ...data.map };
  v = v.trim(); if (v) m[id] = v; else delete m[id];
  data = { map: m, updated: Date.now() }; persist();
}

// ---- 동기화용 ----
export const snapshot = () => data;
export function merge(remote) {
  if (!remote || !remote.map || !(remote.updated > data.updated)) return false;
  data = { map: { ...remote.map }, updated: remote.updated }; persist(false); return true;
}
