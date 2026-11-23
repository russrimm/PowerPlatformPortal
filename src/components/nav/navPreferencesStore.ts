import { DEFAULT_COLLAPSED_GROUPS, DEFAULT_FAVORITES, isNavItemHidden, normalizeNavGroupIds, normalizeNavItemIds, type NavItemModel } from './navModel';
import { safeJsonParse } from '@/lib/safeJson';

interface NavPreferencesState {
  favorites: string[];
  collapsedGroups: string[];
  expandedItems: string[];
  hiddenItems: string[];
  isPinned: boolean;
  isLoaded: boolean;
}

type PersistedNavPreferences = Omit<NavPreferencesState, 'isLoaded'>;

const storageKeys = {
  favorites: 'portal360.navFavorites',
  collapsedGroups: 'portal360.navCollapsedGroups',
  expandedItems: 'portal360.navExpandedItems',
  hiddenItems: 'portal360.navHidden',
  isPinned: 'portal360.navPinned',
} as const;

const serverSnapshot: NavPreferencesState = {
  favorites: [],
  collapsedGroups: DEFAULT_COLLAPSED_GROUPS,
  expandedItems: [],
  hiddenItems: [],
  isPinned: true,
  isLoaded: false,
};
const defaults: NavPreferencesState = { ...serverSnapshot, favorites: DEFAULT_FAVORITES, isLoaded: true };
let snapshot: NavPreferencesState | undefined;
const listeners = new Set<() => void>();
let remoteLoadPromise: Promise<void> | null = null;
let remoteDisabled = false;
let serverHasPreferences = false;
let localRevision = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let warnedLocalPersistence = false;
let warnedRemoteLoad = false;
let warnedRemoteSave = false;

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');

const isPersistedNavPreferences = (value: unknown): value is Partial<PersistedNavPreferences> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const allowed = new Set(['favorites', 'collapsedGroups', 'expandedItems', 'hiddenItems', 'isPinned']);
  if (!Object.keys(candidate).every(key => allowed.has(key))) return false;
  return (
    (candidate.favorites === undefined || isStringArray(candidate.favorites)) &&
    (candidate.collapsedGroups === undefined || isStringArray(candidate.collapsedGroups)) &&
    (candidate.expandedItems === undefined || isStringArray(candidate.expandedItems)) &&
    (candidate.hiddenItems === undefined || isStringArray(candidate.hiddenItems)) &&
    (candidate.isPinned === undefined || typeof candidate.isPinned === 'boolean')
  );
};

