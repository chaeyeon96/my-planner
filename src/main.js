import './style.css';
import { registerSW } from 'virtual:pwa-register';
import { ymd, hm, parseYmd, addDays, startOfDay, onDay, fmtTime, DOW, G_COLORS, toast, pad, TZ } from './util.js';
import * as store from './store.js';
import { prefs, savePrefs } from './store.js';
import * as local from './local.js';
import * as todo from './todo.js';
import * as g from './google.js';
import { buildRRule, ruleToForm } from './recur.js';

registerSW({ immediate: true });

const $ = id => document.getElementById(id);
const S = {
  cur: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  sel: ymd(new Date()),
  view: 'month',
  events: [],
  cals: [local.LOCAL_CAL],
  editing: null,   // 편집 중인 원래 일정 (새 일정이면 null)
  fromTodo: null,  // '일정으로 만들기'로 연 할 일 id
  todoEditing: null,
};
const hidden = () => new Set(prefs.hidden || []);
const calOf = id => S.cals.find(c => c.id === id) || local.LOCAL_CAL;
const colorOf = ev => (ev.colorId && G_COLORS[ev.colorId]) || calOf(ev.calId).color;
const writableCals = () => S.cals.filter(c => c.local || (['owner', 'writer'].includes(c.accessRole) && !c.holiday));

// ---------- 테마 ----------
const applyTheme = () => {
  if (prefs.theme) document.documentElement.dataset.theme = prefs.theme;
  else delete document.documentElement.dataset.theme;
};
applyTheme();

// ---------- 데이터 ----------
const range = () => {
  if (S.view === 'list') { const s = startOfDay(new Date()); return [s.getTime(), addDays(s, 60).getTime()]; }
  const first = addDays(S.cur, -S.cur.getDay());
  return [first.getTime(), addDays(first, 42).getTime()];
};
const cacheKey = () => (S.view === 'list' ? 'c:list' : `c:${S.cur.getFullYear()}-${pad(S.cur.getMonth() + 1)}`);

let loadSeq = 0;
async function refresh({ network = true } = {}) {
  const seq = ++loadSeq;
  const [from, to] = range();
  const key = cacheKey();
  const hid = hidden();
  const localEvs = hid.has('local') ? [] : local.list(from, to);
  // 1) 캐시 먼저 보여주기
  const cached = (await store.get(key)) || [];
  if (seq !== loadSeq) return;
  S.events = [...localEvs, ...cached.filter(e => !hid.has(e.calId))];
  render();
  // 2) 구글에서 새로 받기
  if (!network || !g.hasToken()) return;
  $('syncBtn').classList.add('spin');
  try {
    const cals = S.cals.filter(c => !c.local && !hid.has(c.id));
    const res = await Promise.allSettled(cals.map(c => g.listEvents(c, from, to)));
    if (seq !== loadSeq) return;
    const fresh = res.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
    if (res.some(r => r.status === 'rejected' && r.reason.message === 'AUTH')) return authLost();
    await store.set(key, fresh);
    S.events = [...localEvs, ...fresh];
    render();
  } catch (e) {
    if (e.message === 'AUTH') authLost(); else toast('구글 일정을 못 불러왔어요: ' + e.message);
  } finally { $('syncBtn').classList.remove('spin'); }
}

async function loadCalendars() {
  const gc = await g.listCalendars();
  S.cals = [local.LOCAL_CAL, ...gc];
  prefs.cals = gc; savePrefs();
}

// ---------- 계정 ----------
function updateAccount() {
  const btn = $('accountBtn'), banner = $('banner');
  const connected = g.hasToken();
  $('syncBtn').hidden = !connected;
  if (connected) { btn.textContent = (prefs.gEmail || 'G')[0].toUpperCase(); btn.className = 'avatar'; btn.title = prefs.gEmail || ''; }
  else { btn.textContent = g.wasConnected() ? '다시 연결' : '구글 연결'; btn.className = 'pill accent'; btn.title = ''; }
  banner.hidden = connected || !g.wasConnected();
  banner.textContent = '구글 캘린더 연결이 만료됐어요. 눌러서 다시 연결하면 최신 일정을 불러와요.';
  $('acctInfo').textContent = connected ? `${prefs.gEmail} 로 연결됨` : g.wasConnected() ? `${prefs.gEmail} (연결 만료)` : '연결 안 됨 — 일정은 이 기기에만 저장돼요.';
  $('loginBtn2').hidden = connected;
  $('logoutBtn').hidden = !g.wasConnected();
}

