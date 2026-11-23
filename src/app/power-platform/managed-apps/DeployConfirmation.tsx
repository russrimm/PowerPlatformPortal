'use client'

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import type { DeploymentReview } from './useManagedApps'

interface Props {
  review: DeploymentReview | null
  onClose: () => void
  onConfirm: (review: DeploymentReview) => void
  returnFocus: () => void
}

export default function DeployConfirmation({ review, onClose, onConfirm, returnFocus }: Props) {
  return (
    <AlertDialog open={review !== null} onOpenChange={open => { if (!open) onClose() }}>
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={event => {
        event.preventDefault()
        returnFocus()
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>Deploy this reviewed app?</AlertDialogTitle>
          <AlertDialogDescription>
            This builds the reviewed source, creates a hosted app, and deploys it using the enrolled
            worker account. The generated app runs outside Portal 360°. Generation is not a security
            review. No connectors, backend, or sharing grants will be provisioned.
            Browser networking is not blocked: generated code can make external requests with
            the App Player identity or app-local data it can access. Build isolation does not
            prevent this at runtime.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {review && (
          <dl className="space-y-2 px-6 pt-4 text-sm">
            <div><dt className="font-semibold">App</dt><dd className="break-words">{review.displayName}</dd></div>
            <div><dt className="font-semibold">App record ID</dt><dd className="break-all">{review.id}</dd></div>
            <div><dt className="font-semibold">Target environment</dt><dd className="break-words">{review.environmentName}</dd></div>
            <div><dt className="font-semibold">Environment ID</dt><dd className="break-all">{review.environmentId}</dd></div>
            <div><dt className="font-semibold">Reviewed revision</dt><dd className="break-all font-mono">{review.revision}</dd></div>
          </dl>
        )}
        <AlertDialogFooter>
          <AlertDialogAction onClick={() => { if (review) onConfirm(review) }}>Confirm deployment</AlertDialogAction>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
