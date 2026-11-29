import './style.css';
import { registerSW } from 'virtual:pwa-register';
import { ymd, hm, parseYmd, addDays, startOfDay, onDay, fmtTime, DOW, G_COLORS, toast, pad, TZ } from './util.js';
import * as store from './store.js';
import { prefs, savePrefs } from './store.js';
import * as local from './local.js';
import * as todo from './todo.js';
import * as sync from './sync.js';
import * as routine from './routine.js';
import * as cats from './cats.js';
import * as g from './google.js';
import { buildRRule, ruleToForm } from './recur.js';

registerSW({ immediate: true });

const backupData = () => ({ app: 'my-planner', v: 1, savedAt: new Date().toISOString(), local: local.all(), todos: todo.all(), routines: routine.all(), cats: cats.map() });

const $ = id => document.getElementById(id);
const S = {
  cur: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  week: null,      // 루틴 보기에서 보는 주의 첫날(일요일)
  sel: ymd(new Date()),
  view: 'month',
  events: [],
  cals: [local.LOCAL_CAL],
  boardCat: '',    // 보드 카테고리 필터
  editing: null,   // 편집 중인 원래 일정 (새 일정이면 null)
  fromTodo: null,  // '일정으로 만들기'로 연 할 일 id
  todoEditing: null,
};
const hidden = () => new Set(prefs.hidden || []);
const calOf = id => S.cals.find(c => c.id === id) || local.LOCAL_CAL;
const colorOf = ev => (ev.colorId && G_COLORS[ev.colorId]) || calOf(ev.calId).color;
const writableCals = () => S.cals.filter(c => c.local || (['owner', 'writer'].includes(c.accessRole) && !c.holiday));

// ---------- 테마 ----------
// 폰 맨 위 상태 표시줄 색을 지금 테마의 헤더 색과 맞춤
const syncThemeColor = () => {
  const c = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim() || '#FFFFFF';
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => { m.setAttribute('content', c); m.removeAttribute('media'); });
};
const applyTheme = () => {
  if (prefs.theme) document.documentElement.dataset.theme = prefs.theme;
  else delete document.documentElement.dataset.theme;
  syncThemeColor();
};
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeColor);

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
    sync.syncTodos().then(renderSyncInfo);
    await refresh();
    toast('구글 캘린더와 연결됐어요');
  } catch (e) {
    if (e.message !== 'popup_closed') toast('연결하지 못했어요: ' + e.message);
  }
}

