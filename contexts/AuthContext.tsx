import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { auth, db } from '@/firebase.config';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { getUserHousehold } from '@/services/householdService';
import { signOut as authServiceSignOut, completeRedirectSignIn } from '@/services/authService';
import { getOpenSignup } from '@/services/appConfig';
import toast from 'react-hot-toast';
import {
  DISPLAY_UID_PREFIX,
  type DisplayClaims,
  isNetworkError,
  parseDisplayClaims,
  rememberDisplayClaims,
  rememberedDisplayClaims,
} from '@/utils/wall/wallDevice';

/** How often a wall that started offline, with nothing remembered, tries again. */
const DISPLAY_CLAIMS_RETRY_MS = 30_000;

/**
 * Resolves a display user's claims. Reading them needs a fresh ID token,
 * which needs the network once the hour-long token has expired, so a wall
 * that starts offline can't. It must NOT be signed out for that: its refresh
 * token is still good, and signing out throws the pairing away. Offline it
 * uses the claims it remembered last time, or, with none, waits for the
 * network and tries again. Returns null only for claims that were actually
 * read and aren't a display's (or a non-network failure), and 'stale' when
 * the signed-in user changed while it waited.
 */
async function readDisplayClaims(user: User): Promise<DisplayClaims | null | 'stale'> {
  for (;;) {
    try {
      const { claims } = await user.getIdTokenResult();
      const display = parseDisplayClaims(claims);
      if (display) rememberDisplayClaims(user.uid, display);
      return display;
    } catch (error) {
      if (!isNetworkError(error)) {
        console.error('Reading display claims failed:', error);
        return null;
      }
      const remembered = rememberedDisplayClaims(user.uid);
      if (remembered) return remembered;
      await new Promise<void>((resolve) => {
        const done = () => {
          window.clearTimeout(timer);
          window.removeEventListener('online', done);
          resolve();
        };
        const timer = window.setTimeout(done, DISPLAY_CLAIMS_RETRY_MS);
        window.addEventListener('online', done);
      });
      if (auth.currentUser?.uid !== user.uid) return 'stale';
    }
  }
}

interface AuthContextType {
  user: User | null;
  currentUser: User | null; // Alias for user
  householdId: string | null;
  loading: boolean;
  signOut: () => Promise<void>;
  logout: () => Promise<void>; // Alias for signOut
  setHouseholdId: (id: string) => void;
  // Email of the account that was just denied by the Private Alpha guard,
  // so the login screen can prompt the user to try a different account.
  accessDeniedEmail: string | null;
  clearAccessError: () => void;
  /**
   * True when signed in as a paired wall display (custom token, claims
   * {display, hid, did}). A display is not a household member: the app
   * renders only the wall for it (docs/plans/wall-display-kiosk.md §4.2).
   */
  isDisplay: boolean;
  displayId: string | null;
}

