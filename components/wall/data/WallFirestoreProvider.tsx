import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Timestamp, addDoc, collection, doc, onSnapshot, query, updateDoc, where, type Unsubscribe } from 'firebase/firestore';
import { db } from '@/firebase.config';
import { parseISO } from 'date-fns';
import { useAuth } from '@/contexts/AuthContext';
import { useLocalToday } from '@/hooks/useLocalToday';
import { useTodoAutoReschedule } from '@/hooks/useTodoAutoReschedule';
import { attachShoppingListeners } from '@/contexts/household/listeners/shoppingListeners';
import { attachTodoListeners } from '@/contexts/household/listeners/todoListeners';
import { attachMealListeners } from '@/contexts/household/listeners/mealListeners';
import { mergeById } from '@/contexts/household/selectors';
import {
  makeClearPurchasedShoppingItems,
  makeShoppingListMutations,
  makeToggleShoppingItemPurchased,
} from '@/contexts/household/mutations/shoppingMutations';
import {
  makeAddToDo,
  makeCompleteToDo,
  makeTodoCrudMutations,
  makeToggleTodoSubtask,
  makeUncompleteToDo,
  type MutationActor,
  type TodoCompletionOptions,
} from '@/contexts/household/mutations/todoMutations';
import {
  householdMemberConverter,
  wallCalendarFeedConverter,
  wallDisplayConverter,
  wallEventConverter,
  wallSettingsConverter,
  wallTravelConverter,
} from '@/utils/firestoreConverters';
import { DEFAULT_WALL_SETTINGS, effectiveLayout } from '@/utils/wall/wallSettings';
import { readWakeFile } from './wakeFile';
import { missExpiry } from '@/utils/wall/wallVoiceMiss';
import type {
  GroceryCatalogItem,
  HouseholdMember,
  Meal,
  MealPlanItem,
  ShoppingItem,
  Store,
  ToDo,
  WallCalendarFeed,
  WallDisplay,
  WallEvent,
  WallLayout,
  WallSettings,
  WallTravel,
} from '@/types/schema';
import { syncWallCalendarsNow, synthesizeWallSpeech } from '@/components/wall/wallCalendarService';
import { WallDataContext, type WallData, type WallDataActions } from './wallData';
import { wallEventWindow, wallMealPlanWindow } from './wallWindows';
import { useCalendarWatchdog } from './useCalendarWatchdog';

const LISTENER_RETRY_MS = 60_000;
const LISTENERS = ['household', 'members', 'display', 'settings', 'events', 'shopping', 'todos', 'mealPlan'] as const;
type ListenerKey = (typeof LISTENERS)[number];

interface WallFirestoreProviderProps {
  /** Called when this display is revoked or loses access. */
  onRevoked: () => void;
  children: React.ReactNode;
}

/**
 * Wall data for a paired display (docs/plans/wall-display-kiosk.md §4.3).
 * Attaches ONLY the listeners firestore.rules grant a display. It must never
 * mount FirebaseHouseholdProvider, whose finance/recap/notification
 * listeners the display can't read.
 */
