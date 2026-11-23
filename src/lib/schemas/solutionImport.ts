import { z } from 'zod'

import { dataverseUrlSchema } from '@/lib/validators'

const MAX_SOLUTION_ARCHIVE_BASE64_LENGTH = 140_000_000
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

export const SolutionImportRequestSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  customizationFile: z
    .string()
    .min(4)
    .max(MAX_SOLUTION_ARCHIVE_BASE64_LENGTH)
    .refine((value) => value.length % 4 === 0 && BASE64_RE.test(value), {
      message: 'customizationFile must be valid base64',
    }),
  importJobId: z.string().uuid(),
  overwriteUnmanagedCustomizations: z.boolean().optional().default(false),
  publishWorkflows: z.boolean().optional().default(true),
  convertToManaged: z.boolean().optional().default(false),
  skipProductUpdateDependencies: z.boolean().optional().default(false),
  holdingSolution: z.boolean().optional().default(false),
})