// ---------- 그리기 ----------
function render() {
  S.week ||= weekStart(new Date());
  const wide = S.view === 'board' || S.view === 'routine';
  $('title').textContent = S.view === 'list' ? '다가오는 일정' : S.view === 'board' ? '보드'
    : S.view === 'routine' ? weekTitle(S.week) : `${S.cur.getFullYear()}년 ${S.cur.getMonth() + 1}월`;
  $('routineView').hidden = S.view !== 'routine';
  $('monthView').hidden = S.view !== 'month';
  $('listView').hidden = S.view !== 'list';
  $('boardView').hidden = S.view !== 'board';
  document.querySelector('.side').hidden = wide;
  document.querySelector('.layout').classList.toggle('wide', wide);
  $('fab').hidden = wide;
  document.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.view === S.view));
  document.querySelector('.navbtns').hidden = !(S.view === 'month' || S.view === 'routine');
  if (S.view === 'month') renderMonth(); else if (S.view === 'list') renderList(); else if (S.view === 'board') renderBoard(); else renderRoutines();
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
      chip.className = 'chip todo' + (t.done ? ' done' : '') + (t.start && t.start !== t.due ? ' multi' : '') + (t.cat ? ' has-cat' : '');
      if (t.cat) chip.style.setProperty('--c', cats.color(t.cat));
      chip.textContent = t.title;
      cell.appendChild(chip);
    });
    evs.slice(0, Math.max(0, max - tds.length)).forEach(e => {
      const chip = document.createElement('span');
      chip.className = 'chip' + (e.allDay || e.end - e.start >= 864e5 ? ' bar' : '');
      chip.style.setProperty('--c', colorOf(e));
      if (chip.classList.contains('bar')) chip.textContent = e.title;
      else { const tm = document.createElement('span'); tm.className = 't'; tm.textContent = hm(new Date(e.start)); chip.append(tm, e.title); }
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
    (e.recurringEventId ? ' · 반복' : '') + (e.location ? ` · ${e.location}` : '') + (cats.name(e.colorId) ? ` · ${cats.name(e.colorId)}` : '') + ` · ${calOf(e.calId).summary}`;
  li.onclick = () => openEditor(e);
  return li;
}

function renderDay() {
  const d = parseYmd(S.sel);
  const isToday = S.sel === ymd(new Date());
  $('dayTitle').innerHTML = `<span class="big${d.getDay() === 0 ? ' sun' : d.getDay() === 6 ? ' sat' : ''}">${d.getDate()}</span><span class="sub"><b>${DOW[d.getDay()]}요일${isToday ? ' · 오늘' : ''}</b><small>${d.getFullYear()}년 ${d.getMonth() + 1}월</small></span>`;
  const evs = S.events.filter(e => onDay(e, d)).sort(sortEv);
  const ul = $('dayEvents');
  const tds = todo.dueOn(S.sel).sort((a, b) => a.done - b.done);
  const rts = routine.scheduledOn(S.sel);
  ul.replaceChildren(...evs.map(e => eventItem(e)), ...tds.map(t => todoItem(t, false)), ...rts.map(r => routineItem(r, S.sel)));
  if (!evs.length && !tds.length && !rts.length) ul.innerHTML = '<li class="empty">일정이 없어요</li>';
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
const weekStart = d => addDays(startOfDay(d), -d.getDay()); // 달력과 같은 일~토 주
const md = key => { const d = parseYmd(key); return `${d.getMonth() + 1}/${d.getDate()}`; };
// 할 일 기간 표시: '오늘', '이번 주', '11/30~12/5' ...
const rangeLabel = t => {
  if (!t.due) return '';
  if (!t.start || t.start === t.due) return dueLabel(t.due);
  const ws = weekStart(new Date());
  if (t.start === ymd(ws) && t.due === ymd(addDays(ws, 6))) return '이번 주';
  if (t.start === ymd(addDays(ws, 7)) && t.due === ymd(addDays(ws, 13))) return '다음 주';
  return `${md(t.start)}~${md(t.due)}`;
};
const dueLabel = due => {
  if (!due) return '';
  const t = ymd(new Date()), tm = ymd(addDays(new Date(), 1)), d = parseYmd(due);
  if (due === t) return '오늘';
  if (due === tm) return '내일';
  return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})`;
};

function todoItem(t, showDue = true) {
  const li = document.createElement('li');
  li.className = 'todo-item' + (t.done ? ' done' : '') + (t.cat ? ' has-cat' : '');
  if (t.cat) li.style.setProperty('--c', cats.color(t.cat));
  li.dataset.id = t.id;
  li.draggable = !t.done;
  li.innerHTML = '<input type="checkbox" aria-label="완료"><div class="ev-body"><b></b><small></small></div>';
  const cb = li.querySelector('input');
  cb.checked = t.done;
  cb.onclick = e => e.stopPropagation();
  cb.onchange = () => { todo.update(t.id, { done: cb.checked }); render(); };
  li.querySelector('b').textContent = t.title;
  const late = !t.done && t.due && t.due < ymd(new Date());
  const ck = t.checklist?.length ? `☑ ${t.checklist.filter(c => c.done).length}/${t.checklist.length}` : '';
  const sub = [cats.name(t.cat), t.status === 'doing' ? '진행 중' : '', showDue ? rangeLabel(t) : (t.start && t.start !== t.due ? `할 일 · ${rangeLabel(t)}` : '할 일'), ck, (t.memo || '').split('\n')[0]].filter(Boolean).join(' · ');
  const small = li.querySelector('small');
  small.textContent = sub; small.hidden = !sub; small.classList.toggle('late', !!late);
  li.querySelector('.ev-body').onclick = () => openTodo(t);
  li.ondragstart = e => { e.dataTransfer.setData('text/todo', t.id); e.dataTransfer.effectAllowed = 'move'; li.classList.add('dragging'); };
  li.ondragend = () => li.classList.remove('dragging');
  return li;
}

function renderTodos() {
  const all = todo.all(), today = ymd(new Date()), weekEnd = ymd(addDays(weekStart(new Date()), 6));
  const open = all.filter(t => !t.done);
  const groups = [
    ['overdue', '기한 지남', open.filter(t => t.due && t.due < today).sort((a, b) => a.due.localeCompare(b.due))],
    ['today', '오늘', open.filter(t => t.due && (t.start || t.due) <= today && today <= t.due).sort((a, b) => a.due.localeCompare(b.due))],
    ['week', '이번 주', open.filter(t => t.due && (t.start || t.due) > today && (t.start || t.due) <= weekEnd).sort((a, b) => (a.start || a.due).localeCompare(b.start || b.due))],
    ['later', '예정', open.filter(t => t.due && (t.start || t.due) > weekEnd).sort((a, b) => (a.start || a.due).localeCompare(b.start || b.due))],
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

let checkDraft = [];
function renderChecklist() {
  const ul = $('tChecklist');
  ul.replaceChildren(...checkDraft.map((c, i) => {
    const li = document.createElement('li');
    li.innerHTML = '<input type="checkbox"><input class="ck-text"><button type="button" class="x" aria-label="항목 삭제">✕</button>';
    const [cb, tx] = li.querySelectorAll('input');
    cb.checked = c.done; tx.value = c.text;
    cb.onchange = () => { c.done = cb.checked; renderChecklist(); };
    tx.oninput = () => { c.text = tx.value; };
    li.querySelector('.x').onclick = () => { checkDraft.splice(i, 1); renderChecklist(); };
    return li;
  }));
  $('tCheckCount').textContent = checkDraft.length ? `${checkDraft.filter(c => c.done).length}/${checkDraft.length}` : '';
}
$('tCheckInput').onkeydown = e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  const v = $('tCheckInput').value.trim(); if (!v) return;
  checkDraft.push({ text: v, done: false }); $('tCheckInput').value = ''; renderChecklist();
};

function openTodo(t) {
  S.todoEditing = t;
  $('tTitle').value = t.title; $('tStatus').value = t.status;
  catPicker($('tCats'), 'tcat', t.cat || '', false);
  checkDraft = (t.checklist || []).map(c => ({ ...c })); renderChecklist(); $('tCheckInput').value = '';
  $('tStart').value = t.start || ''; $('tDue').value = t.due || ''; $('tMemo').value = t.memo || '';
  markQuick();
  $('todoDlg').showModal();
}
$('todoEdit').onsubmit = e => {
  e.preventDefault();
  const t = S.todoEditing; if (!t) return;
  const pending = $('tCheckInput').value.trim();
  if (pending) checkDraft.push({ text: pending, done: false });
  let start = $('tStart').value, due = $('tDue').value;
  if (start && !due) due = start;
  if (start && due && start > due) [start, due] = [due, start];
  if (start === due) start = '';
  todo.update(t.id, { title: $('tTitle').value.trim() || t.title, status: $('tStatus').value, cat: $('tCats').querySelector('input:checked')?.value || '', start, due, memo: $('tMemo').value, checklist: checkDraft.filter(c => c.text.trim()) });
  $('todoDlg').close(); render();
};
$('tCancel').onclick = () => $('todoDlg').close();
$('tDel').onclick = () => { todo.remove(S.todoEditing.id); $('todoDlg').close(); render(); toast('삭제했어요'); };
$('tToEvent').onclick = () => {
  const t = S.todoEditing;
  $('todoDlg').close();
  openEditor(null, $('tStart').value || $('tDue').value || S.sel);
  if ($('tStart').value && $('tDue').value && $('tStart').value !== $('tDue').value) {
    $('fAllDay').checked = true; $('fStartDate').value = $('tStart').value; $('fEndDate').value = $('tDue').value; syncAllDay();
  }
  $('fTitle').value = $('tTitle').value; $('fDesc').value = $('tMemo').value;
  S.fromTodo = t.id;
};
function quickRange(q) {
  const now = new Date(), ws = weekStart(now);
  switch (q) {
    case 'today': return ['', ymd(now)];
    case 'tomorrow': return ['', ymd(addDays(now, 1))];
    case 'week': return [ymd(ws), ymd(addDays(ws, 6))];
    case 'nextweek': return [ymd(addDays(ws, 7)), ymd(addDays(ws, 13))];
    case 'month': return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    default: return ['', ''];
  }
}
function markQuick() {
  const s0 = $('tStart').value, d0 = $('tDue').value;
  document.querySelectorAll('#tQuick button').forEach(b => {
    const [s, d] = quickRange(b.dataset.q);
    b.classList.toggle('on', b.dataset.q !== 'clear' && d === d0 && (s || '') === (s0 === d0 ? '' : s0));
  });
}
$('tQuick').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const [s, d] = quickRange(b.dataset.q);
  $('tStart').value = s; $('tDue').value = d; markQuick();
};
$('tStart').onchange = () => { if ($('tStart').value && (!$('tDue').value || $('tDue').value < $('tStart').value)) $('tDue').value = $('tStart').value; markQuick(); };
$('tDue').onchange = markQuick;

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

// ---------- 루틴 ----------
const DAYS_KO = DOW;
const weekTitle = ws => {
  const we = addDays(ws, 6), cur = ymd(weekStart(new Date()));
  const tag = ymd(ws) === cur ? '이번 주' : ymd(ws) === ymd(addDays(weekStart(new Date()), -7)) ? '지난주' : '';
  const narrow = matchMedia('(max-width: 860px)').matches;
  return `${ws.getMonth() + 1}/${ws.getDate()} ~ ${we.getMonth() + 1}/${we.getDate()}${tag && !narrow ? ' · ' + tag : ''}`;
};
const daysLabel = r => {
  const d = [...r.days].sort();
  if (!d.length || d.length === 7) return '매일';
  if (d.join() === '1,2,3,4,5') return '평일';
  if (d.join() === '0,6') return '주말';
  return d.map(i => DAYS_KO[i]).join('·');
};
const ROUTINE_COLORS = ['#3B6EF5', '#2EAD5B', '#F4511E', '#F6BF26', '#8E24AA', '#E67C73', '#039BE5', '#616161'];

function toggleRoutine(r, key) {
  if (key > ymd(new Date())) { toast('아직 오지 않은 날이에요'); return; }
  const on = routine.toggle(r.id, key);
  if (on && key === ymd(new Date())) {
    const st = routine.streak(r);
    if (st >= 3) toast(`🔥 ${st}일 연속!`);
  }
  render();
}

function routineItem(r, key) {
  const li = document.createElement('li');
  li.className = 'todo-item routine' + (routine.isDone(r, key) ? ' done' : '');
  li.style.setProperty('--c', r.color);
  li.innerHTML = '<input type="checkbox" aria-label="했어요"><div class="ev-body"><b></b><small></small></div>';
  const cb = li.querySelector('input');
  cb.checked = routine.isDone(r, key); cb.style.accentColor = r.color;
  cb.disabled = key > ymd(new Date());
  cb.onclick = e => e.stopPropagation();
  cb.onchange = () => toggleRoutine(r, key);
  li.querySelector('b').textContent = r.name;
  const st = routine.streak(r);
  li.querySelector('small').textContent = `루틴 · ${daysLabel(r)}${st ? ` · 🔥 ${st}` : ''}`;
  li.querySelector('.ev-body').onclick = () => openRoutine(r);
  return li;
}

function renderRoutines() {
  const box = $('routineView');
  const ws = S.week, today = ymd(new Date());
  const list = routine.all();
  const todays = routine.scheduledOn(today), doneToday = todays.filter(r => routine.isDone(r, today)).length;
  const sum = document.createElement('div');
  sum.className = 'rt-card rt-summary';
  sum.innerHTML = `<div><b></b><div class="muted small"></div></div><div class="bar"><i></i></div>`;
  sum.querySelector('b').textContent = todays.length ? `오늘 ${doneToday} / ${todays.length}` : '오늘 할 루틴이 없어요';
  sum.querySelector('.small').textContent = todays.length && doneToday === todays.length ? '오늘 루틴 모두 끝! 👏' : '동그라미를 눌러 체크하세요';
  sum.querySelector('.bar i').style.width = todays.length ? `${(doneToday / todays.length) * 100}%` : '0';

  const card = document.createElement('div');
  card.className = 'rt-card';
  if (!list.length) {
    card.innerHTML = '<p class="rt-empty">매일 또는 정한 요일마다 하는 습관을 루틴으로 만들어 보세요.<br>예) 물 2L 마시기, 운동 30분, 영어 단어 20개</p>';
  } else {
    const grid = document.createElement('div');
    grid.className = 'rt-grid';
    const hd = (txt, cls) => { const d = document.createElement('div'); d.className = 'hd ' + (cls || ''); d.innerHTML = txt; return d; };
    grid.appendChild(hd('', 'blank'));
    for (let i = 0; i < 7; i++) {
      const d = addDays(ws, i), k = ymd(d);
      grid.appendChild(hd(`${DAYS_KO[i]}<br>${d.getDate()}`, (k === today ? 'today ' : '') + (i === 0 ? 'sun' : i === 6 ? 'sat' : '')));
    }
    grid.appendChild(hd('연속', 'blank2'));
    for (const r of list) {
      const name = document.createElement('button');
      name.className = 'rt-name'; name.style.setProperty('--c', r.color);
      name.innerHTML = '<i class="dot"></i><span><b></b><small></small></span>';
      name.querySelector('b').textContent = r.name;
      name.querySelector('small').textContent = daysLabel(r);
      name.onclick = () => openRoutine(r);
      const st = routine.streak(r);
      const streakEl = document.createElement('div');
      streakEl.className = 'streak' + (st >= 3 ? ' hot' : '');
      streakEl.textContent = st ? `🔥 ${st}` : '-';
      grid.append(name);
      if (matchMedia('(max-width: 860px)').matches) grid.append(streakEl);
      for (let i = 0; i < 7; i++) {
        const k = ymd(addDays(ws, i));
        const b = document.createElement('button');
        b.style.setProperty('--c', r.color);
        const sch = routine.isScheduled(r, k), on = routine.isDone(r, k);
        b.className = 'rck' + (on ? ' on' : '') + (!sch && !on ? ' off' : '') + (k === today ? ' today' : '') + (sch && !on && k < today ? ' miss' : '');
        b.disabled = (!sch && !on) || k > today;
        b.title = `${r.name} · ${k}`;
        b.setAttribute('aria-label', `${r.name} ${k} ${on ? '완료' : '안 함'}`);
        b.onclick = () => toggleRoutine(r, k);
        grid.append(b);
      }
      if (!matchMedia('(max-width: 860px)').matches) grid.append(streakEl);
    }
    card.appendChild(grid);
  }
  const add = document.createElement('button');
  add.className = 'pill accent rt-add'; add.textContent = '＋ 루틴 추가';
  add.onclick = () => openRoutine(null);
  box.replaceChildren(sum, card, add);
}

// 루틴 편집
let rDraft = null;
$('rDays').innerHTML = DAYS_KO.map((d, i) => `<button type="button" data-d="${i}">${d}</button>`).join('');
$('rColors').innerHTML = ROUTINE_COLORS.map(c => `<label><input type="radio" name="rcolor" value="${c}"><span class="sw" style="--c:${c}"></span></label>`).join('');
const paintDays = () => {
  $('rDays').querySelectorAll('button').forEach(b => b.classList.toggle('on', rDraft.days.includes(+b.dataset.d)));
};
$('rDays').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = +b.dataset.d;
  rDraft.days = rDraft.days.includes(d) ? rDraft.days.filter(x => x !== d) : [...rDraft.days, d];
  paintDays();
};
$('rQuick').onclick = e => {
  const q = e.target.closest('button')?.dataset.q; if (!q) return;
  rDraft.days = q === 'weekday' ? [1, 2, 3, 4, 5] : q === 'weekend' ? [0, 6] : [0, 1, 2, 3, 4, 5, 6];
  paintDays();
};

function renderRoutineStats(r) {
  const box = $('rStats');
  if (!r) { box.innerHTML = ''; return; }
  const st = routine.stats(r);
  box.style.setProperty('--c', r.color);
  box.innerHTML = `<div class="nums">
    <div><b>${st.streak}</b><small>연속</small></div>
    <div><b>${st.best}</b><small>최장 연속</small></div>
    <div><b>${st.rate}%</b><small>이번 달 (${st.monthDone}/${st.monthPlanned})</small></div>
    <div><b>${st.total}</b><small>총 횟수</small></div></div><div class="heat"></div><small class="muted-inline">최근 20주</small>`;
  const heat = box.querySelector('.heat');
  const today = ymd(new Date());
  const first = addDays(weekStart(new Date()), -19 * 7);
  for (let i = 0; i < 140; i++) {
    const k = ymd(addDays(first, i)), cell = document.createElement('i');
    if (k > today) cell.className = 'na';
    else if (routine.isDone(r, k)) cell.className = 'on';
    else if (routine.isScheduled(r, k)) cell.className = 'miss';
    else cell.className = '';
    cell.title = k;
    heat.appendChild(cell);
  }
  requestAnimationFrame(() => (heat.scrollLeft = heat.scrollWidth));
}

function openRoutine(r) {
  S.routineEditing = r;
  rDraft = { days: r ? [...r.days] : [0, 1, 2, 3, 4, 5, 6] };
  if (rDraft.days.length === 0) rDraft.days = [0, 1, 2, 3, 4, 5, 6];
  $('rName').value = r?.name || '';
  $('rStart').value = r?.start || ymd(new Date());
  const color = r?.color || ROUTINE_COLORS[routine.all().length % ROUTINE_COLORS.length];
  (document.querySelector(`#rColors input[value="${color}"]`) || document.querySelector('#rColors input')).checked = true;
  $('rDel').hidden = !r;
  paintDays(); renderRoutineStats(r);
  $('routineDlg').showModal();
  if (!r) $('rName').focus();
}
$('routineEdit').onsubmit = e => {
  e.preventDefault();
  if (!rDraft.days.length) { toast('요일을 하나 이상 골라 주세요'); return; }
  const data = {
    name: $('rName').value.trim() || '루틴',
    days: rDraft.days.length === 7 ? [] : [...rDraft.days].sort(),
    start: $('rStart').value || ymd(new Date()),
    color: document.querySelector('#rColors input:checked')?.value || ROUTINE_COLORS[0],
  };
  S.routineEditing ? routine.update(S.routineEditing.id, data) : routine.add(data);
  $('routineDlg').close(); render();
};
$('rCancel').onclick = () => $('routineDlg').close();
$('rDel').onclick = () => {
  const r = S.routineEditing;
  if (!r || !confirm(`'${r.name}' 루틴과 기록을 모두 지울까요?`)) return;
  routine.remove(r.id); $('routineDlg').close(); render(); toast('삭제했어요');
};

