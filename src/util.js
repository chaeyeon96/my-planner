export const pad = n => String(n).padStart(2, '0');
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const DOW = ['일', '월', '화', '수', '목', '금', '토'];
export const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// 구글 캘린더 일정 색 (colorId 1~11)
export const G_COLORS = {
  1: '#7986CB', 2: '#33B679', 3: '#8E24AA', 4: '#E67C73', 5: '#F6BF26', 6: '#F4511E',
  7: '#039BE5', 8: '#616161', 9: '#3F51B5', 10: '#0B8043', 11: '#D50000',
};

// 그 날(00:00~24:00)에 걸치는 일정인지
export const onDay = (ev, day) => {
  const s = startOfDay(day).getTime(), e = addDays(day, 1).getTime();
  const end = ev.end > ev.start ? ev.end : ev.start + 1;
  return ev.start < e && end > s;
};

export const fmtTime = ev => {
  if (ev.allDay) return '하루 종일';
  return `${hm(new Date(ev.start))} ~ ${hm(new Date(ev.end))}`;
};

export function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