function arraysEqual(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function preferenceValueEquals<K extends keyof PersistedNavPreferences>(
  left: PersistedNavPreferences[K],
  right: PersistedNavPreferences[K],
): boolean {
  return Array.isArray(left) && Array.isArray(right) ? arraysEqual(left, right) : left === right;
}

function toPersistedPreferences(state: NavPreferencesState): PersistedNavPreferences {
  return {
    favorites: state.favorites,
    collapsedGroups: state.collapsedGroups,
    expandedItems: state.expandedItems,
    hiddenItems: state.hiddenItems,
    isPinned: state.isPinned,
  };
}

function normalizePersistedPreferences(value: Partial<PersistedNavPreferences>): PersistedNavPreferences {
  return {
    favorites: normalizeNavItemIds(value.favorites ?? DEFAULT_FAVORITES),
    collapsedGroups: normalizeNavGroupIds(value.collapsedGroups ?? DEFAULT_COLLAPSED_GROUPS),
    expandedItems: normalizeNavItemIds(value.expandedItems ?? []),
    hiddenItems: normalizeNavItemIds(value.hiddenItems ?? []),
    isPinned: value.isPinned ?? true,
  };
}

function hasNonDefaultPreferences(state: NavPreferencesState): boolean {
  return !arraysEqual(state.favorites, DEFAULT_FAVORITES) ||
    !arraysEqual(state.collapsedGroups, DEFAULT_COLLAPSED_GROUPS) ||
    state.expandedItems.length > 0 ||
    state.hiddenItems.length > 0 ||
    !state.isPinned;
}

function warnLocalPersistenceOnce(error: unknown) {
  if (warnedLocalPersistence) return;
  warnedLocalPersistence = true;
  console.warn('[useNavPreferences] Navigation preferences are available for this tab only:', error);
}

function warnRemoteLoadOnce(status?: number) {
  if (warnedRemoteLoad) return;
  warnedRemoteLoad = true;
  console.warn('[useNavPreferences] Roaming navigation preferences are unavailable; using local preferences.', status);
}

function warnRemoteSaveOnce(status?: number) {
  if (warnedRemoteSave) return;
  warnedRemoteSave = true;
  console.warn('[useNavPreferences] Navigation preferences could not be saved for roaming; continuing locally.', status);
}

function readPreferences(): NavPreferencesState {
  try {
    return {
      favorites: normalizeNavItemIds(safeJsonParse(localStorage.getItem(storageKeys.favorites), isStringArray) ?? DEFAULT_FAVORITES),
      collapsedGroups: normalizeNavGroupIds(safeJsonParse(localStorage.getItem(storageKeys.collapsedGroups), isStringArray) ?? DEFAULT_COLLAPSED_GROUPS),
      expandedItems: normalizeNavItemIds(safeJsonParse(localStorage.getItem(storageKeys.expandedItems), isStringArray) ?? []),
      hiddenItems: normalizeNavItemIds(safeJsonParse(localStorage.getItem(storageKeys.hiddenItems), isStringArray) ?? []),
      isPinned: safeJsonParse(localStorage.getItem(storageKeys.isPinned), (value): value is boolean => typeof value === 'boolean') ?? true,
      isLoaded: true,
    };
  } catch (error) {
    warnLocalPersistenceOnce(error);
    return snapshot ?? defaults;
  }
}

export function getNavPreferences(): NavPreferencesState {
  snapshot ??= readPreferences();
  return snapshot;
}

export function getServerNavPreferences(): NavPreferencesState {
  return serverSnapshot;
}

function notify() {
  listeners.forEach(listener => listener());
}

function onStorage(event: StorageEvent) {
  if (event.key !== null && !Object.values(storageKeys).some(key => key === event.key)) return;
  if (event.storageArea !== null && event.storageArea !== window.localStorage) return;
  snapshot = readPreferences();
  notify();
}

// Desktop and drawer navigation coexist in one document. A localStorage write
// only notifies other tabs, so both views subscribe to the same in-memory state.
export function subscribeNavPreferences(listener: () => void) {
  if (listeners.size === 0) {
    snapshot = readPreferences();
    window.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

function persistLocalPreferences(preferences: PersistedNavPreferences) {
  try {
    localStorage.setItem(storageKeys.favorites, JSON.stringify(preferences.favorites));
    localStorage.setItem(storageKeys.collapsedGroups, JSON.stringify(preferences.collapsedGroups));
    localStorage.setItem(storageKeys.expandedItems, JSON.stringify(preferences.expandedItems));
    localStorage.setItem(storageKeys.hiddenItems, JSON.stringify(preferences.hiddenItems));
    localStorage.setItem(storageKeys.isPinned, JSON.stringify(preferences.isPinned));
  } catch (error) {
    warnLocalPersistenceOnce(error);
  }
}

async function saveServerPreferences() {
  if (remoteDisabled || !serverHasPreferences || typeof fetch !== 'function') return;

  try {
    const response = await fetch('/api/user-settings', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { navPreferences: toPersistedPreferences(getNavPreferences()) } }),
    });

    if (!response.ok) {
      remoteDisabled = true;
      warnRemoteSaveOnce(response.status);
    }
  } catch {
    remoteDisabled = true;
    warnRemoteSaveOnce();
  }
}

function scheduleServerSave() {
  if (remoteDisabled || !serverHasPreferences || typeof window === 'undefined') return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveServerPreferences();
  }, 1000);
}

function applyServerPreferences(preferences: PersistedNavPreferences) {
  snapshot = { ...preferences, isLoaded: true };
  persistLocalPreferences(preferences);
  notify();
}

