/**
 * Is the wall's calendar still updating? (docs/DECISIONS.md "Wall calendar
 * watchdog").
 *
 * The server re-syncs every ICS feed every 15 minutes and stamps the feed's
 * `lastSyncAt` on every run, changed or not, failed or not. That stamp is
 * the wall's heartbeat for its calendar: when the newest one the wall can
 * see stops moving, either the server stopped syncing or the wall stopped
 * hearing it, and the wall can't tell which from here. Both are fixed the
 * same way: listen again, then ask the server for a sync. When a feed syncs
 * but fails, its own `lastSuccessAt` stops moving instead.
 *
 * Pure, so the wall's watchdog (components/wall/data/useCalendarWatchdog.ts)
 * and the rail's mark agree on one answer.
 */
import type { WallCalendarFeed } from '@/types/schema';

/** Three missed 15-minute runs. */
export const CALENDAR_SILENT_MS = 45 * 60 * 1000;
/** A feed that has failed this long gets the mark (a blip doesn't). */
export const FEED_FAILING_MS = 2 * 60 * 60 * 1000;

export type CalendarHealth =
  | { state: 'ok' }
  /** No sync seen for CALENDAR_SILENT_MS: the server stopped, or the wall stopped hearing it. */
  | { state: 'silent'; since: string }
  /** Syncs run but this feed keeps failing. */
  | { state: 'failing'; label: string; since: string; error: string | null };

const ms = (iso: string | undefined): number => (iso ? Date.parse(iso) : NaN);

export function calendarHealth(feeds: readonly WallCalendarFeed[], nowMs: number): CalendarHealth {
  // Holidays are computed, not fetched; they say nothing about the feeds.
  const ics = feeds.filter(f => f.kind === 'ics');
  if (ics.length === 0) return { state: 'ok' };

  let newest = NaN;
  let newestIso = '';
  for (const f of ics) {
    const t = ms(f.lastSyncAt ?? f.createdAt);
    if (Number.isFinite(t) && !(t <= newest)) {
      newest = t;
      newestIso = f.lastSyncAt ?? f.createdAt ?? '';
    }
  }
  if (Number.isFinite(newest) && nowMs - newest > CALENDAR_SILENT_MS) return { state: 'silent', since: newestIso };

  for (const f of ics) {
    const sinceIso = f.lastSuccessAt ?? f.createdAt;
    const since = ms(sinceIso);
    const failing = f.stale || (!!f.lastError && Number.isFinite(since) && nowMs - since > FEED_FAILING_MS);
    if (failing && sinceIso) return { state: 'failing', label: f.label, since: sinceIso, error: f.lastError ?? null };
  }
  return { state: 'ok' };
}

export type WatchdogStep = 'none' | 'relisten' | 'sync';

/** How often the watchdog looks. */
export const WATCHDOG_CHECK_MS = 5 * 60 * 1000;
/** A full round (listen again, then sync) runs at most this often. */
export const WATCHDOG_RETRY_MS = 15 * 60 * 1000;

/**
 * What the watchdog does about a silent calendar. First it re-attaches the
 * listeners (the wall may have stopped hearing a server that's fine); if the
 * calendar is still silent at the next check, it asks the server to sync.
 * Then it waits WATCHDOG_RETRY_MS before starting over, so a server that is
 * truly down costs one callable every 15 minutes, not a loop.
 */
export function watchdogStep(
  health: CalendarHealth,
  nowMs: number,
  last: { relistenAt: number | null; syncAt: number | null }
): WatchdogStep {
  if (health.state !== 'silent') return 'none';
  if (last.relistenAt === null) return 'relisten';
  if (last.syncAt === null || last.syncAt < last.relistenAt) {
    return nowMs - last.relistenAt >= WATCHDOG_CHECK_MS ? 'sync' : 'none';
  }
  return nowMs - last.syncAt >= WATCHDOG_RETRY_MS ? 'relisten' : 'none';
}

/** "3:05 pm" today, "Tue 3:05 pm" this week, "Nov 28" before that. */
export function sinceText(iso: string, nowMs: number, timeZone?: string): string {
  const at = new Date(iso);
  const zone = timeZone ? { timeZone } : {};
  const day = (d: Date) => d.toLocaleDateString('en-US', { ...zone, year: 'numeric', month: 'numeric', day: 'numeric' });
  const time = at.toLocaleTimeString('en-US', { ...zone, hour: 'numeric', minute: '2-digit' }).replace(/\s?([AP])M$/, (_m, p: string) => ` ${p.toLowerCase()}m`);
  if (day(at) === day(new Date(nowMs))) return time;
  if (nowMs - at.getTime() < 6 * 24 * 60 * 60 * 1000) return `${at.toLocaleDateString('en-US', { ...zone, weekday: 'short' })} ${time}`;
  return at.toLocaleDateString('en-US', { ...zone, month: 'short', day: 'numeric' });
}

/** The note behind the rail's mark, or null when the calendar is fine. */
export function calendarIssueText(health: CalendarHealth, nowMs: number, timeZone?: string): string | null {
  if (health.state === 'ok') return null;
  const since = sinceText(health.since, nowMs, timeZone);
  if (health.state === 'silent') return `Last calendar update: ${since}`;
  return `${health.label} last updated ${since}${health.error ? ` · ${health.error}` : ''}`;
}
