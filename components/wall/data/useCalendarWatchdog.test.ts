import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { WallCalendarFeed } from '@/types/schema';
import { WATCHDOG_CHECK_MS, WATCHDOG_RETRY_MS } from '@/utils/wall/wallCalendarHealth';
import { useCalendarWatchdog } from './useCalendarWatchdog';

const START = Date.parse('2026-12-02T12:00:00Z');
const feedSyncedAt = (ms: number): WallCalendarFeed => ({
  id: 'f1', label: 'CrossBar', ownerKey: 'family', kind: 'ics', createdBy: 'u1', eventCount: 49, stale: false,
  lastSyncAt: new Date(ms).toISOString(), lastSuccessAt: new Date(ms).toISOString(),
});

describe('useCalendarWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => vi.useRealTimers());

  it('re-listens, then asks the server to sync, when the feeds stop syncing', () => {
    const relisten = vi.fn();
    const syncNow = vi.fn(() => Promise.resolve({ failed: 0 }));
    // Last synced two hours ago: the 15-minute job has stopped (or the wall stopped hearing it).
    renderHook(() => useCalendarWatchdog({ calendarFeeds: [feedSyncedAt(START - 2 * 3600_000)], relisten, syncNow, enabled: true }));
    vi.advanceTimersByTime(WATCHDOG_CHECK_MS);
    expect(relisten).toHaveBeenCalledTimes(1);
    expect(syncNow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(WATCHDOG_CHECK_MS);
    expect(syncNow).toHaveBeenCalledTimes(1);
    // Then it waits a round before trying again.
    vi.advanceTimersByTime(WATCHDOG_RETRY_MS - WATCHDOG_CHECK_MS);
    expect(relisten).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(WATCHDOG_CHECK_MS);
    expect(relisten).toHaveBeenCalledTimes(2);
  });

  it('does nothing while the feeds keep syncing', () => {
    const relisten = vi.fn();
    const syncNow = vi.fn(() => Promise.resolve({ failed: 0 }));
    const { rerender } = renderHook(({ feeds }) => useCalendarWatchdog({ calendarFeeds: feeds, relisten, syncNow, enabled: true }), {
      initialProps: { feeds: [feedSyncedAt(START)] },
    });
    for (let i = 1; i <= 12; i++) {
      vi.advanceTimersByTime(WATCHDOG_CHECK_MS);
      if (i % 3 === 0) rerender({ feeds: [feedSyncedAt(Date.now())] });
    }
    expect(relisten).not.toHaveBeenCalled();
    expect(syncNow).not.toHaveBeenCalled();
  });

  it('starts a later episode with a relisten, not a sync, after the calendar recovered', () => {
    const relisten = vi.fn();
    const syncNow = vi.fn(() => Promise.resolve({ failed: 0 }));
    const { rerender } = renderHook(({ feeds }) => useCalendarWatchdog({ calendarFeeds: feeds, relisten, syncNow, enabled: true }), {
      initialProps: { feeds: [feedSyncedAt(START - 3600_000)] },
    });
    vi.advanceTimersByTime(WATCHDOG_CHECK_MS);
    expect(relisten).toHaveBeenCalledTimes(1);
    // The relisten worked: fresh stamps arrive and keep arriving.
    rerender({ feeds: [feedSyncedAt(Date.now())] });
    vi.advanceTimersByTime(WATCHDOG_CHECK_MS);
    // Hours later the calendar goes silent again.
    vi.setSystemTime(Date.now() + 3 * 3600_000);
    vi.advanceTimersByTime(WATCHDOG_CHECK_MS);
    expect(relisten).toHaveBeenCalledTimes(2);
    expect(syncNow).not.toHaveBeenCalled();
  });

  it('survives a sync that fails', async () => {
    const syncNow = vi.fn(() => Promise.reject(new Error('resource-exhausted')));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderHook(() => useCalendarWatchdog({ calendarFeeds: [feedSyncedAt(START - 3600_000)], relisten: vi.fn(), syncNow, enabled: true }));
    vi.advanceTimersByTime(WATCHDOG_CHECK_MS * 2);
    await Promise.resolve();
    expect(syncNow).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
