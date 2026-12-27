/**
 * The "this device is a wall display" flag (docs/plans/wall-display-kiosk.md
 * §4.2). Set when someone starts pairing from the login screen, cleared on
 * unpair. While set, a signed-out launch goes to the pairing screen instead
 * of Google sign-in, and the service-worker update prompt stays silent.
 * The same key is read by the inline script in index.html — keep in sync.
 */
export const WALL_DEVICE_KEY = 'LB_WALL_DEVICE';

export function isWallDevice(): boolean {
  try {
    return localStorage.getItem(WALL_DEVICE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setWallDevice(on: boolean): void {
  try {
    if (on) localStorage.setItem(WALL_DEVICE_KEY, '1');
    else {
      localStorage.removeItem(WALL_DEVICE_KEY);
      localStorage.removeItem(WALL_DISPLAY_CLAIMS_KEY);
    }
  } catch {
    // Storage blocked: pairing still works, the flag just won't persist.
  }
}

/** Display uids are `display_{did}` (functions/src/wall/pairingLogic.ts). */
export const DISPLAY_UID_PREFIX = 'display_';

export interface DisplayClaims {
  hid: string;
  did: string;
}

/** Reads the display claims off an ID token's claims, or null for a normal user. */
export function parseDisplayClaims(claims: Record<string, unknown>): DisplayClaims | null {
  if (claims['display'] !== true) return null;
  const hid = claims['hid'];
  const did = claims['did'];
  if (typeof hid !== 'string' || !hid || typeof did !== 'string' || !did) return null;
  return { hid, did };
}

/**
 * The last display claims this device read from a fresh ID token. Reading
 * claims needs an unexpired ID token, and refreshing one needs the network,
 * so a wall that wakes up offline (power cut, Wi-Fi down, iPad restarted)
 * can't read them. Without this it used to sign itself out, and the only way
 * back was a new pairing code. These are only used to pick which screen to
 * show: firestore.rules still check the real token on every read.
 */
export const WALL_DISPLAY_CLAIMS_KEY = 'LB_WALL_DISPLAY_CLAIMS';

export function rememberDisplayClaims(uid: string, claims: DisplayClaims): void {
  try {
    localStorage.setItem(WALL_DISPLAY_CLAIMS_KEY, JSON.stringify({ uid, hid: claims.hid, did: claims.did }));
  } catch {
    // Storage blocked: an offline start just waits for the network instead.
  }
}

/** The remembered claims, only if they belong to this uid. */
export function rememberedDisplayClaims(uid: string): DisplayClaims | null {
  try {
    const raw = localStorage.getItem(WALL_DISPLAY_CLAIMS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { uid: storedUid, hid, did } = parsed as Record<string, unknown>;
    if (storedUid !== uid || uid !== `${DISPLAY_UID_PREFIX}${String(did)}`) return null;
    return parseDisplayClaims({ display: true, hid, did });
  } catch {
    return null;
  }
}

export function forgetDisplayClaims(): void {
  try {
    localStorage.removeItem(WALL_DISPLAY_CLAIMS_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Firebase Auth's code for "couldn't reach the server". */
export function isNetworkError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'auth/network-request-failed'
  );
}
