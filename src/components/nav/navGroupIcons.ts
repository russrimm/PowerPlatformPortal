import type React from 'react';
import {
  BoltIcon, CircleStackIcon, CurrencyDollarIcon, ServerIcon, ShieldCheckIcon, SparklesIcon, Squares2X2Icon,
} from '@heroicons/react/24/outline';

type IconComponent = React.ComponentType<React.SVGProps<SVGSVGElement>>;

const GROUP_ICONS: Record<string, IconComponent> = {
  agents: SparklesIcon,
  environments: ServerIcon,
  'apps-flows': BoltIcon,
  'data-access': CircleStackIcon,
  governance: ShieldCheckIcon,
  'costs-usage': CurrencyDollarIcon,
};

/** Group icons appear in the section header and in the collapsed rail. */
export function navGroupIcon(groupId: string): IconComponent {
  return GROUP_ICONS[groupId] ?? Squares2X2Icon;
}
