import { z } from 'zod'

import { dataverseUrlSchema } from '@/lib/validators'

export const MAX_DATAVERSE_BATCH_REQUESTS = 100

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const CONTROL_CHARACTER_RE = /[\x00-\x1f\x7f]/
const FORBIDDEN_BATCH_HEADERS = new Set([
  'authorization',
  'connection',
  'content-length',
  'cookie',
  'host',
  'proxy-authorization',
  'set-cookie',
  'transfer-encoding',
])

export function isSafeDataverseBatchPath(value: string): boolean {
  return (
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.includes('\\') &&
    !value.includes('..') &&
    !CONTROL_CHARACTER_RE.test(value)
  )
}

const BatchHeadersSchema = z
  .record(
    z.string().regex(HEADER_NAME_RE).max(128),
    z.string().max(4096).refine((value) => !CONTROL_CHARACTER_RE.test(value), {
      message: 'Header values cannot contain control characters',
    }),
  )
  .superRefine((headers, context) => {
    for (const name of Object.keys(headers)) {
      if (FORBIDDEN_BATCH_HEADERS.has(name.toLowerCase())) {
        context.addIssue({
          code: 'custom',
          path: [name],
          message: `Header ${name} cannot be supplied by the client`,
        })
      }
    }
  })

export const DataverseBatchRequestSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  requests: z
    .array(
      z.object({
        id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
        method: z.enum(['GET', 'POST', 'PATCH', 'DELETE']),
        url: z.string().min(1).max(2048).refine(isSafeDataverseBatchPath, {
          message: 'Batch URLs must be environment-relative paths without control characters',
        }),
        headers: BatchHeadersSchema.optional(),
        body: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(MAX_DATAVERSE_BATCH_REQUESTS)
    .superRefine((requests, context) => {
      const ids = new Set<string>()
      requests.forEach(({ id }, index) => {
        if (ids.has(id)) {
          context.addIssue({
            code: 'custom',
            path: [index, 'id'],
            message: 'Batch request IDs must be unique',
          })
        }
        ids.add(id)
      })
    }),
})

export type DataverseBatchRequest = z.infer<typeof DataverseBatchRequestSchema>

export const DataverseBatchItemResultSchema = z.object({
  id: z.string(),
  inputIndex: z.number().int().nonnegative(),
  success: z.boolean(),
  outcome: z.enum(['success', 'failure', 'rolled_back', 'skipped', 'unparseable']),
  status: z.number().int().min(200).max(599).nullable(),
  statusText: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.unknown().optional(),
})

export const DataverseBatchResultSchema = z.object({
  success: z.boolean(),
  outcome: z.enum(['success', 'failure', 'partial', 'unparseable']),
  changesetOutcome: z.enum(['not_present', 'committed', 'rolled_back', 'unparseable']),
  changesetErrorStatus: z.number().int().min(300).max(599).nullable(),
  totalRequests: z.number().int().positive(),
  responses: z.array(DataverseBatchItemResultSchema),
})

export type DataverseBatchItemResult = z.infer<typeof DataverseBatchItemResultSchema>
export type DataverseBatchResult = z.infer<typeof DataverseBatchResultSchema>
