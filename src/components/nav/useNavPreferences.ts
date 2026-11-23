import { useEffect, useSyncExternalStore } from 'react';
import { useSession } from 'next-auth/react';
import {
  getNavPreferences, getServerNavPreferences, subscribeNavPreferences,
  toggleFavorite, toggleGroupCollapsed, toggleItemExpanded, collapseItems, expandItems, revealGroup, collapseAllGroups,
  toggleHidden, resetHidden, togglePinned, syncNavPreferencesWithServer,
} from './navPreferencesStore';

export function useNavPreferences() {
  const { data: session, status } = useSession();
  const preferences = useSyncExternalStore(
    subscribeNavPreferences, getNavPreferences, getServerNavPreferences,
  );
  useEffect(() => {
    if (status === 'authenticated' && !session?.error) void syncNavPreferencesWithServer();
  }, [session?.error, status]);

  return {
    ...preferences,
    toggleFavorite,
    toggleGroupCollapsed,
    toggleItemExpanded,
    collapseItems,
    expandItems,
    revealGroup,
    collapseAllGroups,
    toggleHidden,
    resetHidden,
    togglePinned,
    isFavorite: (itemId: string) => preferences.favorites.includes(itemId),
    isGroupCollapsed: (groupId: string) => preferences.collapsedGroups.includes(groupId),
    isHidden: (itemId: string) => preferences.hiddenItems.includes(itemId),
  };
}
