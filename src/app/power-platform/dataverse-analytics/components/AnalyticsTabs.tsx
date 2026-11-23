type TabItem = {
  id: string
  label: string
}

type AnalyticsTabsProps = {
  tabs: TabItem[]
  activeTab: string
  onChange: (tabId: string) => void
}

export default function AnalyticsTabs({ tabs, activeTab, onChange }: AnalyticsTabsProps) {
  return (
    <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Analytics views">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          aria-pressed={activeTab === tab.id}
          className={`rounded-full px-3 py-1.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--portal-standard-focus) ${
            activeTab === tab.id
              ? 'bg-(--portal-standard-action) text-white'
              : 'border border-(--portal-standard-border) bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}
