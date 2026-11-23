import type { NavArea, NavChild, NavSubPage } from '../../app/graph-explorer/nav-areas';
import { NAVIGATION_WORKSPACES } from '@/lib/navigation-workspaces';

export type NavStatus = 'healthy' | 'warning' | 'degraded' | 'unknown';

export interface NavItemStatus {
  type: 'dot' | 'badge';
  status?: NavStatus;
  count?: number;
}

export interface NavItemModel {
  id: string;
  label: string;
  description?: string;
  href?: string;
  icon?: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  iconSrc?: string;
  external?: boolean;
  children?: NavItemModel[];
  searchChildren?: NavItemModel[];
  matchHrefs?: readonly string[];
  replacedItemIds?: string[];
  replacedGroupIds?: string[];
  legacyVisibility?: Array<{ id: string; groups: string[] }>;
  status?: NavItemStatus;
}

export interface NavGroupModel {
  id: string;
  label: string;
  description?: string;
  items: NavItemModel[];
}

export type NavPreferences = {
  favorites: string[]; // array of nav item IDs
  collapsedGroups: string[]; // array of group IDs
};

/** Retain saved preferences when formerly separate pages share one menu entry. */
export function normalizeNavItemIds(ids: string[]): string[] {
  return [...new Set(ids.map(id => {
    if (id === 'azure--azure-resources') return 'azure--azure';
    if (id === 'governance-hub') return 'dashboard';
    if (id === 'reporting-office-365-reporting' || id === 'reporting-m365-app-user-counts') {
      return 'reporting-microsoft-365-usage-reports';
    }
    if (id === 'security--nvd') return 'threat--nvd';
    if (id === 'security--change-timeline') return 'tenant-health-change-timeline';
    if (id === 'exchange-mailbox-management') return 'exchange-mailboxes';
    if (id === 'm365--azure-subscribed-skus') return 'm365--licensing';
    if (id === 'azure--azure-ai-foundry') return 'workspace-foundry-resources';
    return id;
  }))];
}

/**
 * Group ids that were merged into another group. Saved collapse state for a
 * retired group is dropped; the surviving group keeps its own state and is
 * revealed automatically when the current page lives inside it.
 */
const RETIRED_GROUP_IDS: ReadonlySet<string> = new Set(['monitoring', 'foundry']);

/** Retain saved group state after groups were merged. Safe to run repeatedly. */
export function normalizeNavGroupIds(ids: string[]): string[] {
  return [...new Set(ids.flatMap(id => id === 'platforms'
    ? TASK_GROUP_IDS : RETIRED_GROUP_IDS.has(id) ? [] : [id]))];
}

const TASK_GROUP_IDS = ['agents', 'environments', 'apps-flows', 'data-access', 'governance', 'costs-usage'];

/**
 * Areas with more links than this keep their sub-groups collapsible so one long
 * list does not push every other area off screen. Smaller areas show their
 * sub-groups as labeled sections, which removes a click without adding clutter.
 */
export const NAV_SECTION_LINK_LIMIT = 14;

export function countNavLinks(item: Pick<NavItemModel, 'href' | 'children'>): number {
  return (item.href ? 1 : 0) + (item.children ?? []).reduce((total, child) => total + countNavLinks(child), 0);
}

/**
 * True when `pathname` is `href` itself or a page nested underneath it.
 */
export function isNavHrefActive(href: string | undefined, pathname: string, search = ''): boolean {
  if (!href) return false;
  const [path, query] = href.split('#')[0].split('?');
  if (pathname !== path && !pathname.startsWith(path + '/')) return false;
  const currentQuery = new URLSearchParams(search);
  return Array.from(new URLSearchParams(query)).every(([key, value]) =>
    currentQuery.getAll(key).includes(value));
}

/**
 * Collects the IDs of every item that must be open for the page at `pathname`
 * to be visible — that is, each ancestor of the active entry.
 *
 * The active entry itself is not included: a leaf has nothing to expand, and a
 * parent that is merely the active page (rather than an ancestor of it) should
 * keep whatever open/closed state the admin last chose.
 *
 * Ancestors are resolved from the nav tree rather than from mounted components
 * so a branch that is currently collapsed — and therefore not rendered — still
 * reports the trail it needs to open.
 *
 * Matching runs in two passes. An exact href match wins outright, because
 * prefix matching alone would also open unrelated branches: `/azure` is a
 * prefix of every `/azure/*` page, so the branch holding the "Azure Overview"
 * entry would spring open on any Azure route. The prefix pass is the fallback
 * for detail routes such as `/users/<id>` that have no entry of their own.
 */
export function findActiveTrail(items: NavItemModel[], pathname: string, search = ''): string[] {
  return findActiveItem(items, pathname, search)?.ancestors ?? [];
}

