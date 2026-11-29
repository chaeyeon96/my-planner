// 구글 캘린더 연동: Google Identity Services(토큰) + Calendar API v3 를 브라우저에서 바로 호출
import { G_COLORS, ymd, hm, parseYmd, addDays, TZ } from './util.js';
import { prefs, savePrefs } from './store.js';

export const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
const SCOPE = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/drive.appdata', // 할 일 동기화 (드라이브 숨김 공간)
  'https://www.googleapis.com/auth/drive.file',    // 백업 (앱이 만든 my-planner 폴더만)
].join(' ');
const API = 'https://www.googleapis.com/calendar/v3';
export const HOLIDAY_CAL = 'ko.south_korea#holiday@group.v.calendar.google.com';

let client = null, pending = null;
let token = prefs.gtoken && prefs.gtoken.exp > Date.now() + 60e3 ? prefs.gtoken : null;

export const hasToken = () => !!token && token.exp > Date.now() + 30e3;
export const wasConnected = () => !!prefs.gEmail;

const loadGis = () => new Promise((res, rej) => {
  if (window.google?.accounts?.oauth2) return res();
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
  s.onload = res; s.onerror = () => rej(new Error('구글 로그인 스크립트를 못 불러왔어요'));
  document.head.appendChild(s);
});

// 버튼을 누른 직후에 불러야 팝업이 막히지 않음
export async function signIn(interactive = true) {
  if (!CLIENT_ID) throw new Error('NO_CLIENT_ID');
  await loadGis();
  if (!client) {
    client = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPE,
      callback: r => {
        const p = pending; pending = null;
        if (r.error) return p?.rej(new Error(r.error));
        token = { access: r.access_token, exp: Date.now() + (r.expires_in - 60) * 1000 };
        prefs.gtoken = token; savePrefs();
        p?.res(token);
      },
      error_callback: e => { const p = pending; pending = null; p?.rej(new Error(e.type || 'popup')); },
    });
  }
  return new Promise((res, rej) => {
    pending = { res, rej };
    client.requestAccessToken({ prompt: interactive && !prefs.gEmail ? 'consent' : '', login_hint: prefs.gEmail || undefined });
  });
}

export function signOut() {
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token.access, () => {});
  token = null; delete prefs.gtoken; delete prefs.gEmail; savePrefs();
}

export async function ensureToken() { if (!hasToken()) await signIn(false); }

// 토큰을 붙여서 구글 API 호출 (드라이브 등 다른 API도 이걸로)
export async function authFetch(url, init = {}) {
  if (!hasToken()) throw new Error('AUTH');
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token.access}`, ...(init.headers || {}) } });
  if (r.status === 401) { token = null; delete prefs.gtoken; savePrefs(); throw new Error('AUTH'); }
  return r;
}

async function api(path, { method = 'GET', body, query } = {}) {
  if (!hasToken()) throw new Error('AUTH');
  const url = new URL(API + path);
  if (query) Object.entries(query).forEach(([k, v]) => v != null && url.searchParams.set(k, v));
  const r = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token.access}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { token = null; delete prefs.gtoken; savePrefs(); throw new Error('AUTH'); }
  if (r.status === 204 || r.status === 410) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
  return j;
}

export async function listCalendars() {
  const out = [];
  let pageToken;
  do {
    const j = await api('/users/me/calendarList', { query: { pageToken, minAccessRole: 'reader' } });
    out.push(...j.items); pageToken = j.nextPageToken;
  } while (pageToken);
  const cals = out.map(c => ({
    id: c.id, summary: c.summaryOverride || c.summary, color: c.backgroundColor,
    accessRole: c.accessRole, primary: !!c.primary, holiday: c.id.includes('#holiday@'),
  }));
  const primary = cals.find(c => c.primary);
  if (primary) { prefs.gEmail = primary.id; savePrefs(); }
  if (!cals.some(c => c.holiday)) cals.push({ id: HOLIDAY_CAL, summary: '대한민국 공휴일', color: '#D50000', accessRole: 'reader', holiday: true });
  return cals;
}

const fromG = (e, cal) => {
  const allDay = !!e.start.date;
  return {
    id: e.id, calId: cal.id, src: 'g',
    title: e.summary || '(제목 없음)', allDay,
    start: allDay ? parseYmd(e.start.date).getTime() : Date.parse(e.start.dateTime),
    end: allDay ? parseYmd(e.end.date).getTime() : Date.parse(e.end.dateTime),
    location: e.location || '', desc: e.description || '',
    colorId: e.colorId || '', recurringEventId: e.recurringEventId || '',
    holiday: !!cal.holiday,
    readOnly: !['owner', 'writer'].includes(cal.accessRole) || !!cal.holiday,
  };
};

export async function listEvents(cal, from, to) {
  const out = [];
  let pageToken;
  do {
    const j = await api(`/calendars/${encodeURIComponent(cal.id)}/events`, {
      query: {
        singleEvents: 'true', orderBy: 'startTime', maxResults: 2500, pageToken,
        timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
      },
    });
    out.push(...j.items.filter(e => e.status !== 'cancelled')); pageToken = j.nextPageToken;
  } while (pageToken);
  return out.map(e => fromG(e, cal));
}

export const getEvent = (calId, id) => api(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}`);

const toTime = (ms, allDay) => allDay ? { date: ymd(new Date(ms)) } : { dateTime: `${ymd(new Date(ms))}T${hm(new Date(ms))}:00`, timeZone: TZ };
const toBody = ev => ({
  summary: ev.title, location: ev.location, description: ev.desc,
  colorId: ev.colorId || null,
  start: toTime(ev.start, ev.allDay), end: toTime(ev.end, ev.allDay),
  ...(ev.rrule !== undefined ? { recurrence: ev.rrule ? [ev.rrule, ...(ev.exLines || [])] : [] } : {}),
});

// 저장. orig: 원래 일정, scope: 'one' | 'all'
export async function save(ev, orig, scope) {
  const base = `/calendars/${encodeURIComponent(ev.calId)}/events`;
  if (!orig) return api(base, { method: 'POST', body: toBody(ev) });
  if (orig.calId !== ev.calId) {             // 다른 캘린더로 옮김
    const id = orig.recurringEventId && scope === 'all' ? orig.recurringEventId : orig.id;
    await api(`/calendars/${encodeURIComponent(orig.calId)}/events/${encodeURIComponent(id)}/move`, { method: 'POST', query: { destination: ev.calId } });
    if (id !== orig.id) return;
    return api(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', body: toBody(ev) });
  }
  if (orig.recurringEventId && scope === 'all') {
    const m = await getEvent(ev.calId, orig.recurringEventId);
    const mAllDay = !!m.start.date;
    const mStart = mAllDay ? parseYmd(m.start.date).getTime() : Date.parse(m.start.dateTime);
    const delta = ev.start - orig.start;
    const ns = mStart + delta;
    return api(`${base}/${encodeURIComponent(m.id)}`, { method: 'PATCH', body: toBody({ ...ev, start: ns, end: ns + (ev.end - ev.start) }) });
  }
  const body = toBody(ev);
  if (orig.recurringEventId) delete body.recurrence; // 반복 중 하나만 고칠 땐 규칙을 못 바꿈
  return api(`${base}/${encodeURIComponent(orig.id)}`, { method: 'PATCH', body });
}

export function remove(orig, scope) {
  const id = orig.recurringEventId && scope === 'all' ? orig.recurringEventId : orig.id;
  return api(`/calendars/${encodeURIComponent(orig.calId)}/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export { G_COLORS, addDays };
