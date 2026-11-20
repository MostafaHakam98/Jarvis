import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeSchedule, instant, missedBetween, next, parseSchedule, quiet, quietEnd, upcoming, validSchedule, wall } from './schedule.js';

const NY = 'America/New_York';
const iso = (at: number | undefined) => at === undefined ? undefined : new Date(at).toISOString();

test('daily and weekly rules follow the local calendar in their own timezone', () => {
  // Thursday 19 Nov 2026, 10:00 in Cairo (UTC+2 in winter).
  const now = Date.parse('2026-11-19T08:00:00Z');
  const daily = parseSchedule('daily 08:00', 'Africa/Cairo', now);
  assert.equal(iso(next(daily, now)), '2026-11-20T06:00:00.000Z', 'today 08:00 has passed, so tomorrow');
  const monday = parseSchedule('mon 09:00', 'Africa/Cairo', now);
  assert.equal(iso(next(monday, now)), '2026-11-23T07:00:00.000Z');
  const weekdays = parseSchedule('weekdays@09:00', 'UTC', now);
  assert.deepEqual(upcoming(weekdays, now, 3).map(iso), ['2026-11-19T09:00:00.000Z', '2026-11-20T09:00:00.000Z', '2026-11-23T09:00:00.000Z'], 'the weekend is skipped');
  assert.equal(describeSchedule(parseSchedule('Monday,thu 18:30 Europe/London', 'UTC', now)), 'mon,thu 18:30 Europe/London');
  assert.equal(describeSchedule(parseSchedule('every day 7:05', 'UTC', now)), 'daily 07:05 UTC');
  assert.deepEqual(parseSchedule('1h', 'UTC', now), { kind: 'interval', everyMs: 3_600_000 });
});

test('spring-forward gaps run after the clock change and fall-back repeats run once', () => {
  // 8 March 2026: 02:00 jumps to 03:00 in New York. 02:30 does not exist.
  const gap = instant(2026, 3, 8, 2, 30, NY);
  assert.equal(iso(gap), '2026-03-08T07:30:00.000Z');
  assert.deepEqual([wall(gap, NY).hour, wall(gap, NY).minute], [3, 30]);
  // 1 November 2026: 01:30 happens twice; the first (EDT, UTC-4) is used.
  const repeat = instant(2026, 11, 1, 1, 30, NY);
  assert.equal(iso(repeat), '2026-11-01T05:30:00.000Z');
  const daily = parseSchedule('daily 01:30', NY, Date.parse('2026-10-31T12:00:00Z'));
  const first = next(daily, Date.parse('2026-10-31T12:00:00Z'))!;
  assert.equal(iso(first), '2026-11-01T05:30:00.000Z');
  assert.equal(iso(next(daily, first)), '2026-11-02T06:30:00.000Z', 'the repeated 01:30 is not a second run');
  // Across the spring change a daily 09:00 job keeps 09:00 local time, so the UTC hour moves.
  const nine = parseSchedule('daily 09:00', NY, Date.parse('2026-03-07T00:00:00Z'));
  assert.deepEqual(upcoming(nine, Date.parse('2026-03-07T00:00:00Z'), 2).map(iso), ['2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z']);
});

test('monthly rules clamp to short months and once-only jobs end', () => {
  const now = Date.parse('2026-01-15T00:00:00Z');
  const end = parseSchedule('monthly 31 09:00', 'UTC', now);
  assert.deepEqual(upcoming(end, now, 3).map(iso), ['2026-01-31T09:00:00.000Z', '2026-02-28T09:00:00.000Z', '2026-03-31T09:00:00.000Z']);
  assert.equal(iso(next(parseSchedule('monthly last 18:00', 'UTC', now), Date.parse('2026-02-01T00:00:00Z'))), '2026-02-28T18:00:00.000Z');
  const once = parseSchedule('once 2026-01-20 10:00', 'UTC', now);
  assert.equal(iso(next(once, now)), '2026-01-20T10:00:00.000Z');
  assert.equal(next(once, Date.parse('2026-01-21T00:00:00Z')), undefined);
  assert.throws(() => parseSchedule('once 2025-01-01 10:00', 'UTC', now), /passed/);
  assert.equal(parseSchedule('once 23:59', 'UTC', now).kind, 'once');
});

test('invalid schedules and zones are refused with an example', () => {
  const now = Date.now();
  for (const text of ['daily', 'daily 25:00', 'blursday 09:00', 'monthly 32 09:00', '0m', '31d', 'daily 08:00 Mars/Olympus']) {
    assert.throws(() => parseSchedule(text, 'UTC', now), /schedule|timezone|Unknown/i, text);
  }
  assert.throws(() => parseSchedule('daily 08:00', 'Not/AZone', now), /timezone/);
  assert.equal(validSchedule({ kind: 'weekly', days: [9], time: '08:00', tz: 'UTC' }), false);
  assert.equal(validSchedule({ kind: 'weekly', days: [1], time: '08:00', tz: 'UTC' }), true);
});

test('missed occurrences are counted, not replayed, and quiet windows cross midnight', () => {
  const daily = parseSchedule('daily 08:00', 'UTC', 0);
  assert.equal(missedBetween(daily, Date.parse('2026-11-01T09:00:00Z'), Date.parse('2026-11-04T09:00:00Z')), 3);
  assert.equal(missedBetween({ kind: 'interval', everyMs: 3_600_000 }, 0, 8 * 3_600_000), 8);
  const window = { from: '22:00', to: '07:00', tz: 'UTC' };
  assert.equal(quiet(Date.parse('2026-11-19T23:30:00Z'), window), true);
  assert.equal(quiet(Date.parse('2026-11-19T06:59:00Z'), window), true);
  assert.equal(quiet(Date.parse('2026-11-19T12:00:00Z'), window), false);
  assert.equal(iso(quietEnd(Date.parse('2026-11-19T23:30:00Z'), window)), '2026-11-20T07:00:00.000Z');
});
