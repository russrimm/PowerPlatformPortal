import { z } from 'zod'

import { isValidDataverseUrl } from '@/lib/validators'

import { GuidSchema } from './primitives'

export const DataverseElasticDeleteMultipleSchema = z
  .object({
    // The bearer token is sent to this host, so it must be a canonical Dataverse URL.
    instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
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