function authLost() { updateAccount(); toast('구글 연결이 만료됐어요. 다시 연결해 주세요.'); }

async function connect() {
  if (!g.CLIENT_ID) {
    alert('구글 OAuth 클라이언트 ID가 아직 설정되지 않았어요.\nREADME의 "구글 캘린더 연결 준비"를 따라 VITE_GOOGLE_CLIENT_ID 를 넣어주세요.');
    return;
  }
  try {
    await g.signIn(true);
    await loadCalendars();
    updateAccount(); renderSettings();
    await refresh();
    toast('구글 캘린더와 연결됐어요');
  } catch (e) {
    if (e.message !== 'popup_closed') toast('연결하지 못했어요: ' + e.message);
  }
}

// ---------- 그리기 ----------
function render() {
  $('title').textContent = S.view === 'list' ? '다가오는 일정' : `${S.cur.getFullYear()}년 ${S.cur.getMonth() + 1}월`;
  $('monthView').hidden = S.view !== 'month';
  $('listView').hidden = S.view !== 'list';
  document.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.view === S.view));
  $('prevBtn').style.visibility = $('nextBtn').style.visibility = S.view === 'month' ? '' : 'hidden';
  if (S.view === 'month') renderMonth(); else renderList();
  renderDay();
  renderTodos();
}

const sortEv = (a, b) => (b.allDay - a.allDay) || (a.start - b.start) || a.title.localeCompare(b.title);

function renderMonth() {
  const grid = $('grid');
  const first = addDays(S.cur, -S.cur.getDay());
  const today = ymd(new Date());
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 42; i++) {
    const d = addDays(first, i), key = ymd(d);
    const evs = S.events.filter(e => onDay(e, d)).sort(sortEv);
    const cell = document.createElement('button');
    cell.className = 'cell';
    cell.dataset.date = key;
    if (d.getMonth() !== S.cur.getMonth()) cell.classList.add('out');
    if (key === today) cell.classList.add('today');
    if (key === S.sel) cell.classList.add('sel');
    if (d.getDay() === 0 || evs.some(e => e.holiday)) cell.classList.add('sun');
    else if (d.getDay() === 6) cell.classList.add('sat');
    const num = document.createElement('span');
    num.className = 'num'; num.textContent = d.getDate();
    cell.appendChild(num);
    const tds = todo.dueOn(key);
    const max = 3;
    tds.slice(0, max).forEach(t => {
      const chip = document.createElement('span');
      chip.className = 'chip todo' + (t.done ? ' done' : '');
      chip.textContent = t.title;
      cell.appendChild(chip);
    });
    evs.slice(0, Math.max(0, max - tds.length)).forEach(e => {
      const chip = document.createElement('span');
      chip.className = 'chip' + (e.allDay || e.end - e.start >= 864e5 ? ' bar' : '');
      chip.style.setProperty('--c', colorOf(e));
      chip.textContent = e.title;
      cell.appendChild(chip);
    });
    if (evs.length + tds.length > max) {
      const more = document.createElement('span');
      more.className = 'more'; more.textContent = `+${evs.length + tds.length - max}`;
      cell.appendChild(more);
    }
    frag.appendChild(cell);
  }
  grid.replaceChildren(frag);
}

function eventItem(e, showDate = false) {
  const li = document.createElement('li');
  li.className = 'ev' + (e.readOnly ? ' ro' : '');
  li.style.setProperty('--c', colorOf(e));
  const d = new Date(e.start);
  li.innerHTML = `<span class="dot"></span><div class="ev-body"><b></b><small></small></div>`;
  li.querySelector('b').textContent = e.title;
  li.querySelector('small').textContent =
    (showDate ? `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]}) · ` : '') + fmtTime(e) +
    (e.recurringEventId ? ' · 반복' : '') + (e.location ? ` · ${e.location}` : '') + ` · ${calOf(e.calId).summary}`;
  li.onclick = () => openEditor(e);
  return li;
}

