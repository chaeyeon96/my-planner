// '이 기기' 캘린더: 로그인 없이 브라우저(IndexedDB)에만 저장
import * as store from './store.js';
import { expand } from './recur.js';
import { uid } from './util.js';

export const LOCAL_CAL = { id: 'local', summary: '이 기기', color: '#8A94A6', accessRole: 'owner', local: true };
let masters = null;

export async function load() { masters = (await store.get('local')) || []; return masters; }
const persist = () => store.set('local', masters);
export const all = () => masters || [];

export function list(from, to) {
  return all().flatMap(m => expand(m, from, to)).map(e => ({ ...e, calId: 'local', src: 'l' }));
}

const strip = ev => ({
  id: ev.id, title: ev.title, allDay: ev.allDay, start: ev.start, end: ev.end,
  location: ev.location, desc: ev.desc, colorId: ev.colorId, rrule: ev.rrule || '', exdates: ev.exdates || [],
});

// ev: 폼에서 만든 값, orig: 원래 일정(펼친 것), scope: 'one' | 'all'
export async function save(ev, orig, scope) {
  if (!orig) { masters.push(strip({ ...ev, id: 'l' + uid() })); return persist(); }
  const mid = orig.recurringEventId || orig.id;
  const i = masters.findIndex(m => m.id === mid);
  if (i < 0) return;
  const m = masters[i];
  if (orig.recurringEventId && scope === 'one') {
    m.exdates = [...(m.exdates || []), orig.originalStart];
    masters.push(strip({ ...ev, id: 'l' + uid(), rrule: '' }));
  } else if (orig.recurringEventId) {
    const delta = ev.start - orig.start;
    masters[i] = strip({ ...ev, id: m.id, start: m.start + delta, end: m.start + delta + (ev.end - ev.start), exdates: m.exdates });
  } else masters[i] = strip({ ...ev, id: m.id });
  return persist();
}

export async function remove(orig, scope) {
  const mid = orig.recurringEventId || orig.id;
  const m = masters.find(x => x.id === mid);
  if (orig.recurringEventId && scope === 'one' && m) m.exdates = [...(m.exdates || []), orig.originalStart];
  else masters = masters.filter(x => x.id !== mid);
  return persist();
}

export async function replaceAll(list) { masters = list; return persist(); }
