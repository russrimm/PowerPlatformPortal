'use client'

import Link from 'next/link'

import { usePosture } from '@/app/power-platform/PostureProvider'
import { HOME_JOBS, type HomeJob } from '@/lib/home-jobs'

const LINK = 'inline-flex min-h-8 items-center underline-offset-2 hover:underline'

function PendingBadge({ pending }: { pending: number }) {
  return (
    <span
      className={`portal-pill inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
        pending > 0 ? 'border-(--portal-standard-warning-text)/60 text-(--portal-standard-warning-text)' : 'portal-standard-muted'
      }`}
    >
      {pending > 0 ? `${pending.toLocaleString('en-US')} pending` : 'None waiting'}
    </span>
  )
}

function JobCard({ job, pendingReviews }: { job: HomeJob; pendingReviews: number | null }) {
  return (
    <li className="portal-card flex min-w-0 flex-col rounded-xl border p-4">
      <h3 className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-base font-semibold">
        <Link href={job.href} prefetch={false} className={`${LINK} min-w-0 gap-1 text-(--portal-standard-text)`}>
          {job.title}
          <span aria-hidden="true">&rarr;</span>
        </Link>
        {/* A count is shown only when the check ran, so an unreadable queue never looks empty. */}
        {job.badge === 'pending-reviews' && pendingReviews !== null && <PendingBadge pending={pendingReviews} />}
      </h3>
      <p className="portal-standard-muted mt-1 text-sm">{job.description}</p>
      {job.links.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {job.links.map(link => (
            <li key={link.href}>
              <Link href={link.href} prefetch={false} className={`${LINK} text-(--portal-standard-info-text)`}>
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

/** Verb-first jobs for a daily admin. `pendingReviews` is null until that check has answered with data. */
export function JobCards({ pendingReviews }: { pendingReviews: number | null }) {
  return (
    <section aria-labelledby="jobs-heading" className="mb-10">
      <h2 id="jobs-heading" className="text-lg font-semibold">What do you want to do?</h2>
      <p className="portal-standard-muted mb-4 mt-1 text-sm">Start from the job. Each card opens the page that does it.</p>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {HOME_JOBS.map(job => <JobCard key={job.id} job={job} pendingReviews={pendingReviews} />)}
      </ul>
    </section>
  )
}

export function WhatToDo() {
  const { signals } = usePosture()
  const review = signals.review
  return <JobCards pendingReviews={review?.status === 'ok' ? review.pending : null} />
}
