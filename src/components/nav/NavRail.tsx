'use client';

import React from 'react';
import Link from 'next/link';
import { Bars3Icon, HomeIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import type { NavGroupModel } from './navModel';
import { navGroupIcon } from './navGroupIcons';

interface NavRailProps {
  groups: NavGroupModel[];
  activeGroupId?: string;
  isHomePage: boolean;
  isOpen: boolean;
  bodyId: string;
  toggleRef: React.RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
  /** Opens the flyout on a group so the admin lands where they pointed. */
  onOpenGroup: (groupId: string) => void;
  onOpenSearch: () => void;
}

/**
 * Narrow icon rail shown while the menu is unpinned. Every control opens the
 * same flyout the hamburger opens, so the rail adds orientation without
 * introducing a second navigation tree.
 */
export default function NavRail({
  groups, activeGroupId, isHomePage, isOpen, bodyId, toggleRef, onToggle, onOpenGroup, onOpenSearch,
}: NavRailProps) {
  return (
    <div className="flex flex-col items-center gap-1 px-2 py-2">
      <button ref={toggleRef} type="button" onClick={onToggle} className="portal-sidenav-rail-btn"
        aria-label="Open navigation" aria-expanded={isOpen} aria-controls={bodyId} title="Open navigation">
        <Bars3Icon className="h-5 w-5" aria-hidden="true" />
      </button>
      <Link href="/" prefetch={false} className="portal-sidenav-rail-btn" title="Home" aria-label="Home"
        data-active={isHomePage || undefined} aria-current={isHomePage ? 'page' : undefined}>
        <HomeIcon className="h-5 w-5" aria-hidden="true" />
      </Link>
      <button type="button" onClick={onOpenSearch} className="portal-sidenav-rail-btn" title="Find a page" aria-label="Find a page">
        <MagnifyingGlassIcon className="h-5 w-5" aria-hidden="true" />
      </button>
      <hr className="portal-nav-header my-1 w-6 border-t" />
      {groups.map(group => {
        const Icon = navGroupIcon(group.id);
        return (
          <button key={group.id} type="button" onClick={() => onOpenGroup(group.id)} className="portal-sidenav-rail-btn"
            title={group.label} aria-label={`Open ${group.label}`} data-active={group.id === activeGroupId || undefined}>
            <Icon className="h-5 w-5" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
