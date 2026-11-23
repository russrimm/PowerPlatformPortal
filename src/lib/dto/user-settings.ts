export interface UserSettingsInput {
  settings: Record<string, unknown>
}

export interface StoredUserSettings extends UserSettingsInput {
  id: string
  userId: string
  tenantId: string
  createdAt: string
  updatedAt: string
}