// ---------- 보드 ----------
function boardCard(t) {
  const c = document.createElement('div');
  c.className = 'card' + (t.done ? ' done' : '') + (t.cat ? ' has-cat' : '');
  if (t.cat) c.style.setProperty('--c', cats.color(t.cat));
  c.dataset.id = t.id;
  c.draggable = true;
  const late = !t.done && t.due && t.due < ymd(new Date());
  const ck = t.checklist?.length ? t.checklist : null;
  c.innerHTML = `${cats.name(t.cat) ? '<span class="cat-tag"></span>' : ''}<b></b><p class="memo"></p><div class="meta"><span class="due"></span><span class="ck"></span></div>${ck ? '<div class="prog"><i></i></div>' : ''}`;
  if (cats.name(t.cat)) c.querySelector('.cat-tag').textContent = cats.name(t.cat);
  c.querySelector('b').textContent = t.title;
  const memo = c.querySelector('.memo'); memo.textContent = (t.memo || '').split('\n')[0]; memo.hidden = !memo.textContent;
  const due = c.querySelector('.due'); due.textContent = t.due ? '📅 ' + rangeLabel(t) : ''; due.classList.toggle('late', !!late);
  if (ck) {
    const n = ck.filter(x => x.done).length;
    c.querySelector('.ck').textContent = `☑ ${n}/${ck.length}`;
    c.querySelector('.prog i').style.width = `${(n / ck.length) * 100}%`;
  }
  c.querySelector('.meta').hidden = !t.due && !ck;
  c.onclick = () => { if (!dragJustEnded) openTodo(t); };
  c.ondragstart = e => { e.dataTransfer.setData('text/todo', t.id); e.dataTransfer.effectAllowed = 'move'; requestAnimationFrame(() => c.classList.add('dragging')); };
  c.ondragend = () => { c.classList.remove('dragging'); clearDropLine(); };
  return c;
}

