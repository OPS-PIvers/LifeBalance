// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  forgetDisplayClaims,
  isNetworkError,
  isWallDevice,
  parseDisplayClaims,
  rememberDisplayClaims,
  rememberedDisplayClaims,
  setWallDevice,
} from './wallDevice';

describe('wall device flag', () => {
  afterEach(() => localStorage.clear());

  it('round-trips', () => {
    expect(isWallDevice()).toBe(false);
    setWallDevice(true);
    expect(isWallDevice()).toBe(true);
    setWallDevice(false);
    expect(isWallDevice()).toBe(false);
  });
});

describe('parseDisplayClaims', () => {
  it('accepts only complete display claims', () => {
    expect(parseDisplayClaims({ display: true, hid: 'H1', did: 'd1' })).toEqual({ hid: 'H1', did: 'd1' });
    expect(parseDisplayClaims({ display: 'true', hid: 'H1', did: 'd1' })).toBeNull();
    expect(parseDisplayClaims({ display: true, hid: 'H1' })).toBeNull();
    expect(parseDisplayClaims({ email: 'a@b.c' })).toBeNull();
  });
});

describe('remembered display claims', () => {
  afterEach(() => localStorage.clear());

  it('returns them only for the uid they were read for', () => {
    rememberDisplayClaims('display_d1', { hid: 'H1', did: 'd1' });
    expect(rememberedDisplayClaims('display_d1')).toEqual({ hid: 'H1', did: 'd1' });
    expect(rememberedDisplayClaims('display_d2')).toBeNull();
  });

  it('rejects a stored did that does not match the uid', () => {
    localStorage.setItem('LB_WALL_DISPLAY_CLAIMS', JSON.stringify({ uid: 'display_d1', hid: 'H1', did: 'd9' }));
    expect(rememberedDisplayClaims('display_d1')).toBeNull();
    localStorage.setItem('LB_WALL_DISPLAY_CLAIMS', 'not json');
    expect(rememberedDisplayClaims('display_d1')).toBeNull();
  });

  it('is cleared by forgetting and by unpairing', () => {
    rememberDisplayClaims('display_d1', { hid: 'H1', did: 'd1' });
    forgetDisplayClaims();
    expect(rememberedDisplayClaims('display_d1')).toBeNull();
    rememberDisplayClaims('display_d1', { hid: 'H1', did: 'd1' });
    setWallDevice(true);
    setWallDevice(false);
    expect(rememberedDisplayClaims('display_d1')).toBeNull();
  });
});

describe('isNetworkError', () => {
  it('matches only Firebase Auth network failures', () => {
    expect(isNetworkError({ code: 'auth/network-request-failed' })).toBe(true);
    expect(isNetworkError({ code: 'auth/user-token-expired' })).toBe(false);
    expect(isNetworkError(new Error('x'))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });
});
