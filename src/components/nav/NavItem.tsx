'use client';

import React, { useId, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowTopRightOnSquareIcon, StarIcon } from '@heroicons/react/24/outline';
import { StarIcon as StarIconSolid } from '@heroicons/react/24/solid';
import { countNavLinks, NAV_SECTION_LINK_LIMIT, type NavItemModel } from './navModel';
import ExpandCollapseIcon from './ExpandCollapseIcon';

interface NavItemProps {
  item: NavItemModel;
  activeItemId?: string;
  activeAncestorIds: string[];
  favoriteIds: string[];
  onToggleFavorite: (itemId: string) => void;
  depth?: number;
  forceExpanded?: boolean;
  expandedIds: string[];
  onToggleExpanded: (itemId: string) => void;
  onParentClick?: () => void;
  childForceExpandedLabel?: string | null;
  onChildParentClick?: (childLabel: string) => void;
  /** Wrap long labels instead of truncating them (mobile drawer and search results). */
  wrapLabels?: boolean;
  /** Whether sub-groups under this item are disclosure buttons or static labeled sections. */
  sectionsCollapsible?: boolean;
}

export function collectDescendantIds(item: NavItemModel): string[] {
  return (item.children ?? []).flatMap(child => [child.id, ...collectDescendantIds(child)]);
}

export default function NavItem({
  item, activeItemId, activeAncestorIds, favoriteIds, onToggleFavorite, depth = 0,
  forceExpanded, expandedIds, onToggleExpanded, onParentClick,
  childForceExpandedLabel, onChildParentClick, wrapLabels = false, sectionsCollapsible = true,
}: NavItemProps) {
  const childrenId = useId();
  const trailId = useId();
  const sectionTitleId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const hasChildren = Boolean(item.children?.length);
  const isExpanded = Boolean(forceExpanded || expandedIds.includes(item.id));
  const isActive = activeItemId === item.id;
  const isOnTrail = activeAncestorIds.includes(item.id);
  const isFavorite = favoriteIds.includes(item.id);
  const Icon = item.icon;
  const toggle = () => onParentClick ? onParentClick() : onToggleExpanded(item.id);
  const rowClass = `portal-sidenav-link ${isActive ? 'portal-sidenav-current' : ''}`;
  const labelClass = wrapLabels ? 'min-w-0 flex-1 break-words' : 'portal-sidenav-label';
  const titleAttr = wrapLabels ? undefined : item.label;
  // Sub-level rows are text only; icons mark the area a page belongs to, not every page.
  const icon = depth > 0 ? null : item.iconSrc
    ? <Image src={item.iconSrc} alt="" width={16} height={16} className="h-4 w-4 shrink-0 object-contain" />
    : Icon ? <Icon className="h-4 w-4 shrink-0" aria-hidden="true" /> : null;

  const favoriteButton = (
    <button
      type="button"
      data-nav-star
      onClick={() => onToggleFavorite(item.id)}
      className="portal-sidenav-star"
      aria-label={`${isFavorite ? 'Remove' : 'Add'} ${item.label} ${isFavorite ? 'from' : 'to'} favorites`}
      aria-pressed={isFavorite}
      title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
    >
      {isFavorite
        ? <StarIconSolid className="h-4 w-4" aria-hidden="true" />
        : <StarIcon className="h-4 w-4" aria-hidden="true" />}
    </button>
  );

  const renderLink = (label: React.ReactNode, className: string) => {
    if (!item.href) return <span className={className}>{label}</span>;
    return item.external
      ? <a href={item.href} target="_blank" rel="noopener noreferrer" title={titleAttr} className={className}>
          {label}<ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      : <Link href={item.href} prefetch={false} title={titleAttr} aria-current={isActive ? 'page' : undefined} className={className}>
          {label}
        </Link>;
  };

  const renderChildren = (nextSectionsCollapsible: boolean, forceChildren: boolean) => item.children?.map(child => (
    <NavItem
      key={child.id}
      item={child}
      activeItemId={activeItemId}
      activeAncestorIds={activeAncestorIds}
      favoriteIds={favoriteIds}
      onToggleFavorite={onToggleFavorite}
      depth={depth + 1}
      expandedIds={expandedIds}
      onToggleExpanded={onToggleExpanded}
      forceExpanded={forceChildren && childForceExpandedLabel === child.label}
      onParentClick={forceChildren && onChildParentClick ? () => onChildParentClick(child.label) : undefined}
      wrapLabels={wrapLabels}
      sectionsCollapsible={nextSectionsCollapsible}
    />
  ));

  if (hasChildren && depth > 0 && !sectionsCollapsible) {
    const ownsHref = Boolean(item.href) && !item.children?.some(child => child.href === item.href);
    return (
      <li className="portal-sidenav-section">
        {ownsHref
          ? <div className="portal-sidenav-row">
              {renderLink(<span id={sectionTitleId} className={labelClass}>{item.label}</span>,
                `${rowClass} portal-sidenav-section-title min-w-0 flex-1`)}
              {favoriteButton}
            </div>
          : <p id={sectionTitleId} className="portal-sidenav-section-title">{item.label}</p>}
        <ul aria-labelledby={sectionTitleId} className="portal-sidenav-list">
          {renderChildren(sectionsCollapsible, false)}
        </ul>
      </li>
    );
  }

  if (hasChildren) {
    const collapsibleSections = depth === 0 ? countNavLinks(item) > NAV_SECTION_LINK_LIMIT : sectionsCollapsible;
    return (
      <li
        data-nav-escape-boundary={isExpanded || undefined}
        onKeyDown={event => {
          if (event.key === 'Escape' && isExpanded) {
            event.stopPropagation();
            event.preventDefault();
            toggle();
            toggleRef.current?.focus();
          }
        }}
      >
        <button
          ref={toggleRef}
          type="button"
          onClick={toggle}
          aria-expanded={isExpanded}
          aria-controls={childrenId}
          data-trail={isOnTrail || undefined}
          aria-describedby={isOnTrail ? trailId : undefined}
          className={`${rowClass} portal-sidenav-parent w-full`}
        >
          <span aria-hidden="true" className="shrink-0 empty:hidden">{icon}</span>
          <span className={`${labelClass} text-left`}>{item.label}</span>
          {isOnTrail && !isExpanded && <span className="portal-sidenav-trail" aria-hidden="true" />}
          {isOnTrail && <span id={trailId} hidden>Contains the current page</span>}
          <ExpandCollapseIcon expanded={isExpanded} />
        </button>
        <div id={childrenId} hidden={!isExpanded}>
          {isExpanded && (
            <ul className="portal-sidenav-branch portal-sidenav-list">
              {item.href && !item.children?.some(child => child.href === item.href) && (
                <li className="portal-sidenav-row">
                  {renderLink(<span className={labelClass}>{item.label} overview</span>, `${rowClass} min-w-0 flex-1`)}
                  {favoriteButton}
                </li>
              )}
              {renderChildren(collapsibleSections, true)}
            </ul>
          )}
        </div>
      </li>
    );
  }

  return (
    <li className="portal-sidenav-row">
      {renderLink(
        <>
          <span aria-hidden="true" className="shrink-0 empty:hidden">{icon}</span>
          <span className={labelClass}>{item.label}</span>
          {item.status?.type === 'badge' && Boolean(item.status.count) && (
            <span className="portal-pill text-xs">{item.status.count}</span>
          )}
          {item.status?.type === 'dot' && (
            <span className="sr-only">{item.status.status ?? 'unknown'}</span>
          )}
        </>,
        `${rowClass} min-w-0 flex-1`,
      )}
      {item.href && favoriteButton}
    </li>
  );
}
