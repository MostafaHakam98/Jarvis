/**
 * Job schedules: elapsed intervals and local-calendar rules in an explicit IANA timezone.
 *
 * DST policy (documented in docs/guides/jobs.md):
 * - A local time that does not exist (spring forward) runs at the same wall-clock offset after the change, e.g. 02:30 → 03:30.
 * - A local time that happens twice (fall back) runs once, at its first occurrence.
 * Only Intl is used, so the same code runs in the host and in the webview preview.
 */
export type Schedule =
  | { kind: 'interval'; everyMs: number }
  /** days: 0 = Sunday … 6 = Saturday; all seven means every day. */
  | { kind: 'weekly'; days: number[]; time: string; tz: string }
  /** day: 1 to 31, or 0 for the last day of the month; later days clamp to the month's last day. */
  | { kind: 'monthly'; day: number; time: string; tz: string }
  | { kind: 'once'; at: number; tz: string };

const MINUTE = 60_000; const HOUR = 3_600_000; const DAY = 86_400_000;
export const MIN_INTERVAL = MINUTE; export const MAX_INTERVAL = 30 * DAY;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const LONG_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export const interval = (text: string): number | undefined => {
  const match = /^(\d{1,5})(m|h|d)$/.exec(text);
  const value = match ? Number(match[1]) * ({ m: MINUTE, h: HOUR, d: DAY }[match[2]!] ?? 0) : 0;
  return value >= MIN_INTERVAL && value <= MAX_INTERVAL ? value : undefined;
};
export const duration = (ms: number) => ms % DAY === 0 ? `${ms / DAY}d` : ms % HOUR === 0 ? `${ms / HOUR}h` : `${ms / MINUTE}m`;

export function validZone(tz: string): boolean {
  if (!tz || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
export const hostZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let format = formatters.get(tz);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    formatters.set(tz, format);
  }
  return format;
}
export interface Wall { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number }
/** The wall-clock reading of an instant in a timezone. month is 1 to 12. */
export function wall(at: number, tz: string): Wall {
  const parts: Record<string, string> = {};
  for (const part of formatter(tz).formatToParts(new Date(at))) parts[part.type] = part.value;
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour) % 24, minute: Number(parts.minute),
    second: Number(parts.second), weekday: DAY_NAMES.indexOf(parts.weekday!.toLowerCase().slice(0, 3)) };
}
/** Milliseconds the zone is ahead of UTC at an instant (seconds resolution). */
const offset = (at: number, tz: string) => {
  const w = wall(at, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(at / 1000) * 1000;
};
/** The instant a local wall time happens. Ambiguous times give the first; nonexistent times move forward by the gap. */
export function instant(year: number, month: number, day: number, hour: number, minute: number, tz: string): number {
  const local = Date.UTC(year, month - 1, day, hour, minute);
  const before = offset(local - DAY, tz); const after = offset(local + DAY, tz);
  const matches = [...new Set([before, after])].map(value => local - value).filter(at => {
    const w = wall(at, tz); return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) === local;
  });
  if (matches.length) return Math.min(...matches);
  return local - before;
}

