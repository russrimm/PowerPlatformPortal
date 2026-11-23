import { z } from 'zod'

import { GuidSchema } from '@/lib/schemas/primitives'

const LooseObjectSchema = z.record(z.string().max(256), z.unknown())
const IsoDaySpanSchema = z.string().regex(/^P\d{1,3}D$/, 'Invalid timespan')
const DateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
const JsonScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()])
const JsonArrayRowSchema = z.array(z.union([JsonScalarSchema, LooseObjectSchema, z.array(z.unknown())])).max(256)
const ChatContentPartSchema = z.union([
  z.string().max(4000),
  z.object({
    type: z.string().max(32).optional(),
    text: z.string().max(4000).optional(),
  }).catchall(z.unknown()),
])

const ChatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool', 'developer']),
  content: z.union([z.string().max(8000), z.array(ChatContentPartSchema).max(20)]),
})

export const AiRecommendationsRequestSchema = z.object({
  exceptions: z.array(LooseObjectSchema).max(1000).optional(),
  dependencies: z.array(LooseObjectSchema).max(1000).optional(),
  requests: z.array(LooseObjectSchema).max(1000).optional(),
  appName: z.string().max(256).optional(),
  dataType: z.enum(['exceptions', 'dependencies', 'requests']).optional(),
})

export const AiCostAssessmentRequestSchema = z.object({
  costData: z.array(JsonArrayRowSchema).max(1000).optional(),
  topExpenses: z.array(LooseObjectSchema).max(50).optional(),
  currency: z.string().max(16).optional(),
  period: z.string().max(64).optional(),
  dateRange: z.object({
    start: DateOnlySchema.optional(),
    end: DateOnlySchema.optional(),
  }).optional(),
})

export const IncidentAssistantRequestSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().max(8000),
  })).max(100).optional(),
  action: z.enum(['question', 'generate_description']).optional(),
  category: z.string().max(128).optional(),
})

export const ServiceHealthSummaryRequestSchema = z.object({
  issues: z.array(z.object({
    title: z.string().max(512).optional(),
    service: z.string().max(256).optional(),
    status: z.string().max(128).optional(),
    startDateTime: z.string().max(64).optional(),
    impactDescription: z.string().max(4000).optional(),
  })).max(100).optional(),
})

export const AnalyzeFlowRequestSchema = z.object({
  flowDefinition: z.unknown().optional(),
  flowName: z.string().max(256).optional(),
})

export const ApplicationInsightsMetricsRequestSchema = z.object({
  appId: GuidSchema.optional(),
  timespan: IsoDaySpanSchema.optional(),
})

export const ApplicationInsightsScanRequestSchema = z.object({
  appId: GuidSchema.optional(),
  timespan: IsoDaySpanSchema.optional(),
})

export const AzureAiChatRequestSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().max(8000),
  })).max(100).optional(),
  max_completion_tokens: z.number().int().min(1).max(16384).optional(),
  max_tokens: z.number().int().min(1).max(16384).optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
})

export const ChatAoaiRequestSchema = AzureAiChatRequestSchema

export const PortalChatRequestSchema = z.object({
  confirmAction: z.string().max(8192).optional(),
  messages: z.array(ChatMessageSchema).max(100).optional(),
  screenContext: z.string().max(8000).optional(),
  pageContext: z.object({
    title: z.string().max(256).optional(),
    url: z.string().max(2048).optional(),
    pageHeading: z.string().max(256).optional(),
    mainContent: z.string().max(8000).optional(),
    tables: z.array(z.unknown()).max(20).optional(),
  }).catchall(z.unknown()).optional(),
})

export const DeviceManagementReportExportSchema = z.object({
  reportName: z.string().max(128).optional(),
  filter: z.string().max(2000).optional(),
  select: z.array(z.string().min(1).max(128)).max(200).optional(),
  format: z.enum(['csv', 'json']).optional(),
  localizationType: z.string().max(64).optional(),
})

export const CopilotRetrievalRequestSchema = z.object({
  queryString: z.string().max(1500).optional(),
  dataSource: z.enum(['sharePoint', 'oneDriveBusiness', 'externalItem']).optional(),
  dataSourceConfiguration: LooseObjectSchema.optional(),
  filterExpression: z.string().max(4000).optional(),
  resourceMetadata: z.array(z.string().min(1).max(128)).max(50).optional(),
  maximumNumberOfResults: z.number().int().min(1).max(25).optional(),
  includeThumbnails: z.boolean().optional(),
})

export const CompareDocumentsRequestSchema = z.object({
  document1: z.object({
    name: z.string().max(255).optional(),
    content: z.string().max(250_000).optional(),
  }).optional(),
  document2: z.object({
    name: z.string().max(255).optional(),
    content: z.string().max(250_000).optional(),
  }).optional(),
})

export const WindowsUpdatesEnrichRequestSchema = z.object({
  entry: LooseObjectSchema.optional(),
})

export const GraphMePhotoUploadSchema = z.object({
  contentType: z.enum(['image/jpeg', 'image/jpg', 'image/png', 'image/gif']),
  byteLength: z.number().int().min(1).max(4 * 1024 * 1024),
})

export const VivaDatasetUploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  fileSize: z.number().int().min(1).max(220 * 1024 * 1024),
  partitionId: z.string().max(128).optional(),
  queryId: z.string().max(128).optional(),
})
