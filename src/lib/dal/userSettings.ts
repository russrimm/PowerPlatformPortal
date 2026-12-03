import "server-only"

import type { Session } from "next-auth"
import { verifySession } from "@/lib/dal/session"
import { getCosmosContainers, getCosmosTenantId } from "@/lib/cosmos/cosmosClient"
import type { StoredUserSettings, UserSettingsInput } from "@/lib/dto/user-settings"
import { UserSettingsSchema } from "@/lib/schemas/user-settings"
import { getOperatorTenantId, normalizeGuid } from "@/lib/identity"

/**
 * Partition key for a user's settings. Identities from the operator tenant keep
 * the email key they have always used, so existing settings stay readable. Any
 * other identity is keyed by its verified (tenant, object ID), because the same
 * email asserted by another tenant is not the same person.
 */
function settingsKey(session: Session | null): string | null {
  const email = session?.user?.email
  const tenantId = normalizeGuid(session?.user?.tenantId)
  const objectId = normalizeGuid(session?.user?.objectId)
  if (!email || !tenantId || !objectId) return null
  return tenantId === getOperatorTenantId() ? email : `${tenantId}:${objectId}`
}

async function readExistingUserSettings(
  userSettingsContainer: Awaited<ReturnType<typeof getCosmosContainers>>["userSettingsContainer"],
  userId: string,
): Promise<StoredUserSettings | null> {
  try {
    const { resource } = await userSettingsContainer.item(userId, userId).read<StoredUserSettings>()
    return resource ?? null
  } catch (error) {
    if ((error as { code?: number }).code !== 404) {
      throw error
    }
    return null
  }
}

export async function getUserSettings() {
  const session = await verifySession()
  const userId = settingsKey(session)
  if (!userId) {
    throw new Error("Unauthorized")
  }

  const { userSettingsContainer } = await getCosmosContainers()
  const tenantId = getCosmosTenantId()

  const stored = await readExistingUserSettings(userSettingsContainer, userId)
  if (stored) {
    return {
      ok: true,
      data: stored,
    }
  }

  const now = new Date().toISOString()
  const fallback: StoredUserSettings = {
    id: userId,
    userId,
    tenantId,
    settings: {},
    createdAt: now,
    updatedAt: now,
  }

  return {
    ok: true,
    data: fallback,
  }
}

export async function upsertUserSettings(input: UserSettingsInput) {
  const session = await verifySession()
  const userId = settingsKey(session)
  if (!userId) {
    throw new Error("Unauthorized")
  }

  const parsed = UserSettingsSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.flatten(),
    }
  }

  const { userSettingsContainer } = await getCosmosContainers()
  const tenantId = getCosmosTenantId()
  const now = new Date().toISOString()
  const existing = await readExistingUserSettings(userSettingsContainer, userId)
  const mergedSettings = {
    ...(existing?.settings ?? {}),
    ...parsed.data.settings,
  }

  const nextSettings: StoredUserSettings = {
    id: userId,
    userId,
    tenantId,
    settings: mergedSettings,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }

  const { resource } = await userSettingsContainer.items.upsert(nextSettings)

  return {
    ok: true,
    data: resource ?? nextSettings,
  }
}