const clock = (time: string) => { const [hour, minute] = time.split(':').map(Number); return { hour: hour!, minute: minute! }; };
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The first scheduled instant strictly after `after`. Undefined when a once-only job has passed. */
export function next(schedule: Schedule, after: number): number | undefined {
  switch (schedule.kind) {
    case 'interval': return after + schedule.everyMs;
    case 'once': return schedule.at > after ? schedule.at : undefined;
    case 'weekly': {
      const { hour, minute } = clock(schedule.time); const start = wall(after, schedule.tz);
      for (let offsetDays = 0; offsetDays <= 8; offsetDays++) {
        const date = new Date(Date.UTC(start.year, start.month - 1, start.day + offsetDays));
        if (!schedule.days.includes(date.getUTCDay())) continue;
        const at = instant(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, schedule.tz);
        if (at > after) return at;
      }
      return undefined;
    }
    case 'monthly': {
      const { hour, minute } = clock(schedule.time); const start = wall(after, schedule.tz);
      for (let months = 0; months <= 2; months++) {
        const first = new Date(Date.UTC(start.year, start.month - 1 + months, 1));
        const year = first.getUTCFullYear(); const month = first.getUTCMonth() + 1; const last = daysIn(year, month);
        const at = instant(year, month, schedule.day === 0 ? last : Math.min(schedule.day, last), hour, minute, schedule.tz);
        if (at > after) return at;
      }
      return undefined;
    }
  }
}
/** Up to `count` upcoming instants after `after`: the next-run preview. */
export function upcoming(schedule: Schedule, after: number, count = 3): number[] {
  const found: number[] = []; let cursor = after;
  while (found.length < count) { const at = next(schedule, cursor); if (at === undefined) break; found.push(at); cursor = at; }
  return found;
}
/** How many scheduled instants fell in (from, to]: missed runs while the host was off. Capped so a long outage stays cheap. */
export function missedBetween(schedule: Schedule, from: number, to: number, cap = 1000): number {
  if (schedule.kind === 'interval') return Math.min(cap, Math.max(0, Math.floor((to - from) / schedule.everyMs)));
  let count = 0; let cursor = from;
  while (count < cap) { const at = next(schedule, cursor); if (at === undefined || at > to) break; count++; cursor = at; }
  return count;
}

const pad = (value: number) => String(value).padStart(2, '0');
const time = (text: string | undefined) => {
  const match = text ? /^([01]?\d|2[0-3])[:.]([0-5]\d)$/.exec(text) : null;
  return match ? `${pad(Number(match[1]))}:${match[2]}` : undefined;
};
function weekdays(text: string): number[] | undefined {
  if (text === 'daily' || text === 'everyday' || text === 'day') return [0, 1, 2, 3, 4, 5, 6];
  if (text === 'weekdays') return [1, 2, 3, 4, 5];
  if (text === 'weekends') return [0, 6];
  const days = text.split(',').map(item => { const name = item.trim(); const short = DAY_NAMES.indexOf(name.slice(0, 3)); return short >= 0 && (name.length === 3 || LONG_NAMES[short] === name || LONG_NAMES[short]!.startsWith(name)) ? short : -1; });
  return days.length && days.every(day => day >= 0) ? [...new Set(days)].sort((a, b) => a - b) : undefined;
}

/**
 * Reads a schedule as typed on the phone or in the dialog. Examples: 30m, 1h, daily 08:00, weekdays 09:00,
 * mon,thu 18:30, weekly fri 17:00, monthly 1 09:00, monthly last 18:00, once 2026-12-01 09:00, once 07:30.
 * A trailing IANA zone (Africa/Cairo, UTC) overrides `tz`. "@" may join the parts: daily@08:00.
 */
export function parseSchedule(text: string, tz: string, now: number): Schedule {
  const words = text.trim().toLowerCase().replace(/@/g, ' ').replace(/^every\s+/, '').replace(/\s*,\s*/g, ',').split(/\s+/).filter(Boolean);
  const original = text.trim().replace(/@/g, ' ').split(/\s+/).filter(Boolean);
  let zone = tz;
  if (words.length > 1 && (original.at(-1)!.includes('/') || /^utc$/i.test(original.at(-1)!))) {
    const candidate = /^utc$/i.test(original.at(-1)!) ? 'UTC' : original.at(-1)!;
    if (!validZone(candidate)) throw new Error(`Unknown timezone ${candidate}. Use an IANA name such as Africa/Cairo or Europe/London.`);
    zone = candidate; words.pop();
  }
  if (!validZone(zone)) throw new Error('Choose a valid IANA timezone, for example Africa/Cairo.');
  const fail = () => new Error('Use an interval from 1m to 30d or a schedule such as 1h, daily 08:00, weekdays 09:00, mon,thu 18:30, monthly 1 09:00 or once 2026-12-01 09:00.');
  if (words.length === 1 && interval(words[0]!)) return { kind: 'interval', everyMs: interval(words[0]!)! };
  if (words[0] === 'weekly') words.shift();
  if (words[0] === 'monthly') {
    const day = words[1] === 'last' ? 0 : Number(words[1]); const at = time(words[2]);
    if (words.length !== 3 || !at || !Number.isInteger(day) || day < 0 || day > 31) throw fail();
    return { kind: 'monthly', day, time: at, tz: zone };
  }
  if (words[0] === 'once') {
    const date = words.length === 3 ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(words[1]!) : null;
    const at = time(words.at(-1));
    if (!at || (words.length !== 2 && !date)) throw fail();
    const { hour, minute } = clock(at);
    let when: number;
    if (date) {
      const [year, month, day] = [Number(date[1]), Number(date[2]), Number(date[3])];
      if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) throw fail();
      when = instant(year, month, day, hour, minute, zone);
    } else when = next({ kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: at, tz: zone }, now)!;
    if (when <= now) throw new Error('That time has already passed. Choose a future time.');
    if (when > now + 366 * DAY) throw new Error('Choose a time within the next year.');
    return { kind: 'once', at: when, tz: zone };
  }
  const days = words.length === 2 ? weekdays(words[0]!) : undefined; const at = time(words[1]);
  if (!days || !at) throw fail();
  return { kind: 'weekly', days, time: at, tz: zone };
}

