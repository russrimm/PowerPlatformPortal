import "server-only"

import { cache } from "react"
import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"

export const verifySession = cache(async () => {
  const session = await auth()
  return session?.user ? session : null
})

export const getAuthenticatedUser = cache(async () => {
  const session = await verifySession()
  if (!session?.user) {
    redirect("/")
  }
  return session.user
})