function renderBoard() {
  const box = $('boardView');
  const cl = cats.list();
  if (S.boardCat && !cl.some(c => c.id === S.boardCat)) S.boardCat = '';
  const filter = document.createElement('div');
  filter.className = 'board-filter';
  filter.hidden = !cl.length;
  for (const c of [{ id: '', name: '전체' }, ...cl]) {
    const b = document.createElement('button');
    b.className = S.boardCat === c.id ? 'on' : '';
    b.innerHTML = c.id ? `<i style="--c:${c.color}"></i>` : '';
    b.append(c.name);
    b.onclick = () => { S.boardCat = c.id; renderBoard(); };
    filter.appendChild(b);
  }
  const cols = document.createElement('div');
  cols.className = 'board-cols';
  box.replaceChildren(filter, cols);
  cols.replaceChildren(...todo.STATUSES.map(st => {
    const list = todo.byStatus(st.id).filter(t => !S.boardCat || t.cat === S.boardCat);
    const shown = st.id === 'done' ? list.slice(0, 50) : list;
    const col = document.createElement('div');
    col.className = 'col col-' + st.id;
    col.dataset.status = st.id;
    col.innerHTML = `<div class="col-head"><h3></h3><span class="count"></span></div><div class="cards"></div><form class="todo-add"><input placeholder="+ 카드 추가" autocomplete="off"></form>`;
    col.querySelector('h3').textContent = st.name;
    col.querySelector('.count').textContent = list.length;
    col.querySelector('.cards').append(...shown.map(boardCard));
    const f = col.querySelector('form');
    f.onsubmit = e => {
      e.preventDefault();
      const inp = f.querySelector('input'), v = inp.value.trim(); if (!v) return;
      const t = todo.add(v, '', st.id);
      if (S.boardCat) todo.update(t.id, { cat: S.boardCat });
      todo.moveTo(t.id, st.id, todo.byStatus(st.id).length); // 칸 맨 아래로
      render();
      $('boardView').querySelector(`.col-${st.id} .todo-add input`)?.focus();
    };
    return col;
  }));
}