/** The schedule as a person would type it back, including its timezone. */
export function describeSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case 'interval': return duration(schedule.everyMs);
    case 'monthly': return `monthly ${schedule.day === 0 ? 'last' : schedule.day} ${schedule.time} ${schedule.tz}`;
    case 'once': { const w = wall(schedule.at, schedule.tz); return `once ${w.year}-${pad(w.month)}-${pad(w.day)} ${pad(w.hour)}:${pad(w.minute)} ${schedule.tz}`; }
    case 'weekly': {
      const days = schedule.days.join(',');
      const label = days === '0,1,2,3,4,5,6' ? 'daily' : days === '1,2,3,4,5' ? 'weekdays' : days === '0,6' ? 'weekends' : schedule.days.map(day => DAY_NAMES[day]).join(',');
      return `${label} ${schedule.time} ${schedule.tz}`;
    }
  }
}
export function validSchedule(value: unknown): value is Schedule {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  const zone = typeof item.tz === 'string' && validZone(item.tz);
  switch (item.kind) {
    case 'interval': return typeof item.everyMs === 'number' && item.everyMs >= MIN_INTERVAL && item.everyMs <= MAX_INTERVAL;
    case 'weekly': return zone && Array.isArray(item.days) && item.days.length > 0 && item.days.every(day => Number.isInteger(day) && (day as number) >= 0 && (day as number) <= 6) && !!time(item.time as string);
    case 'monthly': return zone && Number.isInteger(item.day) && (item.day as number) >= 0 && (item.day as number) <= 31 && !!time(item.time as string);
    case 'once': return zone && typeof item.at === 'number' && Number.isFinite(item.at);
    default: return false;
  }
}
/** A short local rendering of an instant in the job's zone: "Mon 09:00" within a week, else "Dec 1 09:00". */
export function at(when: number, tz: string, now: number): string {
  const w = wall(when, tz); const hm = `${pad(w.hour)}:${pad(w.minute)}`;
  if (when - now < 6 * DAY && when >= now) return `${DAY_NAMES[w.weekday]![0]!.toUpperCase()}${DAY_NAMES[w.weekday]!.slice(1)} ${hm}`;
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][w.month - 1]} ${w.day} ${hm}`;
}
/** Whether an instant falls inside a daily quiet window (from/to as HH:MM; the window may cross midnight). */
export function quiet(when: number, window: { from: string; to: string; tz: string } | undefined): boolean {
  if (!window) return false;
  const w = wall(when, window.tz); const minutes = w.hour * 60 + w.minute;
  const from = clock(window.from); const to = clock(window.to);
  const start = from.hour * 60 + from.minute; const end = to.hour * 60 + to.minute;
  return start === end ? false : start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}
/** When a quiet window ends after `when` (the instant deliveries resume). */
export function quietEnd(when: number, window: { from: string; to: string; tz: string }): number {
  return next({ kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: window.to, tz: window.tz }, when)!;
}
export const parseClock = time;