function renderDay() {
  const d = parseYmd(S.sel);
  $('dayTitle').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`;
  const evs = S.events.filter(e => onDay(e, d)).sort(sortEv);
  const ul = $('dayEvents');
  const tds = todo.dueOn(S.sel).sort((a, b) => a.done - b.done);
  ul.replaceChildren(...evs.map(e => eventItem(e)), ...tds.map(t => todoItem(t, false)));
  if (!evs.length && !tds.length) ul.innerHTML = '<li class="empty">일정이 없어요</li>';
  $('dayPanel').hidden = S.view === 'list';
}

function renderList() {
  const box = $('listView');
  const today = startOfDay(new Date());
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 60; i++) {
    const d = addDays(today, i);
    const evs = S.events.filter(e => onDay(e, d)).sort(sortEv);
    const tds = todo.dueOn(ymd(d)).filter(t => !t.done);
    if (!evs.length && !tds.length) continue;
    const h = document.createElement('h3');
    h.textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})${i === 0 ? ' · 오늘' : i === 1 ? ' · 내일' : ''}`;
    if (d.getDay() === 0 || evs.some(e => e.holiday)) h.className = 'sun';
    const ul = document.createElement('ul');
    ul.className = 'events';
    evs.forEach(e => ul.appendChild(eventItem(e)));
    tds.forEach(t => ul.appendChild(todoItem(t, false)));
    frag.append(h, ul);
  }
  box.replaceChildren(frag);
  if (!box.children.length) box.innerHTML = '<p class="empty">앞으로 60일 동안 일정이 없어요</p>';
}

