import { z } from 'zod'

import { createNonEmptyRecordSchema, GuidSchema, RelativeODataIdSchema } from './primitives'

const NonEmptyRecordSchema = createNonEmptyRecordSchema('Expected at least one field to upsert')

export const DataverseElasticUpsertMultipleSchema = z
  .object({
    instanceUrl: z.string().url(),
    entitySetName: z.string().min(1).max(200).trim(),
    tableLogicalName: z.string().min(1).max(200).trim(),
    // Only required when using id/partitionid identification rather than @odata.id.
    primaryIdAttribute: z.string().min(1).max(200).trim().optional(),
    rows: z
      .array(
        z.union([
          z.object({
            odataId: RelativeODataIdSchema,
            data: NonEmptyRecordSchema,
          }),
          z.object({
            id: GuidSchema,
            partitionid: z.string().min(1).max(1024).trim().optional(),
            data: NonEmptyRecordSchema,
          }),
        ])
      )
      .min(1)
      .max(1000),
  })
  .strict()

export type DataverseElasticUpsertMultipleInput = z.infer<
  typeof DataverseElasticUpsertMultipleSchema
>