// 끌어다 놓을 위치 계산 (마우스·터치 공통)
let dropLine = null, dragJustEnded = false;
const clearDropLine = () => { dropLine?.remove(); dropLine = null; };
function dropTarget(x, y, dragId) {
  const el = document.elementFromPoint(x, y);
  const col = el?.closest('.col');
  if (!col) return null;
  const cards = [...col.querySelectorAll('.card')].filter(c => c.dataset.id !== dragId);
  let index = cards.length;
  for (let i = 0; i < cards.length; i++) {
    const r = cards[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) { index = i; break; }
  }
  dropLine ||= Object.assign(document.createElement('div'), { className: 'drop-line' });
  const holder = col.querySelector('.cards');
  holder.insertBefore(dropLine, cards[index] || null);
  return { status: col.dataset.status, index };
}
function finishMove(id, target) {
  clearDropLine();
  if (!target) return;
  const before = todo.all().find(t => t.id === id)?.status;
  todo.moveTo(id, target.status, target.index);
  if (before !== target.status && target.status === 'done') toast('완료했어요 🎉');
  render();
}
const boardEl = $('boardView');
boardEl.addEventListener('dragover', e => {
  if (!e.dataTransfer.types.includes('text/todo')) return;
  e.preventDefault();
  const id = boardEl.querySelector('.card.dragging')?.dataset.id;
  dropTarget(e.clientX, e.clientY, id);
});
boardEl.addEventListener('drop', e => {
  const id = e.dataTransfer.getData('text/todo'); if (!id) return;
  e.preventDefault();
  finishMove(id, dropTarget(e.clientX, e.clientY, id));
});

