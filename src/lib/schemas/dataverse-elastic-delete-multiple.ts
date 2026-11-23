import { z } from 'zod'

import { GuidSchema } from './primitives'

export const DataverseElasticDeleteMultipleSchema = z
  .object({
    instanceUrl: z.string().url(),
    entitySetName: z.string().min(1).max(200).trim(),
    tableLogicalName: z.string().min(1).max(200).trim(),
    primaryIdAttribute: z.string().min(1).max(200).trim(),
    rows: z
      .array(
        z.object({
          id: GuidSchema,
          partitionid: z.string().min(1).max(1024).trim().optional(),
        })
      )
      .min(1)
      .max(1000),
  })
  .strict()

export type DataverseElasticDeleteMultipleInput = z.infer<
  typeof DataverseElasticDeleteMultipleSchema
>