// ---------- 할 일 ----------
const dueLabel = due => {
  if (!due) return '';
  const t = ymd(new Date()), tm = ymd(addDays(new Date(), 1)), d = parseYmd(due);
  if (due === t) return '오늘';
  if (due === tm) return '내일';
  return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})`;
};

function todoItem(t, showDue = true) {
  const li = document.createElement('li');
  li.className = 'todo-item' + (t.done ? ' done' : '');
  li.dataset.id = t.id;
  li.draggable = !t.done;
  li.innerHTML = '<input type="checkbox" aria-label="완료"><div class="ev-body"><b></b><small></small></div>';
  const cb = li.querySelector('input');
  cb.checked = t.done;
  cb.onclick = e => e.stopPropagation();
  cb.onchange = () => { todo.update(t.id, { done: cb.checked }); render(); };
  li.querySelector('b').textContent = t.title;
  const late = !t.done && t.due && t.due < ymd(new Date());
  const sub = [showDue ? dueLabel(t.due) : '할 일', (t.memo || '').split('\n')[0]].filter(Boolean).join(' · ');
  const small = li.querySelector('small');
  small.textContent = sub; small.hidden = !sub; small.classList.toggle('late', !!late);
  li.querySelector('.ev-body').onclick = () => openTodo(t);
  li.ondragstart = e => { e.dataTransfer.setData('text/todo', t.id); e.dataTransfer.effectAllowed = 'move'; li.classList.add('dragging'); };
  li.ondragend = () => li.classList.remove('dragging');
  return li;
}

function renderTodos() {
  const all = todo.all(), today = ymd(new Date());
  const open = all.filter(t => !t.done);
  const groups = [
    ['overdue', '기한 지남', open.filter(t => t.due && t.due < today).sort((a, b) => a.due.localeCompare(b.due))],
    ['today', '오늘', open.filter(t => t.due === today)],
    ['later', '예정', open.filter(t => t.due > today).sort((a, b) => a.due.localeCompare(b.due))],
    ['nodate', '날짜 없음', open.filter(t => !t.due)],
  ];
  const box = $('todoList');
  const frag = document.createDocumentFragment();
  for (const [cls, name, list] of groups) {
    if (!list.length) continue;
    const sec = document.createElement('div');
    sec.className = 'todo-group ' + cls;
    const h = document.createElement('h4'); h.textContent = `${name} ${list.length}`;
    const ul = document.createElement('ul'); ul.className = 'events';
    list.forEach(t => ul.appendChild(todoItem(t)));
    sec.append(h, ul); frag.appendChild(sec);
  }
  const done = all.filter(t => t.done).sort((a, b) => b.doneAt - a.doneAt);
  if (done.length) {
    const det = document.createElement('details');
    det.className = 'todo-group';
    det.open = !!prefs.showDone;
    det.ontoggle = () => { prefs.showDone = det.open; savePrefs(); };
    const sm = document.createElement('summary'); sm.textContent = `완료 ${done.length}`;
    const ul = document.createElement('ul'); ul.className = 'events';
    done.slice(0, 50).forEach(t => ul.appendChild(todoItem(t)));
    det.append(sm, ul); frag.appendChild(det);
  }
  box.replaceChildren(frag);
  if (!all.length) box.innerHTML = '<p class="empty">할 일을 적어 보세요</p>';
  $('todoCount').textContent = open.length || '';
}

function openTodo(t) {
  S.todoEditing = t;
  $('tTitle').value = t.title; $('tDone').checked = t.done;
  $('tDue').value = t.due || ''; $('tMemo').value = t.memo || '';
  $('todoDlg').showModal();
}
$('todoEdit').onsubmit = e => {
  e.preventDefault();
  const t = S.todoEditing; if (!t) return;
  todo.update(t.id, { title: $('tTitle').value.trim() || t.title, done: $('tDone').checked, due: $('tDue').value, memo: $('tMemo').value });
  $('todoDlg').close(); render();
};
$('tCancel').onclick = () => $('todoDlg').close();
$('tDel').onclick = () => { todo.remove(S.todoEditing.id); $('todoDlg').close(); render(); toast('삭제했어요'); };
$('tToEvent').onclick = () => {
  const t = S.todoEditing;
  $('todoDlg').close();
  openEditor(null, $('tDue').value || S.sel);
  $('fTitle').value = $('tTitle').value; $('fDesc').value = $('tMemo').value;
  S.fromTodo = t.id;
};
$('todoForm').onsubmit = e => {
  e.preventDefault();
  const v = $('todoInput').value.trim(); if (!v) return;
  todo.add(v); $('todoInput').value = ''; render();
};
$('dayTodoForm').onsubmit = e => {
  e.preventDefault();
  const v = $('dayTodoInput').value.trim(); if (!v) return;
  todo.add(v, S.sel); $('dayTodoInput').value = ''; render();
};

// 할 일을 달력 날짜로 끌어다 놓기
const grid0 = $('grid');
let dropCell = null;
const setDrop = c => { dropCell?.classList.remove('drop'); dropCell = c; c?.classList.add('drop'); };
grid0.addEventListener('dragover', e => {
  if (!e.dataTransfer.types.includes('text/todo')) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  setDrop(e.target.closest('.cell'));
});
grid0.addEventListener('dragleave', e => { if (!grid0.contains(e.relatedTarget)) setDrop(null); });
grid0.addEventListener('drop', e => {
  const id = e.dataTransfer.getData('text/todo'), cell = e.target.closest('.cell');
  setDrop(null);
  if (!id || !cell) return;
  e.preventDefault();
  todo.update(id, { due: cell.dataset.date });
  S.sel = cell.dataset.date; render();
  toast(`${dueLabel(cell.dataset.date)} 할 일로 옮겼어요`);
});

// ---------- 편집기 ----------
const colorBox = $('fColors');
colorBox.innerHTML = `<label><input type="radio" name="color" value="" checked><span class="sw auto" title="캘린더 색"></span></label>` +
  Object.entries(G_COLORS).map(([k, c]) => `<label><input type="radio" name="color" value="${k}"><span class="sw" style="--c:${c}"></span></label>`).join('');

function fillCalSelect(sel) {
  $('fCal').replaceChildren(...writableCals().map(c => {
    const o = document.createElement('option');
    o.value = c.id; o.textContent = c.summary + (c.primary ? ' (기본)' : '');
    return o;
  }));
  $('fCal').value = sel;
}

function syncAllDay() {
  const ad = $('fAllDay').checked;
  $('fStartTime').hidden = $('fEndTime').hidden = ad;
}
$('fAllDay').onchange = syncAllDay;
$('fRepeat').onchange = () => ($('untilWrap').hidden = !$('fRepeat').value);
$('fStartDate').onchange = () => { if ($('fEndDate').value < $('fStartDate').value) $('fEndDate').value = $('fStartDate').value; };
$('fStartTime').onchange = () => {
  const [h, m] = $('fStartTime').value.split(':').map(Number);
  if ($('fEndDate').value === $('fStartDate').value && $('fEndTime').value <= $('fStartTime').value)
    $('fEndTime').value = `${pad(Math.min(h + 1, 23))}:${pad(m)}`;
};
$('fLocation').oninput = updateMaps;
function updateMaps() {
  const q = encodeURIComponent($('fLocation').value.trim());
  $('mapLinks').hidden = !q;
  document.querySelector('[data-map=naver]').href = `https://map.naver.com/p/search/${q}`;
  document.querySelector('[data-map=kakao]').href = `https://map.kakao.com/?q=${q}`;
  document.querySelector('[data-map=google]').href = `https://www.google.com/maps/search/?api=1&query=${q}`;
}

