import { z } from 'zod'

import { GuidSchema } from '@/lib/schemas/primitives'
import { dataverseUrlSchema, normalizeDataverseUrl, ODATA_SELECT_RE } from '@/lib/validators'

/**
 * Dataverse row IDs are GUIDs by shape but not RFC 4122 UUIDs by content: many
 * are sequential (COMB) values whose version and variant nibbles fall outside
 * the ranges the RFC reserves. Zod 4 tightened `z.string().uuid()` to enforce
 * those nibbles, so it rejects real record IDs and the caller sees an opaque
 * "Invalid request" instead of their record. Use the lenient `GuidSchema` shape
 * check.
 */

const DATAVERSE_IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9_]{0,127}$/
const DATAVERSE_RECORD_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,127}(?:@odata\.bind)?$/
const SAFE_EXPAND_RE = /^[A-Za-z0-9_(),=$; '.]+$/
const ETAG_RE = /^(?:\*|W\/"[^"\r\n]{1,200}"|"[^"\r\n]{1,200}")$/
const MAX_SERIALIZED_PARAMETERS = 1_000_000

const DataverseIdentifierSchema = z.string().regex(DATAVERSE_IDENTIFIER_RE)
const NormalizedDataverseUrlSchema = dataverseUrlSchema.transform((value) => normalizeDataverseUrl(value) ?? value)

const ParametersSchema = z
  .record(DataverseIdentifierSchema, z.unknown())
  .superRefine((parameters, context) => {
    if (Object.keys(parameters).length > 100) {
      context.addIssue({ code: 'custom', message: 'At most 100 parameters are allowed' })
    }

    try {
      if (JSON.stringify(parameters).length > MAX_SERIALIZED_PARAMETERS) {
        context.addIssue({ code: 'custom', message: 'Parameters payload is too large' })
      }
    } catch {
      context.addIssue({ code: 'custom', message: 'Parameters must be JSON serializable' })
    }
  })

const RecordDataSchema = z
  .record(z.string().regex(DATAVERSE_RECORD_KEY_RE), z.unknown())
  .superRefine((data, context) => {
    if (Object.keys(data).length > 100) {
      context.addIssue({ code: 'custom', message: 'At most 100 record properties are allowed' })
    }

    try {
      if (JSON.stringify(data).length > MAX_SERIALIZED_PARAMETERS) {
        context.addIssue({ code: 'custom', message: 'Record payload is too large' })
      }
    } catch {
      context.addIssue({ code: 'custom', message: 'Record data must be JSON serializable' })
    }
  })

export const DataverseExecuteRequestSchema = z
  .object({
    type: z.enum(['action', 'function']),
    name: DataverseIdentifierSchema,
    bound: z.boolean().optional().default(false),
    entitySet: DataverseIdentifierSchema.optional(),
    recordId: GuidSchema.optional(),
    parameters: ParametersSchema.optional(),
    instanceUrl: dataverseUrlSchema,
  })
  .superRefine((value, context) => {
    if (value.bound && (!value.entitySet || !value.recordId)) {
      context.addIssue({
        code: 'custom',
        message: 'Bound operations require entitySet and recordId',
      })
    }

    if (
      value.type === 'function' &&
      value.parameters &&
      Object.values(value.parameters).some(
        (parameter) =>
          parameter !== null &&
          !['string', 'number', 'boolean'].includes(typeof parameter),
      )
    ) {
      context.addIssue({
        code: 'custom',
        path: ['parameters'],
        message: 'Function parameters must be strings, numbers, booleans, or null',
      })
    }
  })

export const DataverseOperationRequestSchema = z.object({
  operation: z.enum([
    'create',
    'update',
    'delete',
    'associate',
    'disassociate',
    'upsert',
    'retrieve',
    'updateProperty',
    'retrieveProperty',
  ]),
  entitySet: DataverseIdentifierSchema,
  id: GuidSchema.optional(),
  data: RecordDataSchema.optional(),
  property: DataverseIdentifierSchema.optional(),
  value: z.unknown().optional(),
  navigationProperty: DataverseIdentifierSchema.optional(),
  relatedEntitySet: DataverseIdentifierSchema.optional(),
  relatedId: GuidSchema.optional(),
  instanceUrl: dataverseUrlSchema,
  select: z.string().regex(ODATA_SELECT_RE).max(2000).optional(),
  expand: z.string().regex(SAFE_EXPAND_RE).max(2000).optional(),
  ifMatch: z.string().regex(ETAG_RE).optional(),
  ifNoneMatch: z.literal('*').optional(),
  prefer: z.enum(['return=representation', 'return=minimal']).optional(),
})

export const DataverseTableDataUpdateSchema = z.object({
  instanceUrl: NormalizedDataverseUrlSchema,
  logicalName: DataverseIdentifierSchema,
  recordId: GuidSchema,
  data: RecordDataSchema,
})

export type DataverseExecuteRequest = z.infer<typeof DataverseExecuteRequestSchema>
export type DataverseOperationRequest = z.infer<typeof DataverseOperationRequestSchema>
export type DataverseTableDataUpdateRequest = z.infer<typeof DataverseTableDataUpdateSchema>