async function loadServerPreferences(startRevision: number) {
  if (typeof fetch !== 'function') return;

  try {
    const response = await fetch('/api/user-settings', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) {
      remoteDisabled = true;
      warnRemoteLoadOnce(response.status);
      return;
    }

    const body = await response.json().catch(() => null) as {
      data?: { settings?: Record<string, unknown> }
    } | null;
    const rawPreferences = body?.data?.settings?.navPreferences;

    if (rawPreferences !== undefined && isPersistedNavPreferences(rawPreferences)) {
      serverHasPreferences = true;
      if (localRevision === startRevision) {
        applyServerPreferences(normalizePersistedPreferences(rawPreferences));
      } else {
        scheduleServerSave();
      }
      return;
    }

    serverHasPreferences = true;
    if (hasNonDefaultPreferences(getNavPreferences())) {
      scheduleServerSave();
    }
  } catch {
    remoteDisabled = true;
    warnRemoteLoadOnce();
  }
}

export function syncNavPreferencesWithServer() {
  if (remoteLoadPromise || remoteDisabled || typeof window === 'undefined') return remoteLoadPromise ?? Promise.resolve();
  const startRevision = localRevision;
  remoteLoadPromise = loadServerPreferences(startRevision);
  return remoteLoadPromise;
}

function update<K extends keyof typeof storageKeys>(key: K, value: NavPreferencesState[K], remove = false) {
  if (preferenceValueEquals(getNavPreferences()[key], value)) return;
  snapshot = { ...getNavPreferences(), [key]: value };
  localRevision += 1;
  try {
    if (remove) localStorage.removeItem(storageKeys[key]);
    else localStorage.setItem(storageKeys[key], JSON.stringify(value));
  } catch (error) {
    warnLocalPersistenceOnce(error);
  }
  scheduleServerSave();
  notify();
}

function toggle(values: string[], id: string): string[] {
  return values.includes(id) ? values.filter(value => value !== id) : [...values, id];
}

export function toggleFavorite(itemId: string) {
  update('favorites', toggle(getNavPreferences().favorites, itemId));
}

export function toggleGroupCollapsed(groupId: string, allGroupIds?: string[]) {
  const current = getNavPreferences().collapsedGroups;
  update('collapsedGroups', current.includes(groupId) && allGroupIds
    ? allGroupIds.filter(id => id !== groupId) : toggle(current, groupId));
}

export function toggleItemExpanded(itemId: string, descendantIds: string[] = []) {
  const current = getNavPreferences().expandedItems;
  if (!current.includes(itemId)) {
    update('expandedItems', [...current, itemId]);
    return;
  }
  const closing = new Set([itemId, ...descendantIds]);
  update('expandedItems', current.filter(id => !closing.has(id)));
}

export function collapseItems(itemIds: string[]) {
  const closing = new Set(itemIds);
  const current = getNavPreferences().expandedItems;
  if (current.some(id => closing.has(id))) update('expandedItems', current.filter(id => !closing.has(id)));
}

export function expandItems(itemIds: string[]) {
  const current = getNavPreferences().expandedItems;
  const missing = [...new Set(itemIds)].filter(id => !current.includes(id));
  if (missing.length) update('expandedItems', [...current, ...missing]);
}

export function revealGroup(groupId: string, allGroupIds?: string[]) {
  const current = getNavPreferences().collapsedGroups;
  if (allGroupIds) update('collapsedGroups', allGroupIds.filter(id => id !== groupId));
  else if (current.includes(groupId)) update('collapsedGroups', current.filter(id => id !== groupId));
}

/** Close every group and forget which areas were open inside them. */
export function collapseAllGroups(groupIds: string[]) {
  update('collapsedGroups', [...new Set(groupIds)]);
  update('expandedItems', []);
}

export function toggleHidden(
  itemId: string,
  inheritance: Pick<NavItemModel, 'replacedItemIds' | 'replacedGroupIds' | 'legacyVisibility'> = {},
) {
  const current = getNavPreferences().hiddenItems;
  const hidden = new Set(current);
  const isHidden = isNavItemHidden({ id: itemId, ...inheritance }, hidden);
  const aliases = new Set([
    itemId, ...(inheritance.replacedItemIds ?? []), ...(inheritance.replacedGroupIds ?? []),
    ...(inheritance.legacyVisibility ?? []).flatMap(view => view.groups),
  ]);
  update('hiddenItems', isHidden ? current.filter(id => !aliases.has(id)) : [...current, itemId]);
}

export function resetHidden() {
  update('hiddenItems', [], true);
}

export function togglePinned() {
  update('isPinned', !getNavPreferences().isPinned);
}