async function openEditor(ev, dateKey) {
  S.editing = ev || null;
  S.fromTodo = null;
  const ro = !!ev?.readOnly;
  const now = new Date();
  let start, end, allDay = false;
  if (ev) { start = new Date(ev.start); end = new Date(ev.end); allDay = ev.allDay; if (allDay) end = addDays(end, -1); }
  else {
    const d = parseYmd(dateKey || S.sel);
    start = new Date(d); start.setHours(now.getHours() + 1, 0, 0, 0);
    end = new Date(start); end.setHours(start.getHours() + 1);
  }
  $('fTitle').value = ev?.title || '';
  $('fAllDay').checked = allDay;
  $('fStartDate').value = ymd(start); $('fStartTime').value = hm(start);
  $('fEndDate').value = ymd(end); $('fEndTime').value = hm(end);
  $('fLocation').value = ev?.location || '';
  $('fDesc').value = ev?.desc || '';
  colorBox.querySelector(`input[value="${ev?.colorId || ''}"]`).checked = true;
  fillCalSelect(ev?.calId || prefs.lastCal || (writableCals().find(c => c.primary) || local.LOCAL_CAL).id);
  if (!writableCals().some(c => c.id === $('fCal').value)) $('fCal').value = 'local';
  $('fRepeat').value = ''; $('fUntil').value = '';
  $('fHint').textContent = ro ? '읽기 전용 캘린더라서 고칠 수 없어요.' : '';
  $('delBtn').hidden = !ev || ro;
  $('saveBtn').hidden = ro;
  $('editForm').querySelectorAll('input,select,textarea').forEach(el => (el.disabled = ro));
  syncAllDay(); updateMaps();
  $('untilWrap').hidden = true;
  $('editor').showModal();
  if (!ev) $('fTitle').focus();

  // 반복 규칙 채우기
  if (ev?.src === 'l' && ev.rrule) setRepeat(ev.rrule);
  if (ev?.src === 'g' && ev.recurringEventId && g.hasToken()) {
    try { const m = await g.getEvent(ev.calId, ev.recurringEventId); if (S.editing === ev) setRepeat((m.recurrence || []).find(r => r.startsWith('RRULE')) || ''); } catch {}
  }
}
function setRepeat(rule) {
  const f = ruleToForm(rule);
  $('fRepeat').value = f.kind; $('fUntil').value = f.until;
  $('untilWrap').hidden = !f.kind;
}

const askScope = title => new Promise(res => {
  const dlg = $('scopeDlg');
  $('scopeTitle').textContent = title;
  dlg.onclose = () => res(dlg.returnValue === 'cancel' || !dlg.returnValue ? null : dlg.returnValue);
  dlg.returnValue = '';
  dlg.showModal();
});

function readForm() {
  const allDay = $('fAllDay').checked;
  let start, end;
  if (allDay) { start = parseYmd($('fStartDate').value); end = addDays(parseYmd($('fEndDate').value), 1); }
  else {
    start = new Date(`${$('fStartDate').value}T${$('fStartTime').value || '09:00'}`);
    end = new Date(`${$('fEndDate').value}T${$('fEndTime').value || '10:00'}`);
    if (end <= start) end = new Date(start.getTime() + 3600e3);
  }
  const colorId = colorBox.querySelector('input:checked')?.value || '';
  const calId = $('fCal').value;
  return {
    title: $('fTitle').value.trim() || '(제목 없음)', allDay, start: start.getTime(), end: end.getTime(),
    location: $('fLocation').value.trim(), desc: $('fDesc').value, colorId, calId,
    rrule: buildRRule($('fRepeat').value, start.getTime(), $('fUntil').value, allDay),
  };
}

const providerOf = calId => (calId === 'local' ? local : g);

