export const ENV_STYLES: Record<string, { bgColor: string; textColor: string; logBarColor: string }> = {
  Production: { bgColor: '#047857', textColor: 'text-white', logBarColor: 'bg-yellow-400' },
  Sandbox:    { bgColor: '#5B5FC7', textColor: 'text-white', logBarColor: 'bg-yellow-400' },
  Developer:  { bgColor: '#0078D4', textColor: 'text-white', logBarColor: 'bg-yellow-400' },
  Teams:      { bgColor: '#6264A7', textColor: 'text-white', logBarColor: 'bg-yellow-400' },
  Trial:      { bgColor: '#D13438', textColor: 'text-white', logBarColor: 'bg-yellow-400' },
  Default:    { bgColor: '#6B7280', textColor: 'text-white', logBarColor: 'bg-yellow-400' },
}

export const ENV_TYPE_ORDER: Record<string, number> = {
  Production: 1,
  Sandbox: 2,
  Developer: 3,
  Trial: 4,
  SubscriptionBasedTrial: 5,
  Teams: 6,
  Default: 7,
}
