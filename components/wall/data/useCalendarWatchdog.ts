import { useEffect, useRef } from 'react';
import type { WallCalendarFeed } from '@/types/schema';
import { WATCHDOG_CHECK_MS, calendarHealth, watchdogStep } from '@/utils/wall/wallCalendarHealth';

/**
 * Keeps a paired wall's calendar from going quietly out of date
 * (utils/wall/wallCalendarHealth.ts). Every few minutes it checks the feeds'
 * sync stamps; when they've stopped moving it re-attaches the listeners, then
 * asks the server for a sync, then waits before trying again. Feeds are read
 * through a ref so a new snapshot doesn't restart the timer.
 */
export function useCalendarWatchdog({
  calendarFeeds,
  relisten,
  syncNow,
  enabled,
}: {
  calendarFeeds: readonly WallCalendarFeed[];
  relisten: () => void;
  syncNow: () => Promise<unknown>;
  enabled: boolean;
}): void {
  const feedsRef = useRef(calendarFeeds);
  const relistenRef = useRef(relisten);
  const syncRef = useRef(syncNow);
  const last = useRef<{ relistenAt: number | null; syncAt: number | null }>({ relistenAt: null, syncAt: null });

  useEffect(() => {
    feedsRef.current = calendarFeeds;
    relistenRef.current = relisten;
    syncRef.current = syncNow;
  }, [calendarFeeds, relisten, syncNow]);

  useEffect(() => {
    if (!enabled) return undefined;
    const check = () => {
      const now = Date.now();
      const health = calendarHealth(feedsRef.current, now);
      // A recovered calendar starts the next episode fresh: listen again first.
      if (health.state !== 'silent') last.current = { relistenAt: null, syncAt: null };
      const step = watchdogStep(health, now, last.current);
      if (step === 'relisten') {
        last.current = { ...last.current, relistenAt: now };
        relistenRef.current();
      } else if (step === 'sync') {
        last.current = { ...last.current, syncAt: now };
        // Offline or rate-limited: the next round tries again.
        syncRef.current().catch(error => console.warn('[wall] calendar watchdog sync failed:', error));
      }
    };
    const id = window.setInterval(check, WATCHDOG_CHECK_MS);
    return () => window.clearInterval(id);
  }, [enabled]);
}