async function withGoogle(calIds, fn) {
  if (calIds.some(id => id !== 'local')) {
    try { await g.ensureToken(); updateAccount(); }
    catch { toast('구글 연결이 필요해요'); return false; }
  }
  try { await fn(); return true; }
  catch (e) { if (e.message === 'AUTH') authLost(); else toast('저장하지 못했어요: ' + e.message); return false; }
}

$('editForm').onsubmit = async e => {
  e.preventDefault();
  const ev = readForm(), orig = S.editing;
  let scope = 'all';
  if (orig?.recurringEventId) { scope = await askScope('반복 일정 수정'); if (!scope) return; }
  if (orig && orig.calId !== ev.calId && (orig.calId === 'local' || ev.calId === 'local')) {
    // 이 기기 ↔ 구글 사이 이동: 새로 만들고 원래 것 지움
    const ok = await withGoogle([orig.calId, ev.calId], async () => {
      await providerOf(ev.calId).save(ev, null, 'all');
      await providerOf(orig.calId).remove(orig, scope);
    });
    if (!ok) return;
  } else {
    const ok = await withGoogle([ev.calId], () => providerOf(ev.calId).save(ev, orig, scope));
    if (!ok) return;
  }
  prefs.lastCal = ev.calId; savePrefs();
  if (S.fromTodo) { todo.remove(S.fromTodo); S.fromTodo = null; }
  $('editor').close();
  S.sel = ymd(new Date(ev.start));
  toast('저장했어요');
  refresh();
};

$('delBtn').onclick = async () => {
  const orig = S.editing;
  if (!orig) return;
  let scope = 'all';
  if (orig.recurringEventId) { scope = await askScope('반복 일정 삭제'); if (!scope) return; }
  else if (!confirm(`'${orig.title}' 일정을 삭제할까요?`)) return;
  const ok = await withGoogle([orig.calId], () => providerOf(orig.calId).remove(orig, scope));
  if (!ok) return;
  $('editor').close();
  toast('삭제했어요');
  refresh();
};
$('cancelBtn').onclick = () => $('editor').close();

// ---------- 설정 ----------
function renderSettings() {
  const hid = hidden();
  $('calList').replaceChildren(...S.cals.map(c => {
    const li = document.createElement('li');
    li.innerHTML = `<label><input type="checkbox"><span class="dot" style="--c:${c.color}"></span><span></span></label>`;
    li.querySelector('span:last-child').textContent = c.summary + (c.primary ? ' (기본)' : '') + (c.holiday ? '' : ['owner', 'writer'].includes(c.accessRole) || c.local ? '' : ' · 읽기 전용');
    const cb = li.querySelector('input');
    cb.checked = !hid.has(c.id);
    cb.onchange = () => {
      const h = hidden();
      cb.checked ? h.delete(c.id) : h.add(c.id);
      prefs.hidden = [...h]; savePrefs(); refresh();
    };
    return li;
  }));
  const n = local.all().length;
  $('localInfo').textContent = n ? `${n}개 (반복 일정은 1개로 셈)` : '없음';
  $('uploadBtn').hidden = !n || !g.wasConnected();
  $('themeSel').value = prefs.theme || '';
}

$('settingsBtn').onclick = () => { renderSettings(); updateAccount(); $('settings').showModal(); };
$('themeSel').onchange = () => { prefs.theme = $('themeSel').value; savePrefs(); applyTheme(); };
$('loginBtn2').onclick = connect;
$('logoutBtn').onclick = async () => {
  if (!confirm('구글 캘린더 연결을 끊을까요? (구글에 있는 일정은 그대로 남아요)')) return;
  g.signOut();
  S.cals = [local.LOCAL_CAL]; delete prefs.cals; savePrefs();
  const keys = ['c:list'];
  for (let i = -24; i <= 24; i++) { const d = new Date(S.cur.getFullYear(), S.cur.getMonth() + i, 1); keys.push(`c:${d.getFullYear()}-${pad(d.getMonth() + 1)}`); }
  await Promise.all(keys.map(store.del));
  updateAccount(); renderSettings(); refresh();
};

