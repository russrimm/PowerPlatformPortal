type KpiCard = {
  label: string
  value: number
}

type AnalyticsKpiGridProps = {
  cards: KpiCard[]
  loading: boolean
  environmentLoading: boolean
}

export default function AnalyticsKpiGrid({ cards, loading, environmentLoading }: AnalyticsKpiGridProps) {
  return (
    <div className="grid grid-cols-2 gap-3 md:gap-4 md:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-11">
      {cards.map((card) => (
        <section key={card.label} className="portal-card rounded-2xl border p-3 md:p-4 flex min-h-[8.5rem] flex-col">
          <p className="min-h-[2.5rem] text-xs leading-5 text-(--portal-standard-muted)">{card.label}</p>
          <p className="mt-auto text-2xl font-bold text-(--portal-standard-text)">
            {loading || environmentLoading ? '...' : card.value}
          </p>
        </section>
      ))}
    </div>
  )
}
