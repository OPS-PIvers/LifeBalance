import { describe, expect, it } from 'vitest';
import type { WallCalendarFeed } from '@/types/schema';
import { CALENDAR_SILENT_MS, WATCHDOG_CHECK_MS, WATCHDOG_RETRY_MS, calendarHealth, calendarIssueText, sinceText, watchdogStep } from './wallCalendarHealth';

const NOW = Date.parse('2026-12-02T12:00:00Z'); // 6:00 am in Chicago
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const feed = (over: Partial<WallCalendarFeed> = {}): WallCalendarFeed => ({
  id: 'f1',
  label: 'CrossBar',
  ownerKey: 'family',
  kind: 'ics',
  createdBy: 'u1',
  createdAt: ago(60 * 24 * 30),
  eventCount: 49,
  stale: false,
  lastSyncAt: ago(5),
  lastSuccessAt: ago(5),
  ...over,
});
const holidays = feed({ id: 'holidays', label: 'US holidays', kind: 'holidays', lastSyncAt: ago(60 * 24 * 3) });

describe('calendarHealth', () => {
  it('is ok while the server keeps syncing', () => {
    expect(calendarHealth([feed(), holidays], NOW)).toEqual({ state: 'ok' });
    expect(calendarHealth([], NOW)).toEqual({ state: 'ok' });
  });

  it('goes silent when no feed has synced for three missed runs', () => {
    expect(calendarHealth([feed({ lastSyncAt: ago(44) })], NOW).state).toBe('ok');
    expect(calendarHealth([feed({ lastSyncAt: ago(46), lastSuccessAt: ago(46) })], NOW)).toEqual({ state: 'silent', since: ago(46) });
    // One feed still syncing means the server is running.
    expect(calendarHealth([feed({ lastSyncAt: ago(600) }), feed({ id: 'f2', lastSyncAt: ago(3) })], NOW).state).toBe('ok');
  });

  it('ignores the computed holidays feed', () => {
    expect(calendarHealth([holidays], NOW)).toEqual({ state: 'ok' });
  });

  it('names a feed that syncs but keeps failing, after a couple of hours', () => {
    expect(calendarHealth([feed({ lastError: 'The calendar server answered 503.', lastSuccessAt: ago(30) })], NOW).state).toBe('ok');
    expect(calendarHealth([feed({ lastError: 'The calendar server answered 503.', lastSuccessAt: ago(180) })], NOW)).toEqual({
      state: 'failing',
      label: 'CrossBar',
      since: ago(180),
      error: 'The calendar server answered 503.',
    });
    expect(calendarHealth([feed({ stale: true, lastSuccessAt: ago(60 * 26) })], NOW).state).toBe('failing');
  });
});

describe('watchdogStep', () => {
  const silent = { state: 'silent', since: ago(60) } as const;
  it('does nothing while the calendar is updating', () => {
    expect(watchdogStep({ state: 'ok' }, NOW, { relistenAt: null, syncAt: null })).toBe('none');
  });
  it('listens again first, then asks for a sync at the next check, then waits', () => {
    expect(watchdogStep(silent, NOW, { relistenAt: null, syncAt: null })).toBe('relisten');
    expect(watchdogStep(silent, NOW + 1000, { relistenAt: NOW, syncAt: null })).toBe('none');
    expect(watchdogStep(silent, NOW + WATCHDOG_CHECK_MS, { relistenAt: NOW, syncAt: null })).toBe('sync');
    const synced = { relistenAt: NOW, syncAt: NOW + WATCHDOG_CHECK_MS };
    expect(watchdogStep(silent, NOW + WATCHDOG_CHECK_MS * 2, synced)).toBe('none');
    expect(watchdogStep(silent, NOW + WATCHDOG_CHECK_MS + WATCHDOG_RETRY_MS, synced)).toBe('relisten');
  });
  it('leaves a failing feed to the server: syncing again would fail the same way', () => {
    expect(watchdogStep({ state: 'failing', label: 'x', since: ago(200), error: null }, NOW, { relistenAt: null, syncAt: null })).toBe('none');
  });
});

describe('calendarIssueText', () => {
  const tz = 'America/Chicago';
  it('says since when, in the household zone', () => {
    expect(sinceText('2026-12-02T09:05:00Z', NOW, tz)).toBe('3:05 am');
    expect(sinceText('2026-12-01T21:05:00Z', NOW, tz)).toBe('Tue 3:05 pm');
    expect(sinceText('2026-11-20T21:05:00Z', NOW, tz)).toBe('Nov 20');
  });
  it('is null when fine, and terse otherwise', () => {
    expect(calendarIssueText({ state: 'ok' }, NOW, tz)).toBeNull();
    expect(calendarIssueText({ state: 'silent', since: '2026-12-01T21:05:00Z' }, NOW, tz)).toBe(
      'Last calendar update: Tue 3:05 pm'
    );
    expect(calendarIssueText({ state: 'failing', label: 'CrossBar', since: '2026-12-01T21:05:00Z', error: 'The calendar server answered 503.' }, NOW, tz)).toBe(
      'CrossBar last updated Tue 3:05 pm · The calendar server answered 503.'
    );
  });
  it('treats the silence threshold as exclusive', () => {
    expect(calendarHealth([feed({ lastSyncAt: new Date(NOW - CALENDAR_SILENT_MS).toISOString() })], NOW).state).toBe('ok');
  });
});
