/**
 * Returns true for OpenAI reasoning models (o1, o3, o4-mini, etc.) that do not
 * support the `temperature` parameter (they only accept the default value of 1).
 */
export function isReasoningModel(model: string): boolean {
  return /^o\d/i.test(model.trim())
}