$('uploadBtn').onclick = async () => {
  const items = local.all();
  const target = S.cals.find(c => c.primary);
  if (!target && !g.hasToken()) { toast('먼저 구글에 연결해 주세요'); return; }
  if (!confirm(`이 기기 일정 ${items.length}개를 구글 기본 캘린더로 옮길까요?`)) return;
  const ok = await withGoogle(['g'], async () => {
    const primary = S.cals.find(c => c.primary)?.id || 'primary';
    const left = [];
    for (const m of items) {
      try {
        const ex = (m.exdates || []).map(t => (m.allDay ? `EXDATE;VALUE=DATE:${ymd(new Date(t)).replaceAll('-', '')}` : `EXDATE;TZID=${TZ}:${ymd(new Date(t)).replaceAll('-', '')}T${hm(new Date(t)).replace(':', '')}00`));
        await g.save({ ...m, calId: primary, rrule: m.rrule || '', exLines: ex }, null, 'all');
      } catch { left.push(m); }
    }
    await local.replaceAll(left);
    toast(left.length ? `${items.length - left.length}개 옮김, ${left.length}개 실패` : '모두 옮겼어요');
  });
  if (ok) { renderSettings(); refresh(); }
};

$('exportBtn').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'my-planner', v: 1, local: local.all(), todos: todo.all() }, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `planner-backup-${ymd(new Date())}.json` });
  a.click(); URL.revokeObjectURL(a.href);
};
$('importFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!Array.isArray(j.local)) throw new Error('형식이 달라요');
    const have = new Set(local.all().map(m => m.id));
    await local.replaceAll([...local.all(), ...j.local.filter(m => !have.has(m.id))]);
    if (Array.isArray(j.todos)) { const ht = new Set(todo.all().map(t => t.id)); todo.replaceAll([...todo.all(), ...j.todos.filter(t => !ht.has(t.id))]); }
    toast('불러왔어요'); renderSettings(); refresh();
  } catch (err) { toast('불러오지 못했어요: ' + err.message); }
  e.target.value = '';
};

// ---------- 이동·입력 ----------
const go = n => { S.cur = new Date(S.cur.getFullYear(), S.cur.getMonth() + n, 1); refresh(); };
$('prevBtn').onclick = () => go(-1);
$('nextBtn').onclick = () => go(1);
$('todayBtn').onclick = () => { const t = new Date(); S.cur = new Date(t.getFullYear(), t.getMonth(), 1); S.sel = ymd(t); if (S.view !== 'month') S.view = 'month'; refresh(); };
$('syncBtn').onclick = () => refresh();
$('accountBtn').onclick = () => (g.hasToken() ? $('settingsBtn').click() : connect());
$('banner').onclick = connect;
$('addBtn').onclick = $('fab').onclick = () => openEditor(null, S.sel);
document.querySelectorAll('.seg button').forEach(b => (b.onclick = () => { S.view = b.dataset.view; refresh(); }));

let lastTap = { key: '', t: 0 };
$('grid').onclick = e => {
  const cell = e.target.closest('.cell'); if (!cell) return;
  const key = cell.dataset.date, now = Date.now();
  const dbl = lastTap.key === key && now - lastTap.t < 350;
  lastTap = { key, t: now };
  S.sel = key;
  const d = parseYmd(key);
  if (d.getMonth() !== S.cur.getMonth()) { S.cur = new Date(d.getFullYear(), d.getMonth(), 1); refresh({ network: true }); }
  else render();
  if (dbl) openEditor(null, key);
  if (matchMedia('(max-width: 860px)').matches) $('dayPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

// 폰: 좌우로 밀어서 달 넘기기
let tx0 = null, ty0 = null;
$('monthView').addEventListener('touchstart', e => { tx0 = e.touches[0].clientX; ty0 = e.touches[0].clientY; }, { passive: true });
$('monthView').addEventListener('touchend', e => {
  if (tx0 == null) return;
  const dx = e.changedTouches[0].clientX - tx0, dy = e.changedTouches[0].clientY - ty0;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  tx0 = null;
});

document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key === 'ArrowLeft') go(-1);
  else if (e.key === 'ArrowRight') go(1);
  else if (e.key === 'n') openEditor(null, S.sel);
  else if (e.key === 't') $('todayBtn').click();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && g.hasToken()) refresh(); });

// ---------- 시작 ----------
(async () => {
  await Promise.all([local.load(), todo.load()]);
  if (prefs.cals && g.wasConnected()) S.cals = [local.LOCAL_CAL, ...prefs.cals];
  updateAccount();
  await refresh({ network: false });
  if (g.hasToken()) {
    try { await loadCalendars(); } catch (e) { if (e.message === 'AUTH') authLost(); }
    refresh();
  }
})();