export function findActiveItem(items: NavItemModel[], pathname: string, search = ''): {
  item: NavItemModel;
  ancestors: string[];
} | undefined {
  let best: { item: NavItemModel; ancestors: string[] } | undefined;
  let bestHref: string | undefined;
  const specificity = (href: string | undefined) => {
    const [path = '', query] = (href ?? '').split('#')[0].split('?');
    return [path.length, new URLSearchParams(query).size] as const;
  };
  const walk = (nodes: NavItemModel[], ancestors: string[]) => {
    for (const item of nodes) {
      for (const href of [item.href, ...(item.matchHrefs ?? [])]) {
        const [pathLength, queryCount] = specificity(href);
        const [bestPathLength, bestQueryCount] = specificity(bestHref);
        if (!item.external && isNavHrefActive(href, pathname, search)
          && (!best || pathLength > bestPathLength
            || (pathLength === bestPathLength && queryCount > bestQueryCount)
            || (pathLength === bestPathLength && queryCount === bestQueryCount && ancestors.length > best.ancestors.length))) {
          best = { item, ancestors };
          bestHref = href;
        }
      }
      if (item.children) walk(item.children, [...ancestors, item.id]);
    }
  };
  walk(items, []);
  return best;
}

export interface NavSearchResult {
  id: string;
  label: string;
  href: string;
  external?: boolean;
  path: string;
  description?: string;
  icon?: NavItemModel['icon'];
  iconSrc?: string;
}

export function collectNavSearchResults(groups: NavGroupModel[]): NavSearchResult[] {
  const results: NavSearchResult[] = [];
  const seen = new Set<string>();
  const walk = (items: NavItemModel[], trail: string[]) => {
    for (const item of items) {
      const path = [...trail, item.label];
      if (item.href && !seen.has(item.id)) {
        seen.add(item.id);
        results.push({
          id: item.id, label: item.label, href: item.href, external: item.external,
          path: path.join(' > '), description: item.description, icon: item.icon, iconSrc: item.iconSrc,
        });
      }
      if (item.searchChildren) walk(item.searchChildren, path);
      if (item.children) walk(item.children, path);
    }
  };
  groups.forEach(group => walk(group.items, [group.label]));
  return results;
}

export function isNavItemHidden(
  item: Pick<NavItemModel, 'id' | 'replacedItemIds' | 'replacedGroupIds' | 'legacyVisibility'>,
  hidden: ReadonlySet<string>,
): boolean {
  return hidden.has(item.id)
    || Boolean(item.replacedGroupIds?.some(id => hidden.has(id)))
    || Boolean(item.legacyVisibility?.length && item.legacyVisibility.every(view =>
      hidden.has(view.id) || view.groups.some(id => hidden.has(id))))
    || Boolean(item.replacedItemIds?.length && item.replacedItemIds.every(id => hidden.has(id)));
}

/** Rank before deduplicating so an exact page label wins over a parent alias. */
export function searchNavResults(items: NavSearchResult[], query: string): NavSearchResult[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const terms = normalized.split(/\s+/);
  const ranked = items
    .filter(item => {
      const text = `${item.path} ${item.description ?? ''} ${item.href}`.toLowerCase();
      return terms.every(term => text.includes(term));
    })
    .map(item => {
      const label = item.label.toLowerCase();
      const rank = label === normalized ? 0 : label.startsWith(normalized) ? 1
        : terms.every(term => label.includes(term)) ? 2
        : item.description?.toLowerCase().includes(normalized) ? 3 : 4;
      return { item, rank };
    })
    .sort((a, b) => a.rank - b.rank);
  const seen = new Set<string>();
  return ranked.flatMap(({ item }) => {
    const key = `${Boolean(item.external)}:${item.href}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [item];
  });
}

/**
 * Task groups share their order with the home page. Detailed catalog pages stay
 * searchable, keeping their original IDs for saved favorites and visibility.
 */
export function mapAreasToNavGroups(areas: NavArea[]): NavGroupModel[] {
  const slug = (value: string) => value.toLowerCase().replace(/\s+/g, '-');
  const idFor = (item: NavChild | NavSubPage) => `power-${slug(item.formerName ?? item.name)}`;
  return areas.flatMap(area => {
    const catalog: Array<{ item: NavItemModel; groups: string[] }> = [];
    const collect = (entries: NavChild[], ancestors: string[]) => entries.forEach(entry => {
      if (entry.href) catalog.push({
        item: { id: idFor(entry), label: entry.name, href: entry.href, description: entry.description, icon: entry.icon },
        groups: ancestors,
      });
      if (entry.children) collect(entry.children, [...ancestors, idFor(entry)]);
    });
    collect(area.catalogSubpages ?? area.subpages ?? [], ['power-platform']);
    return (area.subpages ?? []).map(section => ({
      id: section.id ?? slug(section.name),
      label: section.name,
      description: section.description,
      items: (section.children ?? []).map(entry => {
        const workspace = NAVIGATION_WORKSPACES.find(item => item.id === entry.workspace);
        const members = workspace?.members ?? (entry.href ? [entry.href] : []);
        const originals = catalog.filter(old => old.item.href && members.includes(old.item.href));
        return {
          id: workspace ? `workspace-${workspace.id}` : idFor(entry),
          label: entry.name, href: entry.href, description: entry.description, icon: entry.icon,
          matchHrefs: workspace?.members,
          searchChildren: workspace ? originals.map(old => old.item) : undefined,
          legacyVisibility: originals.map(old => ({ id: old.item.id, groups: old.groups })),
        };
      }),
    })).filter(group => group.items.length > 0);
  });
}

/**
 * Default favorites (used when localStorage is empty)
 */
export const DEFAULT_FAVORITES = [
  'power-environments',
  'power-copilot-studio-agents',
  'power-human-review-queue',
];

export const DEFAULT_COLLAPSED_GROUPS = [
  ...TASK_GROUP_IDS,
];
