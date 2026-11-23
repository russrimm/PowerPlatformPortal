import PaygGuardrailsClient from './PaygGuardrailsClient'

export const metadata = {
  title: 'Pay-as-you-go Guardrails',
}

/**
 * Server component so the route can export `metadata`.
 *
 * The page header is rendered inside the client component on purpose:
 * `PageHeader` is a client component and its `icon` prop is a React component
 * (a function), which cannot be serialized across the server → client
 * boundary. Passing it from here throws "Functions cannot be passed directly to
 * Client Components" and drops the whole page into the section error boundary.
 */
export default function PaygGuardrailsPage() {
  return <PaygGuardrailsClient />
}