const WallFirestoreProvider: React.FC<WallFirestoreProviderProps> = ({ onRevoked, children }) => {
  const { householdId, displayId, user } = useAuth();
  // The wall runs for weeks without a reload, so every dated window moves
  // with the day: the listeners re-attach once, just after local midnight.
  const localToday = useLocalToday();
  const [householdName, setHouseholdName] = useState('');
  const [kidModePinHash, setKidModePinHash] = useState<string | undefined>(undefined);
  const [stores, setStores] = useState<Store[]>([]);
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [display, setDisplay] = useState<WallDisplay | null>(null);
  const [settings, setSettings] = useState<WallSettings>(DEFAULT_WALL_SETTINGS);
  const [wallEvents, setWallEvents] = useState<WallEvent[]>([]);
  const [calendarFeeds, setCalendarFeeds] = useState<WallCalendarFeed[]>([]);
  const [travel, setTravel] = useState<WallTravel[]>([]);
  const [shoppingList, setShoppingList] = useState<ShoppingItem[]>([]);
  const [groceryCatalog, setGroceryCatalog] = useState<GroceryCatalogItem[]>([]);
  const [activeTodos, setActiveTodos] = useState<ToDo[]>([]);
  const [completedTodos, setCompletedTodos] = useState<ToDo[]>([]);
  const [meals, setMeals] = useState<Meal[]>([]);
  const [mealPlan, setMealPlan] = useState<MealPlanItem[]>([]);
  const [delivered, setDelivered] = useState<ReadonlySet<ListenerKey>>(new Set());
  // Bumped to re-attach every listener: after a listener error, and by the
  // calendar watchdog when the calendar stops updating (useCalendarWatchdog).
  const [listenRound, setListenRound] = useState(0);
  const relisten = useCallback(() => setListenRound(n => n + 1), []);
  const onRevokedRef = useRef(onRevoked);

  useEffect(() => {
    onRevokedRef.current = onRevoked;
  }, [onRevoked]);

  useEffect(() => {
    if (!householdId || !displayId) return undefined;
    const mark = (key: ListenerKey) =>
      setDelivered(prev => (prev.has(key) ? prev : new Set(prev).add(key)));
    // Only the display's OWN doc decides "revoked": rules deny reading it
    // once its status isn't 'active'. Other listeners just log, so a
    // transient error elsewhere can't unpair the wall.
    // A Firestore listener that errors is dead for good. The wall runs for
    // weeks, so it listens again a minute later rather than showing that
    // listener's last snapshot until midnight.
    let retry: number | undefined;
    const retryLater = () => {
      if (retry === undefined) retry = window.setTimeout(() => setListenRound(n => n + 1), LISTENER_RETRY_MS);
    };
    const revokedIfDenied = (error: { code?: string }) => {
      if (error.code === 'permission-denied') {
        onRevokedRef.current();
        return;
      }
      console.error('[wall] display listener failed:', error);
      retryLater();
    };
    const logError = (name: string) => (error: unknown) => {
      console.error(`[wall] ${name} listener failed:`, error);
      retryLater();
    };
    const base = `households/${householdId}`;
    const today = parseISO(localToday);
    const events = wallEventWindow(today);
    const unsubs: Unsubscribe[] = [];

    unsubs.push(
      onSnapshot(
        doc(db, base),
        snap => {
          const data = snap.data() ?? {};
          setHouseholdName(typeof data['name'] === 'string' ? data['name'] : '');
          setKidModePinHash(typeof data['kidModePinHash'] === 'string' ? data['kidModePinHash'] : undefined);
          setStores(Array.isArray(data['stores']) ? (data['stores'] as Store[]) : []);
          mark('household');
        },
        logError('household')
      ),
      onSnapshot(
        doc(db, `${base}/displays/${displayId}`).withConverter(wallDisplayConverter),
        snap => {
          const value = snap.data() ?? null;
          if (!value || value.status !== 'active') {
            // Only the server can say we're revoked: an offline cold start
            // reads a possibly-empty cache, which must not unpair the wall.
            if (!snap.metadata.fromCache) onRevokedRef.current();
            return;
          }
          setDisplay(value);
          mark('display');
        },
        revokedIfDenied
      ),
      onSnapshot(
        collection(db, `${base}/members`).withConverter(householdMemberConverter),
        snap => {
          setMembers(snap.docs.map(d => d.data()));
          mark('members');
        },
        logError('members')
      ),
      onSnapshot(
        doc(db, `${base}/wallSettings/config`).withConverter(wallSettingsConverter),
        snap => {
          setSettings(snap.data() ?? DEFAULT_WALL_SETTINGS);
          mark('settings');
        },
        logError('wallSettings')
      ),
      onSnapshot(
        query(
          collection(db, `${base}/wallEvents`).withConverter(wallEventConverter),
          where('date', '>=', events.start),
          where('date', '<=', events.end)
        ),
        snap => {
          setWallEvents(snap.docs.map(d => d.data()));
          mark('events');
        },
        logError('wallEvents')
      ),
      // Alerts only: neither gates `ready`, so the wall never waits on them.
      onSnapshot(
        collection(db, `${base}/calendarFeeds`).withConverter(wallCalendarFeedConverter),
        snap => setCalendarFeeds(snap.docs.map(d => d.data())),
        logError('calendarFeeds')
      ),
      onSnapshot(
        collection(db, `${base}/wallTravel`).withConverter(wallTravelConverter),
        snap => setTravel(snap.docs.map(d => d.data())),
        logError('wallTravel')
      ),
      ...attachShoppingListeners({
        db,
        householdId,
        setShoppingList: items => {
          setShoppingList(items);
          mark('shopping');
        },
        setGroceryCatalogWindow: setGroceryCatalog,
      }),
      ...attachTodoListeners({
        db,
        householdId,
        completedTodoWindowStartRef: { current: null },
        setActiveTodos: todos => {
          setActiveTodos(todos);
          mark('todos');
        },
        setCompletedTodos,
      }),
      ...attachMealListeners({
        db,
        householdId,
        mealPlanRange: wallMealPlanWindow(today),
        setMealsWindow: setMeals,
        setMealPlanWindow: items => {
          setMealPlan(items);
          mark('mealPlan');
        },
      })
    );
    return () => {
      window.clearTimeout(retry);
      unsubs.forEach(u => u());
    };
  }, [householdId, displayId, localToday, listenRound]);

  // Same visibility split as FirebaseHouseholdProvider: held-for-review and
  // saved-for-later items never show on the wall. Actions keep the raw lists.
  const todos = useMemo(
    () => mergeById(activeTodos, completedTodos).filter(t => t.needsReview !== true && t.savedForLater !== true),
    [activeTodos, completedTodos]
  );
  // A missed repeating chore rolls to its next date (ToDo.resetWhenExpired, on
  // by default). The phone app runs this too, but the wall is the one screen
  // that is always on, so it does the roll itself rather than showing "Monday
  // chores" as Overdue until someone happens to open the app. Two devices
  // rolling the same chore write the same date, so they can't disagree.
  const updateToDo = useCallback(
    (id: string, updates: Partial<ToDo>) => makeTodoCrudMutations({ db, householdId }).updateToDo(id, updates),
    [householdId]
  );
  useTodoAutoReschedule({ householdId, todos, updateToDo });

  const visibleShopping = useMemo(
    () => shoppingList.filter(item => item.needsReview !== true && item.savedForLater !== true),
    [shoppingList]
  );

  // Writes are attributed to the display by name ("Kitchen iPad completed …").
  const actor = useMemo<MutationActor | null>(
    () => (user ? { uid: user.uid, displayName: display?.name ?? 'Wall display' } : null),
    [user, display?.name]
  );

  // The factories read members (kid points credit) through a ref-shaped box;
  // the callbacks rebuild it from current state when members change.
  const completeToDo = useCallback(async (id: string) => {
    await makeCompleteToDo({ db, householdId, membersRef: { current: members }, user: actor }).completeToDo(id);
  }, [householdId, actor, members]);
  const uncompleteToDo = useCallback(async (id: string, options?: TodoCompletionOptions) => {
    await makeUncompleteToDo({ db, householdId, membersRef: { current: members }, user: actor }).uncompleteToDo(id, options);
  }, [householdId, actor, members]);
  const toggleTodoSubtask = useCallback(
    (todoId: string, subtaskId: string) =>
      makeToggleTodoSubtask({ db, householdId, membersRef: { current: members }, user: actor }).toggleTodoSubtask(todoId, subtaskId),
    [householdId, actor, members]
  );

  const actions = useMemo<WallDataActions>(() => {
    const shopping = makeShoppingListMutations({ db, householdId });
    const { toggleShoppingItemPurchased } = makeToggleShoppingItemPurchased({ db, householdId, shoppingList, groceryCatalog });
    const { clearPurchasedShoppingItems } = makeClearPurchasedShoppingItems({ db, householdId, shoppingList });
    const { addToDo } = makeAddToDo({ db, householdId, user: actor });
    const { deleteToDo } = makeTodoCrudMutations({ db, householdId });
    return {
      addShoppingItem: item => shopping.addShoppingItem(item),
      toggleShoppingItemPurchased,
      deleteShoppingItem: shopping.deleteShoppingItem,
      clearPurchasedShoppingItems,
      addToDo,
      completeToDo,
      uncompleteToDo,
      toggleTodoSubtask,
      deleteToDo,
      setLayout: async (layout: WallLayout) => {
        if (!householdId || !displayId) return;
        await updateDoc(doc(db, `households/${householdId}/displays/${displayId}`), { layout });
      },
      syncCalendarsNow: () => syncWallCalendarsNow(householdId ?? ''),
      synthesizeSpeech: text => synthesizeWallSpeech(householdId ?? '', text),
      loadWakeFile: file => readWakeFile(db, householdId ?? '', file),
      logVoiceMiss: async miss => {
        if (!householdId || !displayId) return;
        await addDoc(collection(db, `households/${householdId}/voiceMisses`), {
          ...miss,
          displayId,
          expireAt: Timestamp.fromMillis(missExpiry(miss.at)),
        });
      },
    };
  }, [householdId, displayId, actor, shoppingList, groceryCatalog, completeToDo, uncompleteToDo, toggleTodoSubtask]);

  const value = useMemo<WallData | null>(() => {
    if (!householdId) return null;
    return {
      householdId,
      householdName,
      ...(kidModePinHash ? { kidModePinHash } : {}),
      isDisplay: true,
      displayId,
      display,
      members,
      stores,
      wallEvents,
      calendarFeeds,
      travel,
      todos,
      shoppingList: visibleShopping,
      groceryCatalog,
      meals,
      mealPlan,
      settings,
      layout: effectiveLayout(display?.layout, settings),
      ready: LISTENERS.every(key => delivered.has(key)),
      actions,
    };
  }, [householdId, householdName, kidModePinHash, displayId, display, members, stores, wallEvents, calendarFeeds, travel, todos, visibleShopping, groceryCatalog, meals, mealPlan, settings, delivered, actions]);

  useCalendarWatchdog({
    calendarFeeds,
    relisten,
    syncNow: actions.syncCalendarsNow,
    enabled: !!householdId && !!displayId,
  });

  if (!value) return null;
  return <WallDataContext.Provider value={value}>{children}</WallDataContext.Provider>;
};

export default WallFirestoreProvider;
