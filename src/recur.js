// 반복 규칙 (RFC 5545 RRULE 중 앱에서 쓰는 부분만). 구글 캘린더와 같은 문자열을 씀.
import { pad, parseYmd } from './util.js';
const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// 폼 값 → 'RRULE:...' (없으면 '')
export function buildRRule(kind, start, untilYmd, allDay) {
  if (!kind) return '';
  const d = new Date(start);
  let r = kind === 'MONTHLY_NTH' ? 'FREQ=MONTHLY' : `FREQ=${kind}`;
  if (kind === 'MONTHLY_NTH') {
    const n = Math.ceil(d.getDate() / 7);
    r += `;BYDAY=${n >= 5 ? -1 : n}${BYDAY[d.getDay()]}`;
  }
  if (untilYmd) {
    if (allDay) r += `;UNTIL=${untilYmd.replaceAll('-', '')}`;
    else {
      const u = parseYmd(untilYmd); u.setHours(23, 59, 59);
      r += `;UNTIL=${u.getUTCFullYear()}${pad(u.getUTCMonth() + 1)}${pad(u.getUTCDate())}T${pad(u.getUTCHours())}${pad(u.getUTCMinutes())}${pad(u.getUTCSeconds())}Z`;
    }
  }
  return 'RRULE:' + r;
}

export function parseRRule(rule) {
  if (!rule) return null;
  const o = {};
  rule.replace(/^RRULE:/, '').split(';').forEach(p => { const [k, v] = p.split('='); o[k] = v; });
  return o;
}

// 'RRULE:...' → 폼 값 { kind, until }
export function ruleToForm(rule) {
  const o = parseRRule(rule);
  if (!o) return { kind: '', until: '' };
  let kind = o.FREQ;
  if (o.FREQ === 'MONTHLY' && o.BYDAY) kind = 'MONTHLY_NTH';
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'MONTHLY_NTH', 'YEARLY'].includes(kind)) kind = '';
  const u = o.UNTIL ? `${o.UNTIL.slice(0, 4)}-${o.UNTIL.slice(4, 6)}-${o.UNTIL.slice(6, 8)}` : '';
  return { kind, until: u, interval: +(o.INTERVAL || 1) };
}

const nthWeekday = (y, m, n, dow) => {
  if (n > 0) {
    const first = new Date(y, m, 1).getDay();
    const day = 1 + ((dow - first + 7) % 7) + (n - 1) * 7;
    const d = new Date(y, m, day);
    return d.getMonth() === m ? d : null;
  }
  const last = new Date(y, m + 1, 0);
  return new Date(y, m, last.getDate() - ((last.getDay() - dow + 7) % 7));
};

// 반복 일정(master)을 [from, to) 범위의 개별 일정으로 펼침
export function expand(master, from, to) {
  const o = parseRRule(master.rrule);
  if (!o) return master.start < to && Math.max(master.end, master.start + 1) > from ? [master] : [];
  const s = new Date(master.start), dur = master.end - master.start;
  const step = +(o.INTERVAL || 1);
  const until = o.UNTIL ? (() => { const u = parseYmd(`${o.UNTIL.slice(0, 4)}-${o.UNTIL.slice(4, 6)}-${o.UNTIL.slice(6, 8)}`); u.setHours(23, 59, 59); return u.getTime(); })() : Infinity;
  const ex = new Set(master.exdates || []);
  const out = [];
  for (let k = 0; k < 5000; k++) {
    let d;
    const y = s.getFullYear(), m = s.getMonth(), day = s.getDate();
    if (o.FREQ === 'DAILY') d = new Date(y, m, day + k * step);
    else if (o.FREQ === 'WEEKLY') d = new Date(y, m, day + k * 7 * step);
    else if (o.FREQ === 'MONTHLY' && o.BYDAY) {
      const mm = m + k * step, n = parseInt(o.BYDAY, 10), dow = BYDAY.indexOf(o.BYDAY.slice(-2));
      d = nthWeekday(new Date(y, mm, 1).getFullYear(), new Date(y, mm, 1).getMonth(), n, dow);
    } else if (o.FREQ === 'MONTHLY') { d = new Date(y, m + k * step, day); if (d.getDate() !== day) d = null; }
    else if (o.FREQ === 'YEARLY') { d = new Date(y + k * step, m, day); if (d.getMonth() !== m) d = null; }
    else break;
    if (!d) continue;
    d.setHours(s.getHours(), s.getMinutes(), 0, 0);
    const t = d.getTime();
    if (t > until || t >= to) break;
    if (t + Math.max(dur, 1) <= from || ex.has(t)) continue;
    out.push({ ...master, id: `${master.id}_${t}`, start: t, end: t + dur, recurringEventId: master.id, originalStart: t });
  }
  return out;
}
