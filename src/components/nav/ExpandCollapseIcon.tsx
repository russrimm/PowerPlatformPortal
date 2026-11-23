import { MinusIcon, PlusIcon } from '@heroicons/react/24/outline';

/**
 * Plus while a menu section is collapsed, minus while it is open. The owning
 * button's `aria-expanded` conveys the state to assistive technology.
 */
export default function ExpandCollapseIcon({ expanded }: { expanded: boolean }) {
  const Icon = expanded ? MinusIcon : PlusIcon;
  return <Icon className="h-4 w-4 shrink-0" aria-hidden="true" data-nav-expand-icon={expanded ? 'collapse' : 'expand'} />;
}
