'use client';

import React, { useMemo, useRef } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { HomeIcon, XMarkIcon, AdjustmentsHorizontalIcon, FunnelIcon } from '@heroicons/react/24/outline';
import { StarIcon } from '@heroicons/react/24/solid';
import AREAS from '@/app/graph-explorer/nav-areas';
import { decodeNavScopes, encodeNavScopes, filterAreasByNavScopes } from '@/lib/navPermissions';
import { OPEN_TENANT_SWITCHER } from '@/lib/tenant-switch';
import { collectNavSearchResults, findActiveItem, isNavItemHidden, mapAreasToNavGroups, searchNavResults } from './navModel';
import { useNavPreferences } from './useNavPreferences';
import NavItem from './NavItem';
import NavRail from './NavRail';
import { navGroupIcon } from './navGroupIcons';
import ExpandCollapseIcon from './ExpandCollapseIcon';
import NavCustomizePanel from './NavCustomizePanel';
import TenantSwitcher from '@/app/components/TenantSwitcher';

function PinIcon({ pinned }: { pinned: boolean }) {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill={pinned ? 'currentColor' : 'none'}
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="17" x2="12" y2="22" />
      <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
    </svg>
  );
}

export default function LeftNav({ inDrawer = false, onCloseNavigation, initialTenantRequest = 0 }: {
  inDrawer?: boolean;
  onCloseNavigation?: () => void;
  /** Non-zero opens the tenant switcher on mount (header chip opened the drawer). */
  initialTenantRequest?: number;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? '';
  const navigationLocation = pathname === '/' ? pathname : `${pathname}?${search}`;
  const [searchQuery, setSearchQuery] = React.useState('');
  const [showAllResults, setShowAllResults] = React.useState(false);
  const [isCustomizeOpen, setIsCustomizeOpen] = React.useState(false);
  const [isOpen, setIsOpen] = React.useState(false);
  const instanceId = React.useId();
  const searchId = `${instanceId}-search`;
  const bodyId = `${instanceId}-body`;
  const favoritesId = `${instanceId}-favorites`;
  const navRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const browseRef = useRef<HTMLDivElement>(null);
  const customizeRef = useRef<HTMLButtonElement>(null);
  const [pendingFocus, setPendingFocus] = React.useState<string | null>(null);
  const isHomePage = pathname === '/';
  const {
    favorites, collapsedGroups, expandedItems, hiddenItems, isLoaded,
    toggleFavorite, toggleGroupCollapsed, toggleItemExpanded, expandItems, revealGroup, collapseAllGroups,
    toggleHidden, resetHidden, isPinned, togglePinned,
  } = useNavPreferences();
  const { data: session, status: sessionStatus } = useSession();
  const navScopeKey = encodeNavScopes(session?.user?.navScopes ?? null) ?? null;
  const docked = isPinned || inDrawer;
  const [tenantRequest, setTenantRequest] = React.useState(initialTenantRequest);

  React.useEffect(() => {
    if (inDrawer) return;
    const onRequest = () => {
      // The desktop rail is display:none below lg; the drawer copy handles those widths.
      if (!navRef.current?.getClientRects().length) return;
      if (!docked) setIsOpen(true);
      setTenantRequest(value => value + 1);
    };
    window.addEventListener(OPEN_TENANT_SWITCHER, onRequest);
    return () => window.removeEventListener(OPEN_TENANT_SWITCHER, onRequest);
  }, [docked, inDrawer]);

  React.useEffect(() => {
    setIsOpen(false);
  }, [navigationLocation]);

  React.useEffect(() => {
    if (!inDrawer) document.documentElement.style.setProperty('--portal-sidebar-width', docked ? '16rem' : '3.5rem');
  }, [docked, inDrawer]);

  const navGroups = useMemo(
    () => mapAreasToNavGroups(filterAreasByNavScopes(AREAS, decodeNavScopes(navScopeKey))),
    [navScopeKey],
  );
  const allItems = useMemo(() => navGroups.flatMap(group => group.items), [navGroups]);
  const itemsById = useMemo(() => {
    const entries = new Map<string, (typeof allItems)[number]>();
    const collect = (items: typeof allItems) => items.forEach(item => {
      entries.set(item.id, item);
      collect(item.children ?? []);
    });
    collect(allItems);
    return entries;
  }, [allItems]);
  const canonicalDescendantIds = (itemId: string): string[] => {
    const collect = (items: typeof allItems): string[] => items.flatMap(child => [child.id, ...collect(child.children ?? [])]);
    return collect(itemsById.get(itemId)?.children ?? []);
  };
  const active = useMemo(() => findActiveItem(allItems, pathname, search), [allItems, pathname, search]);
  const activeGroupId = navGroups.find(group =>
    group.items.some(item => item.id === active?.item.id || active?.ancestors.includes(item.id)),
  )?.id;
  const activeTrailKey = active?.ancestors.join('|') ?? '';

  React.useEffect(() => {
    if (!isLoaded) return;
    if (activeTrailKey) expandItems(activeTrailKey.split('|'));
    if (activeGroupId) revealGroup(activeGroupId, navGroups.map(group => group.id));
  }, [activeTrailKey, activeGroupId, isLoaded, expandItems, revealGroup, navGroups]);

  // Keep the current page visible in a long menu after its branch opens.
  React.useEffect(() => {
    if (!isLoaded || sessionStatus === 'loading' || !(docked || isOpen)) return;
    const frame = requestAnimationFrame(() => {
      browseRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname, search, isLoaded, sessionStatus, docked, isOpen]);

  const visibleGroups = useMemo(() => {
    const hidden = new Set(hiddenItems);
    const filter = (items: typeof allItems): typeof allItems => items.flatMap(item => {
      if (isNavItemHidden(item, hidden)) return [];
      const children = item.children ? filter(item.children) : undefined;
      if (item.children?.length && !children?.length && !item.href) return [];
      return [{ ...item, children }];
    });
    return navGroups.map(group => ({ ...group, items: filter(group.items) }))
      .filter(group => group.items.length > 0);
  }, [navGroups, hiddenItems]);
  const allSearchResults = useMemo(() => collectNavSearchResults(navGroups), [navGroups]);
  const favoriteItems = useMemo(() => favorites.flatMap(id => {
    const item = allSearchResults.find(result => result.id === id);
    return item ? [item] : [];
  }), [favorites, allSearchResults]);
  const normalizedSearch = searchQuery.trim();
  const results = useMemo(() => searchNavResults(allSearchResults, searchQuery), [allSearchResults, searchQuery]);
  const shownResults = showAllResults ? results : results.slice(0, 8);
  const activeFavoriteId = findActiveItem(favoriteItems, pathname, search)?.item.id;
  const activeSearchId = findActiveItem(shownResults, pathname, search)?.item.id;
  const fullLocation = pathname + (search ? `?${search}` : '');
  const previousLocation = useRef(fullLocation);
  React.useEffect(() => {
    if (previousLocation.current === fullLocation) return;
    previousLocation.current = fullLocation;
    setSearchQuery('');
    setShowAllResults(false);
  }, [fullLocation]);
  const clearSearch = () => {
    setSearchQuery('');
    setShowAllResults(false);
    searchRef.current?.focus();
  };
  const itemProps = {
    activeItemId: active?.item.id,
    activeAncestorIds: active?.ancestors ?? [],
    favoriteIds: favorites,
    onToggleFavorite: toggleFavorite,
    expandedIds: expandedItems,
    onToggleExpanded: (itemId: string) => toggleItemExpanded(itemId, canonicalDescendantIds(itemId)),
    wrapLabels: inDrawer,
  };

  const closeOverlay = () => {
    setIsOpen(false);
    toggleRef.current?.focus();
  };

  // The flyout body mounts after state changes, so focus requests wait for it.
  React.useEffect(() => {
    if (!pendingFocus || !isLoaded || sessionStatus === 'loading' || !(docked || isOpen)) return;
    const target = navRef.current?.querySelector<HTMLElement>(pendingFocus);
    if (!target) return;
    target.focus();
    target.scrollIntoView?.({ block: 'nearest' });
    setPendingFocus(null);
  }, [pendingFocus, isLoaded, sessionStatus, docked, isOpen]);

  const browseControls = () => Array.from(browseRef.current?.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]):not([data-nav-star])',
  ) ?? []).filter(control => control.getClientRects().length > 0);

  // Arrow keys step through the visible menu rows; Tab order is unchanged.
  const onBrowseKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const controls = browseControls();
    const current = controls.indexOf((event.target as HTMLElement).closest<HTMLElement>('a[href], button') as HTMLElement);
    if (current < 0 || !controls.length) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
      : event.key === 'ArrowDown' ? Math.min(current + 1, controls.length - 1) : current - 1;
    event.preventDefault();
    if (next < 0) searchRef.current?.focus();
    else controls[next]?.focus();
  };

  const openGroupFromRail = (groupId: string) => {
    revealGroup(groupId, navGroups.map(group => group.id));
    setIsOpen(true);
    setPendingFocus(`[data-nav-group="${groupId}"]`);
  };

  const body = (
    <>
      <div className="portal-nav-header flex min-h-12 shrink-0 items-center justify-between gap-2 border-b px-3">
        <Link href="/" prefetch={false} className="portal-sidenav-link min-w-0 flex-1 font-semibold" aria-current={isHomePage ? 'page' : undefined}>
          <HomeIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> Home
        </Link>
        {!inDrawer && (
          <button type="button" onClick={togglePinned} className="portal-nav-icon"
            aria-label={isPinned ? 'Unpin navigation' : 'Pin navigation open'} aria-pressed={isPinned}>
            <PinIcon pinned={isPinned} />
          </button>
        )}
        {(!docked || inDrawer) && (
          <button type="button" onClick={inDrawer ? onCloseNavigation : closeOverlay} className="portal-nav-icon" aria-label="Close navigation">
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-2 py-3">
        <TenantSwitcher openRequest={tenantRequest} onOpenRequestHandled={() => setTenantRequest(0)} />
        <div className="px-1">
          <label htmlFor={searchId} className="portal-nav-muted mb-1.5 block text-xs font-medium">Find a page</label>
          <div className="relative">
            <FunnelIcon className="portal-nav-muted pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" aria-hidden="true" />
            <input ref={searchRef} id={searchId} name="navigation-filter" type="search" autoComplete="off" spellCheck={false}
              data-nav-escape-boundary={Boolean(searchQuery) || undefined}
              value={searchQuery} onChange={event => { setSearchQuery(event.target.value); setShowAllResults(false); }}
              onKeyDown={event => {
                if (event.key === 'Escape' && searchQuery) { event.stopPropagation(); clearSearch(); }
                if (event.key === 'ArrowDown' && !event.altKey) {
                  const first = browseControls()[0];
                  if (first) { event.preventDefault(); first.focus(); }
                }
              }}
              placeholder="Search this menu"
              className="portal-nav-search min-h-10 w-full rounded-lg border py-2 pl-9 pr-9 text-sm"
            />
            {searchQuery && (
              <button type="button" onClick={clearSearch} className="portal-nav-icon absolute right-1 top-1/2 -translate-y-1/2" aria-label="Clear navigation search">
                <XMarkIcon className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
          <p role="status" aria-label="Page search results" className="portal-nav-muted mt-1 text-xs">
            {normalizedSearch ? `${results.length} matching ${results.length === 1 ? 'page' : 'pages'}${results.length > shownResults.length ? `; showing ${shownResults.length}` : ''}.` : ''}
          </p>
        </div>
        <div ref={browseRef} onKeyDown={onBrowseKeyDown}>
        {normalizedSearch ? (
          <ul className="space-y-1">
            {shownResults.map(result => (
              <li key={`search-${result.id}`}>
                <ul><NavItem item={result} {...itemProps} wrapLabels activeItemId={activeSearchId} /></ul>
                <p className="portal-nav-muted px-2 pb-2 text-xs break-words">{result.path}</p>
              </li>
            ))}
            {results.length === 0 && <li className="portal-nav-muted px-2 text-sm">Try a product, task, or page name. Menu search also includes pages you have hidden.</li>}
            {results.length > shownResults.length && (
              <li>
                <button type="button" onClick={() => setShowAllResults(true)} className="portal-btn portal-btn-secondary w-full text-sm">
                  Show all {results.length} pages
                </button>
              </li>
            )}
          </ul>
        ) : (
          <div className="space-y-4">
            <section aria-labelledby={favoritesId}>
              <h2 id={favoritesId} className="portal-sidenav-section-title flex items-center gap-2">
                <StarIcon className="h-3.5 w-3.5" aria-hidden="true" /> Favorites
                {favoriteItems.length > 0 && <span className="portal-pill text-xs" aria-hidden="true">{favoriteItems.length}</span>}
              </h2>
              {favoriteItems.length
                ? <ul className="portal-sidenav-list">
                    {favoriteItems.map(item => <NavItem key={`fav-${item.id}`} item={item} {...itemProps} activeItemId={activeFavoriteId} />)}
                  </ul>
                : <p className="portal-nav-muted px-2 text-xs">Use the star beside any page to keep it here.</p>}
            </section>
            <section aria-label="Browse workspaces">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h2 className="portal-sidenav-section-title">Workspaces</h2>
                <button type="button" onClick={() => collapseAllGroups(navGroups.map(entry => entry.id))}
                  disabled={collapsedGroups.length >= visibleGroups.length && expandedItems.length === 0}
                  className="portal-sidenav-link min-h-0 px-2 py-0.5 text-xs disabled:opacity-50">
                  Collapse all
                </button>
              </div>
              {visibleGroups.map(group => {
                const expanded = !collapsedGroups.includes(group.id);
                const isThisGroupActive = group.id === activeGroupId;
                const GroupIcon = navGroupIcon(group.id);
                return (
                  <section key={group.id} className="portal-sidenav-group">
                    <h2>
                      <button type="button"
                        onClick={() => toggleGroupCollapsed(group.id, visibleGroups.map(entry => entry.id))}
                        data-nav-group={group.id}
                        data-active={isThisGroupActive || undefined}
                        aria-describedby={isThisGroupActive ? `${instanceId}-trail-${group.id}` : undefined}
                        aria-expanded={expanded} aria-controls={`${instanceId}-group-${group.id}`}
                        className="portal-sidenav-group-btn">
                        <GroupIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 break-words">{group.label}</span>
                        {isThisGroupActive && !expanded && <span className="portal-sidenav-trail" aria-hidden="true" />}
                        {isThisGroupActive && <span id={`${instanceId}-trail-${group.id}`} hidden>Contains the current page</span>}
                        <ExpandCollapseIcon expanded={expanded} />
                      </button>
                    </h2>
                    <div id={`${instanceId}-group-${group.id}`} hidden={!expanded}>
                      {expanded && (
                        <ul className="portal-sidenav-areas">
                          {group.items.map(item => <NavItem key={item.id} item={item} {...itemProps} wrapLabels />)}
                        </ul>
                      )}
                    </div>
                  </section>
                );
              })}
            </section>
          </div>
        )}
        </div>
      </div>
      <div className="portal-nav-header shrink-0 border-t px-2 py-2">
        <button ref={customizeRef} type="button" onClick={() => setIsCustomizeOpen(true)} className="portal-sidenav-link w-full text-left">
          <AdjustmentsHorizontalIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">Customize nav</span>
          {hiddenItems.length > 0 && <span className="portal-pill text-xs">{hiddenItems.length} hidden</span>}
        </button>
      </div>
    </>
  );

  return (
    <nav ref={navRef} aria-label="Main navigation"
      className={`portal-nav-shell portal-sidenav relative flex h-full min-h-0 shrink-0 flex-col border-r ${docked ? 'w-64' : 'w-14'}`}
      onPointerEnter={event => { if (!docked && event.pointerType === 'mouse') setIsOpen(true); }}
      onPointerLeave={() => {
        if (!isCustomizeOpen && !navRef.current?.contains(document.activeElement)) setIsOpen(false);
      }}
      onBlur={event => {
        if (!isCustomizeOpen && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
      onKeyDown={event => {
        if (!event.defaultPrevented && !isCustomizeOpen && event.key === 'Escape' && !docked && isOpen) {
          event.preventDefault();
          closeOverlay();
        }
      }}>
      {!docked && (
        <NavRail groups={visibleGroups} activeGroupId={activeGroupId} isHomePage={isHomePage} isOpen={isOpen}
          bodyId={bodyId} toggleRef={toggleRef} onToggle={() => setIsOpen(value => !value)}
          onOpenGroup={openGroupFromRail}
          onOpenSearch={() => { setIsOpen(true); setPendingFocus(`#${CSS.escape(searchId)}`); }} />
      )}
      <div id={bodyId} hidden={!docked && !isOpen}
        className={docked ? 'flex min-h-0 flex-1 flex-col' : 'portal-nav-shell absolute inset-y-0 left-0 z-50 flex w-72 max-w-[calc(100vw-1rem)] flex-col border-r shadow-xl'}>
        {(docked || isOpen) && (isLoaded && sessionStatus !== 'loading' ? body
          : <p role="status" className="portal-nav-muted p-4 text-sm">Loading navigation...</p>)}
      </div>
      <NavCustomizePanel isOpen={isCustomizeOpen} onClose={() => {
        setIsCustomizeOpen(false);
        customizeRef.current?.focus();
      }} navGroups={navGroups} hiddenItems={hiddenItems} onToggleHidden={id => {
        const item = itemsById.get(id);
        toggleHidden(id, item);
      }} onReset={resetHidden} />
    </nav>
  );
}
