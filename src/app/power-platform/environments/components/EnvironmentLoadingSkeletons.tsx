import React from 'react'

export function EnvironmentCardSkeleton() {
  return (
    <div className="portal-card rounded-2xl border border-white/10 overflow-hidden animate-pulse flex flex-col">
      <div className="px-4 py-3">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0 space-y-2">
            <div className="h-5 bg-(--portal-standard-border)/70 rounded w-3/4"></div>
            <div className="h-5 w-24 bg-(--portal-standard-border)/70 rounded-full"></div>
          </div>
          <div className="flex flex-col gap-1 items-center flex-shrink-0 mt-7">
            <div className="h-5 w-20 bg-(--portal-standard-border)/70 rounded-full"></div>
            <div className="h-5 w-24 bg-(--portal-standard-border)/70 rounded-full"></div>
          </div>
          <div className="flex flex-col gap-1 items-end flex-shrink-0">
            <div className="h-5 w-20 bg-(--portal-standard-border)/70 rounded"></div>
            <div className="h-5 w-24 bg-(--portal-standard-border)/70 rounded"></div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function SummarySkeleton() {
  const block = 'bg-(--portal-standard-border)/70 rounded'
  return (
    <div className="space-y-6 mb-2 animate-pulse">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-2">
          <div className={`h-6 w-56 ${block}`}></div>
          <div className={`h-4 w-80 ${block}`}></div>
        </div>
        <div className="portal-card flex items-center gap-3 px-4 py-3 rounded-xl border border-white/10">
          <div className="space-y-2">
            <div className={`h-3 w-24 ${block}`}></div>
            <div className={`h-4 w-20 ${block}`}></div>
          </div>
          <div className={`h-10 w-10 rounded-lg ${block}`}></div>
        </div>
      </div>

      <div className="portal-card rounded-xl border border-white/10 p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-2">
            <div className={`h-3 w-32 ${block}`}></div>
            <div className={`h-8 w-20 ${block}`}></div>
          </div>
          <div className="flex gap-4 flex-wrap lg:flex-nowrap">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className={`h-14 w-44 rounded-xl ${block}`}></div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {[1, 2, 3].map((i) => (
          <div key={i} className="portal-card rounded-xl border border-white/10 p-5">
            <div className="flex items-center gap-3 mb-4">
              <div className={`h-8 w-8 rounded-lg ${block}`}></div>
              <div className="space-y-2">
                <div className={`h-3 w-32 ${block}`}></div>
                <div className={`h-3 w-24 ${block}`}></div>
              </div>
            </div>
            <div className={`h-40 rounded-lg ${block}`}></div>
          </div>
        ))}
      </div>
    </div>
  )
}
