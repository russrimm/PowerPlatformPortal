import { z } from "zod"

const MAX_SETTINGS_KEYS = 50
const MAX_SETTINGS_KEY_LENGTH = 128
const MAX_SETTINGS_VALUE_CHARS = 32_768
const MAX_NAV_PREFERENCE_IDS = 300
const MAX_NAV_PREFERENCE_ID_LENGTH = 160

const NavPreferenceIdSchema = z.string().min(1).max(MAX_NAV_PREFERENCE_ID_LENGTH)
const NavPreferenceIdsSchema = z.array(NavPreferenceIdSchema).max(MAX_NAV_PREFERENCE_IDS)

export const NavPreferencesSchema = z.object({
  favorites: NavPreferenceIdsSchema.optional(),
  collapsedGroups: NavPreferenceIdsSchema.optional(),
  expandedItems: NavPreferenceIdsSchema.optional(),
  hiddenItems: NavPreferenceIdsSchema.optional(),
  isPinned: z.boolean().optional(),
}).strict()

export const UserSettingsSchema = z.object({
  settings: z.record(z.string().min(1).max(MAX_SETTINGS_KEY_LENGTH), z.unknown()),
}).superRefine((value, ctx) => {
  const keys = Object.keys(value.settings)
  if (keys.length > MAX_SETTINGS_KEYS) {
    ctx.addIssue({
      code: "custom",
      path: ["settings"],
      message: `Settings cannot contain more than ${MAX_SETTINGS_KEYS} top-level keys.`,
    })
  }

  for (const [key, setting] of Object.entries(value.settings)) {
    if (key === "navPreferences") {
      const navResult = NavPreferencesSchema.safeParse(setting)
      if (!navResult.success) {
        for (const issue of navResult.error.issues) {
          ctx.addIssue({
            ...issue,
            path: ["settings", "navPreferences", ...issue.path],
          })
        }
      }
    }

    try {
      if (JSON.stringify(setting).length > MAX_SETTINGS_VALUE_CHARS) {
        ctx.addIssue({
          code: "custom",
          path: ["settings", key],
          message: `Setting value cannot exceed ${MAX_SETTINGS_VALUE_CHARS} serialized characters.`,
        })
      }
    } catch {
      ctx.addIssue({
        code: "custom",
        path: ["settings", key],
        message: "Setting value must be JSON-serializable.",
      })
    }
  }
})