// 폰: 카드를 길게 눌러서 끌기
(() => {
  let timer = null, drag = null, sx = 0, sy = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  boardEl.addEventListener('touchstart', e => {
    const card = e.target.closest('.card'); if (!card) return;
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    timer = setTimeout(() => {
      const r = card.getBoundingClientRect();
      const ghost = card.cloneNode(true);
      ghost.className = 'card ghost';
      Object.assign(ghost.style, { width: r.width + 'px', left: r.left + 'px', top: r.top + 'px' });
      document.body.appendChild(ghost);
      card.classList.add('dragging');
      drag = { id: card.dataset.id, card, ghost, dx: sx - r.left, dy: sy - r.top, target: null };
      navigator.vibrate?.(15);
    }, 350);
  }, { passive: true });
  boardEl.addEventListener('touchmove', e => {
    const t = e.touches[0];
    if (!drag) { if (Math.hypot(t.clientX - sx, t.clientY - sy) > 8) cancel(); return; }
    e.preventDefault();
    drag.ghost.style.left = t.clientX - drag.dx + 'px';
    drag.ghost.style.top = t.clientY - drag.dy + 'px';
    drag.ghost.style.visibility = 'hidden';
    drag.target = dropTarget(t.clientX, t.clientY, drag.id) || drag.target;
    drag.ghost.style.visibility = '';
    // 화면 가장자리에서 옆 칸으로 자동 스크롤
    const w = innerWidth;
    const sc = boardEl.querySelector('.board-cols');
    if (t.clientX > w - 30) sc.scrollBy({ left: 12 }); else if (t.clientX < 30) sc.scrollBy({ left: -12 });
  }, { passive: false });
  const end = () => {
    cancel();
    if (!drag) return;
    drag.ghost.remove(); drag.card.classList.remove('dragging');
    const { id, target } = drag; drag = null;
    dragJustEnded = true; setTimeout(() => (dragJustEnded = false), 300);
    finishMove(id, target);
  };
  boardEl.addEventListener('touchend', end);
  boardEl.addEventListener('touchcancel', end);
  boardEl.addEventListener('contextmenu', e => { if (e.target.closest('.card')) e.preventDefault(); });
})();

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
  todo.update(id, { start: '', due: cell.dataset.date });
  S.sel = cell.dataset.date; render();
  toast(`${dueLabel(cell.dataset.date)} 할 일로 옮겼어요`);
});