// eslint-disable-next-line react-refresh/only-export-components
export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [householdId, setHouseholdIdState] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessDeniedEmail, setAccessDeniedEmail] = useState<string | null>(null);
  const [displayId, setDisplayId] = useState<string | null>(null);

  useEffect(() => {
    // Complete a pending redirect sign-in (PWA / popup-blocked flow). The user
    // arrives via onAuthStateChanged below; this call only surfaces errors that
    // the redirect flow would otherwise drop silently.
    completeRedirectSignIn().catch((error) => {
      console.error('Redirect sign-in failed:', error);
      toast.error('Sign-in failed. Please try again.');
    });

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setDisplayId(null);

      // Wall display: its household comes from its token claims, and it has
      // no email, so it must skip both the household lookup (it has no member
      // doc) and the Private Alpha guard (which would sign it out). The uid
      // prefix only decides whether to look; the claims are the authority.
      if (firebaseUser?.uid.startsWith(DISPLAY_UID_PREFIX)) {
        const result = await readDisplayClaims(firebaseUser);
        if (auth.currentUser?.uid !== firebaseUser.uid || result === 'stale') return;
        if (result) {
          setDisplayId(result.did);
          setHouseholdIdState(result.hid);
          setAccessDeniedEmail(null);
          setLoading(false);
          return;
        }
        // A display-shaped uid without valid claims (revoked and deleted, or
        // tampered): sign it out rather than treat it as a person.
        await authServiceSignOut();
        setUser(null);
        setHouseholdIdState(null);
        setLoading(false);
        return;
      }

      if (firebaseUser) {
        // Resolve the user's household first. Membership is also used as an
        // authorization signal by the Private Alpha guard below: existing
        // household members must never be locked out by the beta allowlist.
        let hid: string | null = null;
        let householdLookupFailed = false;
        try {
          hid = await getUserHousehold(firebaseUser.uid);
        } catch (error) {
          console.error('Error fetching household:', error);
          householdLookupFailed = true;
        }

        // Bail out if the session changed while we awaited (e.g. sign-out or
        // account switch). A newer onAuthStateChanged invocation owns the
        // current state, so applying ours would clobber it with stale data.
        if (auth.currentUser?.uid !== firebaseUser.uid) return;

        // If household resolution errored (e.g. transient Firestore failure) we
        // genuinely don't know whether this user is a member. Don't fall through
        // to the beta allowlist — that would misclassify an existing member as a
        // brand-new user and could lock them out (or, in dev, drop them on the
        // setup page where they might create a duplicate household). Fail the
        // attempt and let them retry.
        if (householdLookupFailed) {
          await authServiceSignOut();
          setUser(null);
          setHouseholdIdState(null);
          setLoading(false);
          toast.error("Couldn't verify your account. Please try again.");
          return;
        }

        // --- Private Alpha Guard ---
        const adminUid = import.meta.env.VITE_ADMIN_UID;
        // Only enforce check if admin UID is set (production/staging)
        // If VITE_ADMIN_UID is not set (dev), we skip this check to avoid locking out developers
        // Members of an existing household are always allowed (e.g. a household
        // owner invited them), so the beta allowlist only gates brand-new users.
        if (adminUid && firebaseUser.uid !== adminUid && !hid) {
          try {
            // Feature flag (Firestore `app_config/global.openSignup`): when ON,
            // signup is open to any Google user and the beta_testers allowlist is
            // skipped. It defaults to false (fail-closed for access), so absent
            // the flag this is byte-identical to the Private Alpha behavior. A
            // human flips it from the Firestore console — no deploy needed.
            const openSignup = await getOpenSignup();

            // Re-verify the session after the async config read (mirrors the
            // re-check below) so we don't act on a stale account switch.
            if (auth.currentUser?.uid !== firebaseUser.uid) return;

            if (!openSignup) {
              const testersRef = collection(db, 'beta_testers');
              const q = query(testersRef, where('email', '==', firebaseUser.email));
              const snapshot = await getDocs(q);

              // Re-verify the session after the async beta lookup.
              if (auth.currentUser?.uid !== firebaseUser.uid) return;

              let isAuthorized = false;
              if (!snapshot.empty) {
                const testerData = snapshot.docs[0]!.data(); // non-empty checked above
                if (testerData.status === 'active') {
                  isAuthorized = true;
                }
              }

              if (!isAuthorized) {
                console.warn(`User ${firebaseUser.email} denied access (Private Alpha)`);
                await authServiceSignOut();
                setUser(null);
                setHouseholdIdState(null);
                setAccessDeniedEmail(firebaseUser.email);
                setLoading(false);
                return;
              }
            }
          } catch (error) {
            console.error("Beta verification failed:", error);
            // Fail closed for security
            await authServiceSignOut();
            setUser(null);
            setHouseholdIdState(null);
            setLoading(false);
            toast.error("Verification failed. Please try again.");
            return;
          }
        }
        // ---------------------------

        setAccessDeniedEmail(null);
        setHouseholdIdState(hid);
      } else {
        setHouseholdIdState(null);
      }

      setLoading(false);
    });

    return unsubscribe;
  }, []);

  const signOut = async () => {
    await authServiceSignOut();
    setHouseholdIdState(null);
  };

  const setHouseholdId = (id: string) => {
    setHouseholdIdState(id);
  };

  const clearAccessError = () => {
    setAccessDeniedEmail(null);
  };

  return (
    <AuthContext.Provider value={{
      user,
      currentUser: user, // Provide alias
      householdId,
      loading,
      signOut,
      logout: signOut, // Provide alias
      setHouseholdId,
      accessDeniedEmail,
      clearAccessError,
      isDisplay: displayId !== null,
      displayId,
    }}>
      {children}
    </AuthContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};
