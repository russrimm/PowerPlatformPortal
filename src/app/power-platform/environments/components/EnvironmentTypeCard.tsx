interface EnvironmentTypeCardProps {
  name: string
  count: number
  color: string
}

export function EnvironmentTypeCard({ name, count }: EnvironmentTypeCardProps) {
  const colorMap: Record<string, { 
    bg: string
    text: string
    dot: string
    border: string
  }> = {
    Production: { 
      bg: 'bg-(--portal-standard-success-text)/10', 
      text: 'text-(--portal-standard-success-text)', 
      dot: 'bg-green-400',
      border: 'border-(--portal-standard-success-text)/20'
    },
    Sandbox: { 
      bg: 'bg-(--portal-standard-warning-text)/10', 
      text: 'text-(--portal-standard-warning-text)', 
      dot: 'bg-amber-400',
      border: 'border-(--portal-standard-warning-text)/20'
    },
    Developer: { 
      bg: 'bg-portal-accent-cyan-bg', 
      text: 'text-portal-accent-cyan-fg', 
      dot: 'bg-portal-accent-cyan-chart',
      border: 'border-portal-accent-cyan-border'
    },
    Teams: { 
      bg: 'bg-(--portal-standard-info-text)/10', 
      text: 'text-(--portal-standard-info-text)', 
      dot: 'bg-blue-400',
      border: 'border-(--portal-standard-info-text)/20'
    },
    Trial: { 
      bg: 'bg-(--portal-standard-danger-text)/10', 
      text: 'text-(--portal-standard-danger-text)', 
      dot: 'bg-red-400',
      border: 'border-(--portal-standard-danger-text)/20'
    },
  }

  const colors = colorMap[name] || { 
    bg: 'bg-neutral-500/10', 
    text: 'text-neutral-300', 
    dot: 'bg-neutral-400',
    border: 'border-neutral-500/20'
  }

  return (
    <div
      className={`${colors.bg} border ${colors.border} rounded-md px-2 py-1 flex items-center gap-1.5`}
      aria-label={`${name} environments: ${count}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${colors.dot}`}></span>
      <span className="text-[11px] font-medium text-(--portal-standard-text) truncate">{name}</span>
      <span className={`text-xs font-bold ${colors.text} tabular-nums shrink-0`}>
        {count}
      </span>
    </div>
  )
}