// ---------- 편집기 ----------
const colorBox = $('fColors');
// 카테고리 고르기: 이름 붙은 카테고리는 이름표로, 나머지 색은 동그라미로
function catPicker(box, name, value, forEvent) {
  const esc = v => String(v).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const named = cats.list(), others = Object.keys(G_COLORS).filter(id => !cats.name(id));
  box.innerHTML =
    `<label><input type="radio" name="${name}" value=""><span class="cat-pill none">${forEvent ? '캘린더 색' : '없음'}</span></label>` +
    named.map(c => `<label><input type="radio" name="${name}" value="${c.id}"><span class="cat-pill" style="--c:${c.color}">${esc(c.name)}</span></label>`).join('') +
    (forEvent ? '<span class="break"></span>' + others.map(id => `<label title="${cats.COLOR_NAMES[id]}"><input type="radio" name="${name}" value="${id}"><span class="sw small" style="--c:${G_COLORS[id]}"></span></label>`).join('') : '');
  (box.querySelector(`input[value="${value}"]`) || box.querySelector('input')).checked = true;
}

function renderCatEdit() {
  const m = cats.map();
  $('catEdit').replaceChildren(...Object.keys(G_COLORS).map(id => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="sw" style="--c:${G_COLORS[id]}"></span><input maxlength="12">`;
    const inp = li.querySelector('input');
    inp.value = m[id] || ''; inp.placeholder = `${cats.COLOR_NAMES[id]} (이름 없음)`;
    inp.onchange = () => { cats.setName(id, inp.value); render(); };
    return li;
  }));
}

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
  catPicker(colorBox, 'color', ev?.colorId || '', true);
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
function renderSyncInfo() {
  const on = g.hasToken(), was = g.wasConnected();
  const t = sync.status.last ? `마지막 동기화 ${hm(new Date(sync.status.last))}` : '';
  $('syncInfo').textContent = on
    ? `할 일·보드가 같은 구글 계정의 PC·폰과 자동으로 맞춰져요.${t ? ' ' + t : ''}${sync.status.error ? ` (오류: ${sync.status.error})` : ''}`
    : was ? '구글 연결이 만료됐어요. 다시 연결하면 동기화돼요.' : '구글에 연결하면 할 일·보드가 PC·폰과 동기화되고, 드라이브에 백업할 수 있어요.';
  $('syncActions').hidden = $('autoBackupRow').hidden = !on;
  $('autoBackup').checked = prefs.autoBackup !== false;
  const link = $('backupFolderLink');
  link.hidden = !prefs.backupFolderLink; if (prefs.backupFolderLink) link.href = prefs.backupFolderLink;
}

function renderSettings() {
  renderSyncInfo();
  renderCatEdit();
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
  delete prefs.syncFileId; delete prefs.backupFolderId; delete prefs.backupFolderLink; delete prefs.lastBackup; savePrefs();
  S.cals = [local.LOCAL_CAL]; delete prefs.cals; savePrefs();
  const keys = ['c:list'];
  for (let i = -24; i <= 24; i++) { const d = new Date(S.cur.getFullYear(), S.cur.getMonth() + i, 1); keys.push(`c:${d.getFullYear()}-${pad(d.getMonth() + 1)}`); }
  await Promise.all(keys.map(store.del));
  updateAccount(); renderSettings(); refresh();
};

$('syncNowBtn').onclick = async () => {
  $('syncNowBtn').disabled = true;
  await sync.syncTodos();
  $('syncNowBtn').disabled = false;
  renderSyncInfo(); render();
  toast(sync.status.error ? '동기화 실패: ' + sync.status.error : '동기화했어요');
};
$('driveBackupBtn').onclick = async () => {
  $('driveBackupBtn').disabled = true;
  try {
    const r = await sync.backupToDrive(backupData());
    renderSyncInfo();
    toast(`드라이브 my-planner 폴더에 ${r.name} 저장했어요`, 3500);
  } catch (e) { e.message === 'AUTH' ? authLost() : toast('백업하지 못했어요: ' + e.message); }
  finally { $('driveBackupBtn').disabled = false; }
};
$('autoBackup').onchange = () => { prefs.autoBackup = $('autoBackup').checked; savePrefs(); };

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
  const blob = new Blob([JSON.stringify(backupData(), null, 2)], { type: 'application/json' });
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
    if (j.cats && typeof j.cats === 'object') for (const [id, n] of Object.entries(j.cats)) cats.setName(id, String(n));
    if (Array.isArray(j.routines)) { const hr = new Set(routine.all().map(r => r.id)); routine.replaceAll([...routine.all(), ...j.routines.filter(r => !hr.has(r.id))]); }
    if (Array.isArray(j.todos)) { const ht = new Set(todo.all().map(t => t.id)); todo.replaceAll([...todo.all(), ...j.todos.filter(t => !ht.has(t.id))]); }
    toast('불러왔어요'); renderSettings(); refresh();
  } catch (err) { toast('불러오지 못했어요: ' + err.message); }
  e.target.value = '';
};

// ---------- 이동·입력 ----------
const go = n => {
  if (S.view === 'routine') { S.week = addDays(S.week, 7 * n); return render(); }
  S.cur = new Date(S.cur.getFullYear(), S.cur.getMonth() + n, 1); refresh();
};
$('prevBtn').onclick = () => go(-1);
$('nextBtn').onclick = () => go(1);
$('todayBtn').onclick = () => { const t = new Date(); S.cur = new Date(t.getFullYear(), t.getMonth(), 1); S.sel = ymd(t); S.week = weekStart(t); if (S.view === 'list' || S.view === 'board') S.view = 'month'; refresh(); };
$('syncBtn').onclick = () => { refresh(); sync.syncTodos(); };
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
document.addEventListener('visibilitychange', () => { if (!document.hidden && g.hasToken()) { refresh(); sync.syncTodos(); } });
sync.setBackupSource(backupData);
sync.onSynced(kind => { if (kind === 'auth') return authLost(); render(); if ($('settings').open) renderSyncInfo(); });

// ---------- 시작 ----------
(async () => {
  await Promise.all([local.load(), todo.load(), routine.load(), cats.load()]);
  if (prefs.cals && g.wasConnected()) S.cals = [local.LOCAL_CAL, ...prefs.cals];
  updateAccount();
  await refresh({ network: false });
  if (g.hasToken()) {
    try { await loadCalendars(); } catch (e) { if (e.message === 'AUTH') authLost(); }
    refresh();
    sync.syncTodos();
  }
})();
