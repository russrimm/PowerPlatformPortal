import 'server-only'

import type { Session } from 'next-auth'
import { NextResponse } from 'next/server'

import { saveAuditLogBatchForActor } from '@/lib/dal/auditLogs'
import type { AuditLogBatchInput } from '@/lib/dto/audit-log'
import { getChangeFreezeAuditDetails } from '@/lib/changeFreeze'
import { resolveRegisteredTenantId } from '@/lib/dal/authorized-tenant'
import { verifySession } from '@/lib/dal/session'
import { recordStorageFailure, recordStorageSuccess } from '@/lib/storageHealth/stateTracker'

type SensitiveActionInput = {
  request?: Request
  session?: Session | null
  operation: string
  service: string
  resultStatus: 'success' | 'failure' | 'requested' | 'accepted' | 'unknown'
  targetType?: string
  targetId?: string
  tenantId?: string
  actorId?: string
  details?: Record<string, unknown>
  requirePersistence?: boolean
}

type AuditedRouteBase = {
  request: Request
  session: Session | null
  operation: string
  service: string
  targetType?: string
  targetId?: string
  tenantId?: string
  requirePersistence?: boolean
}

type AuditedRouteSuccessInput = AuditedRouteBase & {
  details?: Record<string, unknown>
}

type AuditedRouteOutcomeInput = AuditedRouteBase & {
  resultStatus: 'success' | 'requested' | 'accepted' | 'unknown'
  details?: Record<string, unknown>
}

type AuditedRouteFailureInput = AuditedRouteBase & {
  error: unknown
  details?: Record<string, unknown>
}

// Deny-by-default allowlist. Anything not listed here is dropped before the
// record is persisted, so audit details can never carry secrets or unreviewed
// PII. The first block is the SPEC-PORTAL360 mandated audit envelope (actor and
// result are captured as first-class fields on the record itself).
const AUDIT_DETAIL_ALLOWLIST = new Set([
  // Spec-mandated: permission context, upstream API called, correlation ID.
  'correlationId',
  'upstreamApi',
  'actorRole',
  // General-purpose action metadata.
  'statusCode',
  'errorCode',
  'errorMessage',
  'resourceId',
  'resourceType',
  'changedFields',
  'changedFieldsCount',
  'affectedCount',
  'action',
  'operation',
  'upstreamStatus',
  'durationMs',
  // Synonyms used by existing call sites. Each one maps onto a concept already
  // approved above (upstream status, error text, changed fields, resource id) —
  // no new *category* of data is admitted by this block.
  'responseStatus',
  'graphStatus',
  'graphError',
  'error',
  'fields',
  'ownerId',
  'userId',
  'groupId',
  'teamId',
  'skuId',
  'mailboxId',
  'environmentId',
  'environmentGroupId',
  'roleAssignmentId',
  'directoryScopeId',
  // Azure DevOps subject descriptor (e.g. 'aad.<base64>' or 'vssgp.<base64>').
  // Same category as the principal identifiers directly above: an opaque handle
  // for *which* principal a membership change applied to. A group add/remove
  // record that omits the member says only that membership changed, not who
  // gained or lost access, which is the whole point of the record.
  'memberDescriptor',
  // Security-control state. These are non-PII scalar configuration values whose
  // *value* is the point of the audit record — "who turned auditing off" is
  // unanswerable from a field name alone.
  'auditEnabled',
  'userAccessAuditEnabled',
  'retentionPeriodDays',
  'isTrusted',
  // Whether a Dataverse schema change was published to the live environment.
  // An unpublished metadata edit is inert; publishing is what exposes the new
  // table or column to every user of the environment. "Who changed the schema"
  // and "who made that change live" are different events, and the boolean is
  // the only thing that separates them.
  'published',
  // Logical name of the Dataverse table a column change targets. The column
  // logical name is the audit target, but it is only unique within a table, so
  // without this the record cannot identify which table was altered.
  'tableLogicalName',
  // Bulk-delete outcome counts. A bulk delete can partially succeed, so
  // "succeeded" alone is not the record: affectedCount vs failedCount vs
  // requestedCount is what distinguishes "deleted everything asked for" from
  // "deleted half and silently gave up".
  'failedCount',
  'requestedCount',
  // Whether a human-in-the-loop review request was cancelled by a signed-in
  // admin or by an automated connector authenticating with a shared secret.
  // Same effect, very different accountability, and the connector path has no
  // actorRole to distinguish it.
  'viaConnector',
  // Tenant the human-in-the-loop record belongs to. The request id alone is
  // only meaningful within a tenant in a multi-tenant deployment.
  'tenantId',
  // Copilot Studio agent controls. `active` records whether an agent was
  // enabled or disabled, and `authenticationtrigger` is a fixed enum
  // (0 = As Needed, 1 = Always) deciding when end users are challenged to sign
  // in. Both are security decisions where the *value* is the record — "who
  // turned off authentication prompting" needs the number, not a field name.
  'active',
  'authenticationtrigger',
  // Whether Copilot Studio agent telemetry is configured to ship sensitive
  // conversation content to Application Insights. Turning this on changes what
  // customer data leaves the agent, so the boolean is the security record.
  'includeSensitiveInformation',
  // Why a write was refused before it reached the upstream API. A rejected
  // privileged attempt is worth recording, and "failed" without the cause is
  // not actionable. Values are fixed internal tokens, never user text.
  'reason',
  // The Power Platform governance rule set a policy write targeted (for
  // example `CopilotStudioExternalModels`). Fixed Microsoft identifier — it
  // says *which* guardrail changed, which the policy id alone does not.
  'ruleSetId',
  // Provenance of a policy copied between Power Platform environment groups.
  // Both are opaque service identifiers. The copy replaces the target group's
  // connector allowlist, so the record must say which group and policy it came
  // from, not only which group changed.
  'sourceEnvironmentGroupId',
  // Cross-tenant solution migration provenance and reviewed package version.
  'sourceEnvironmentId',
  'solutionVersion',
  'sourcePolicyId',
  // Generic on/off state for a single named control, recorded alongside the
  // operation that identifies which control it is. Boolean only.
  'enabled',
  // Marks a write performed with an app-only token. Those calls appear in the
  // Entra sign-in log as the service principal, so this flag is what ties the
  // upstream action back to a human actor.
  'appOnly',
  // Tenant-wide SharePoint external-sharing and legacy-auth controls. Every one
  // is a fixed enum or boolean, and each *is* the security decision: recording
  // only that "sharingCapability changed" does not say whether the tenant was
  // opened to anonymous links or locked down.
  'sharingCapability',
  'sharingDomainRestrictionMode',
  'defaultSharingLinkType',
  'defaultLinkPermission',
  'isLegacyAuthProtocolsEnabled',
  'isResharingByExternalUsersEnabled',
  'isRequireAcceptingUserToMatchInvitedUserEnabled',
  'isUnmanagedSyncAppForTenantRestricted',
  // Which environments a newly created Power Platform governance rule set
  // applies to. Fixed enum (NotSpecified | Include | Exclude) — it is the scope
  // of the control, so "a rule set was created" is not meaningful without it.
  'environmentFilterType',
  // Whether a tenant configuration monitor is enabled and whether it only
  // reports drift or also remediates it. Both are fixed Graph enums and both
  // are the security decision: pausing a monitor stops drift being noticed.
  'mode',
  'status',
  // Whether an ingested dataset was written to durable storage or only held in
  // memory. Determines how long the uploaded data actually persists.
  'persisted',
  // The unique name of an application package being installed into an
  // environment. This determines which code is installed, so the value is the
  // security decision, not incidental metadata.
  'uniqueName',
  // Azure subscription targeted by a support or quota operation. Identifies the
  // billing and RBAC boundary the action applied to.
  'subscriptionId',
  // The Azure quota being changed (e.g. a compute core family). Fixed
  // provider-defined name, not free text.
  'quotaName',
  // Current and requested quota values. Numeric limits that describe the scale
  // of resource a caller asked to be granted.
  'currentLimit',
  'requestedLimit',
  // Support-ticket severity. A fixed enum (minimal/moderate/critical) that
  // determines Microsoft's response SLA.
  'severity',
  // Generated identifier of the support ticket created by a quota request, so
  // the audit record can be correlated with the Azure-side ticket.
  'ticketName',
  // Power Platform environment SKU (Production/Sandbox/Trial/Developer). A
  // fixed enum that determines capacity consumption and governance treatment.
  'environmentType',
  // Requested Azure region hint for a new environment. Determines the data
  // residency boundary the environment is created in.
  'azureRegion',
  // Pay-as-you-go billing policy linked to a new environment, and whether the
  // requester chose it or the configured tenant default was injected. The
  // policy decides which Azure subscription is charged; `billingPolicySource`
  // is a fixed enum (none/requester/tenant_default).
  'billingPolicyId',
  'billingPolicySource',
  // Result of the optional Copilot Studio follow-up after an environment
  // request is accepted: a fixed enum (skipped/sent/failed) and the numeric
  // HTTP status, so a missing notification can be traced.
  'copilotStudioStatus',
  'copilotStudioStatusCode',
  // Number of snapshot records supplied in a batched telemetry append. Records
  // the size of the write without recording the per-environment measurements
  // themselves, which are operational data rather than a security decision.
  'snapshotCount',
  // Power Platform environment lifecycle (wave 30). Values are recorded only where
  // the value *is* the security decision: `copyType` and `managedState` are fixed
  // enums, `skipAuditData` records whether audit history was deliberately dropped,
  // and `targetEnvironmentId` names the environment being overwritten. Free-text
  // fields (backup label, target environment name) are reduced to booleans.
  'hasLabel',
  'copyType',
  'skipAuditData',
  'targetEnvironmentId',
  'restorePointDateTime',
  'hasTargetEnvironmentName',
  'managedState',
  // Dataverse solution operations (wave 30). Solution and component identifiers
  // are the subject of the action, not free text, so they are recorded by value.
  // `instanceHost` is the environment hostname only — never the full URL.
  'solutionName',
  'solutionUniqueName',
  'versionNumber',
  'componentId',
  'componentType',
  'addRequiredComponents',
  'instanceHost',
  // Dataverse table-data CRUD (wave 32). `entitySetName` is sanitized to
  // /^[A-Za-z0-9_]+$/ before use and names the table being mutated, so it is a
  // schema identifier rather than free text. Row values are never recorded; only
  // the field names supplied, via `payloadFields`.
  'entitySetName',
  // ServiceNow incident and change writes (wave 33). Incident free text
  // (short_description, description, comments, work_notes) is never recorded --
  // it routinely carries user-reported detail. Only the triage enums, which are
  // the security-relevant part of the decision, plus presence flags for the
  // routing fields, plus the resulting incident number.
  'incidentNumber',
  'category',
  'impact',
  'urgency',
  'priority',
  'hasCallerId',
  'hasAssignedTo',
  'hasAssignmentGroup',
  // Intune report export jobs: which report and how much of it was extracted.
  // `reportName` and `exportFormat` are fixed Graph enums, not free text; the
  // caller-supplied filter is recorded only as `hasFilter`.
  'reportName',
  'columnCount',
  'exportFormat',
  'hasFilter',
  // Secure-score report email: how widely tenant posture was distributed, and
  // how much of it. The addresses themselves are not recorded.
  'recipientCount',
  'recommendationCount',
  // What a desktop-flow run will execute and how. `workflowId` and
  // `connectionName` identify the automation and the machine/credential it runs
  // under; `runMode` is the fixed enum attended/unattended, and an unattended
  // run executes with no human at the console, which is the security-relevant
  // distinction. `runPriority` and `timeoutSeconds` bound its resource use. The
  // flow's `inputs` are deliberately excluded — they are caller-supplied
  // automation arguments and can carry arbitrary business data.
  'workflowId',
  'connectionName',
  'runMode',
  'runPriority',
  'timeoutSeconds',
  // The Power Automate / Logic Apps host a flow trigger was sent to, and
  // whether the request authenticated with the URL's own SAS signature or with
  // a delegated OAuth token. The host determines which automation runs and the
  // auth path is the security decision. The full trigger URL is deliberately
  // NOT recorded anywhere: it carries its SAS signature in the query string,
  // so logging it would place a working credential in the audit trail.
  'flowHost',
  'hasSasAuth',
  // Top-level field *names* of a payload forwarded to a flow, never the values.
  'payloadFields',
  // The subject of a privileged grant: who was activated, made eligible, or
  // given an admin role. Recorded by value because "a role was granted" is
  // useless without knowing to whom, and it is a directory identifier rather
  // than free text.
  'principalId',
  // The assignment policy an entitlement grant was made under. Identifies which
  // set of approval, lifecycle and expiry rules applied — an `adminAdd` made
  // under a policy with no expiry is a standing grant, so the policy is part of
  // the security decision and not just bookkeeping.
  'policyId',
  // The subjects of a *bulk* grant, recorded as a bounded array. Routes using
  // this key cap the batch themselves (bulk guest invitation allows at most 50),
  // so the record cannot grow without limit. The batch counts alone would not
  // answer "who was let into the tenant", which is the question this record
  // exists for.
  'principalIds',
  // The ITSM ticket a PIM request was raised against. An identifier that links
  // the portal record to the change record; not free-form prose.
  'ticketNumber',
  // Whether a PIM grant or removal applied to an active assignment or an
  // eligibility, and whether the grant expires (`noExpiration` is a standing
  // grant). Both are fixed Graph enum members, not free text.
  'assignmentType',
  'expirationType',
  // The Dataverse organization a service principal was granted access to, and
  // the resulting application user. Both are needed to trace and revoke a
  // standing machine grant. The URL is validated against the canonical
  // Dataverse host pattern before it reaches this point.
  'organizationUrl',
  'applicationUserId',
  // The security role attached by a grant (e.g. System Administrator). This is
  // the scope of the privilege, so it is the security decision itself.
  'roleName',
  // Conditional Access policy state ('enabled' | 'disabled' |
  // 'enabledForReportingOnly'). A fixed enum, and the difference between a
  // policy that is enforcing and one that is merely reporting is the whole
  // security question, so "a CA policy was created" is not a useful record
  // without it.
  'policyState',
  // Named location kind ('ip' | 'country'). Paired with the existing `isTrusted`
  // flag, which is the higher-stakes half: a *trusted* named location can be
  // used to satisfy or bypass MFA and compliance grant controls, so who marked
  // which range trusted is exactly what the trail has to answer.
  'locationType',
  // Group creation flags. `securityEnabled` decides whether the new group can
  // carry access assignments at all, and `membershipType` records whether
  // membership is 'assigned' or 'dynamic' — a dynamic rule grants membership
  // (and therefore any access attached to the group) automatically and without
  // further review, so the two are recorded by value. `mailEnabled` is kept
  // alongside them because it is what distinguishes a distribution/M365 group
  // from a pure security group.
  'securityEnabled',
  'mailEnabled',
  'membershipType',
  // Whether an external identity was invited as a 'Guest' or a 'Member'. A
  // Member invitation grants the default-user access of a full directory member
  // rather than the restricted guest surface, so this enum is the security
  // decision being made and not merely descriptive.
  'invitedUserType',
  // The resource actions a newly created custom directory role permits, and
  // their count. These are drawn from Microsoft's fixed action vocabulary
  // (e.g. 'microsoft.directory/users/password/update'), not free text, and they
  // *are* the privilege being minted — recording only that "a role was created"
  // would omit what it can do.
  'allowedResourceActions',
  'permissionCount',
  // Whether a Copilot Studio agent may use connectors without prompting the end
  // user for consent. Like the audit switches above, the *value* is the security
  // decision — "who turned consent prompting off" needs the boolean, not a name.
  'adminConsentBypass',
  // Deployment stack controls. `denySettingsMode` is the deny-assignment level
  // ('none' | 'denyDelete' | 'denyWriteAndDelete') protecting managed resources,
  // and `unmanageAction` records whether resources dropped from a stack are
  // deleted or merely detached. Both are fixed enums, and both decide whether
  // real infrastructure is destroyed, so the value is the record's whole point.
  'denySettingsMode',
  'unmanageAction',
  // Credential identifiers. Both are opaque, non-PII scalars: `methodId` can be
  // a GUID or base64url identifier and `methodType` is a Graph OData type such as
  // '#microsoft.graph.phoneAuthenticationMethod'. They record *which* credential
  // was removed, which is the point of an MFA-method deletion record.
  'methodId',
  'methodType',
  // Power Platform environment provisioning. `environmentSku` is a fixed enum
  // ('Production' | 'Sandbox' | 'Developer' | 'Trial') that decides what the
  // environment costs and what governance applies to it; `location` is an Azure
  // region name and is the data-residency decision; `hasDataverseDatabase` is a
  // boolean recording whether a Dataverse data boundary was created alongside
  // it. None are free text and each changes what the environment *is*.
  'environmentSku',
  'location',
  'hasDataverseDatabase',
  // Azure VM state that is itself the security decision. `identityType` and
  // `previousIdentityType` are the ARM managed-identity enum ('None' |
  // 'SystemAssigned' | 'UserAssigned' | 'SystemAssigned, UserAssigned');
  // recording only that "identity changed" would not say which direction, and
  // turning one on mints a principal that can later be granted RBAC roles.
  // `managementPortOpenToInternet` records that the VM-create path hard-codes an
  // inbound RDP/SSH rule from '*'.
  'identityType',
  'previousIdentityType',
  'managementPortOpenToInternet',
  // Whether Content Security Policy is enforced for Power Platform code apps.
  // Same rationale as the switches above: the boolean is the security decision.
  'cspEnabled',
  // Dataverse security-role privilege sets. A role's privileges *are* the
  // permission grant, so a change to them changes what every user assigned to
  // that role can do. `privilegeCount` is the size of the resulting set,
  // `appliedCount` how many requested changes actually landed, and
  // `skippedCount` how many were silently dropped because the named privilege
  // does not exist in the target environment — the role-copy and
  // privilege-update paths both return HTTP 200 while skipping, so without
  // these counts a copy that transferred nothing looks identical to one that
  // transferred everything. `sourceRoleId` records the provenance of a copied
  // role and `overwritten` records whether the copy *replaced* an existing
  // role's entire privilege set rather than creating a new role.
  'privilegeCount',
  'appliedCount',
  'skippedCount',
  'sourceRoleId',
  'overwritten',
  // Entitlement-management assignment policy. These three decide who may obtain
  // an access package and under what review. The route's own defaults are
  // `scopeType: 'AllExistingDirectoryMemberUsers'` with
  // `approvalMode: 'NoApproval'`, which lets every directory member self-request
  // the package with no approver at all, so recording only "a policy was
  // created" would omit the entire security decision. All three are fixed enums
  // or booleans, not free text. `durationInDays` bounds how long the resulting
  // access lasts.
  'isApprovalRequired',
  'approvalMode',
  'requestorScopeType',
  'durationInDays',
  // Inbound ports opened by a Defender for Cloud just-in-time network access
  // request. The port numbers are the access being granted (3389/22 are remote
  // administration), and they are bounded by the JIT policy itself. Paired with
  // `managementPortOpenToInternet` above, which records whether the request
  // opened those ports to any source address rather than a specific one.
  'portNumbers',
  // Intune policy assignment. `/assign` is a **full replace**: posting an empty
  // assignments array removes every assignment and silently stops enforcing the
  // policy, so `affectedCount: 0` is the record of an un-assignment that has no
  // other trace. `assignmentTargetTypes` holds the distinct Graph OData type
  // names of the targets ('#microsoft.graph.groupAssignmentTarget',
  // '#microsoft.graph.allDevicesAssignmentTarget', and so on) — a fixed
  // vocabulary, not free text — which is what distinguishes scoping a policy to
  // one pilot group from scoping it to every device in the tenant.
  // `assignmentSource` is the fixed enum of Intune collections this route can
  // assign against (deviceConfigurations, configurationPolicies, ...).
  'assignmentTargetTypes',
  'assignmentSource',
  // Entra authentication strength policy. `allowedCombinations` is the entire
  // security decision: it is the closed vocabulary of authentication method
  // combinations ('password,sms', 'fido2', 'windowsHelloForBusiness', ...) that
  // will satisfy every Conditional Access policy referencing this strength. A
  // policy created with a weak combination silently downgrades MFA everywhere it
  // is referenced, so recording the display name alone would omit the change.
  'allowedCombinations',
  // Entra token lifetime policy. These four values decide how long an issued
  // token stays usable, which is what bounds the blast radius of a stolen token
  // and how quickly a session revoke actually takes effect. A long
  // `refreshTokenMaxAge` or a disabled `refreshTokenSingleUse` weakens
  // revocation for every application the policy is applied to. All four are
  // bounded duration strings or a boolean, never free text.
  'accessTokenLifetime',
  'refreshTokenMaxAge',
  'refreshTokenMaxInactiveTime',
  'refreshTokenSingleUse',
  // Power Platform rule-based governance policies. `ruleSetIds` are the
  // identifiers of the rule sets attached to or removed from a policy — removing
  // a rule set is the act that stops a guardrail being enforced, and the ids are
  // what identify which guardrail. Service-generated identifiers, not names.
  'ruleSetIds',
  // Copilot Studio agent ownership transfer. `botId` identifies the agent whose
  // owner changed and `newOwnerId` is the directory object that gained full
  // control of it, including its connections and the data they reach. Both are
  // GUIDs; the previous owner is resolvable from the agent record.
  'botId',
  'newOwnerId',
  // Power Apps and Copilot Studio availability controls. `quarantined` is the
  // security decision itself: quarantining blocks every user from running the
  // app or agent, and unquarantining puts it back in service. `appName` is the
  // app identifier used as the upstream path segment (a name/GUID, not an
  // admin-authored display title), which is the only thing identifying which
  // app was blocked or shared.
  'quarantined',
  'appName',
  // Power Apps sharing. `roleNames` is the fixed set of permission levels the
  // grant conferred ('CanView', 'CanEdit', 'CanShare') — CanShare lets the
  // grantee re-share onward, so the level is not incidental. `addedCount` and
  // `removedCount` are recorded separately because a single request both grants
  // and revokes, and a revoke-only request is a different event from a grant.
  'roleNames',
  'addedCount',
  'removedCount',
  // Dataverse flow-log purge. Deleting log records is an anti-forensic act, so
  // `deletedId` records exactly which record was destroyed and `remainingCount`
  // records how much of the purge is still outstanding — together they let a
  // reader reconstruct a purge run from its individual single-record calls.
  'deletedId',
  'remainingCount',
  // Dataverse elastic-table bulk writes. `instanceUrl` is the only thing in
  // these request bodies that identifies WHICH Dataverse organization was
  // mutated — there is no environmentId — and it is schema-validated against
  // canonical Dataverse hostnames, so it is an identifier rather than free
  // text. Paired with the already-allowed `tableLogicalName` it answers "what
  // was bulk-modified, and where".
  'instanceUrl',
  // Desktop flow run cancellation. The flow session id is the run being
  // stopped; without it a cancel record cannot be tied to the interrupted run.
  'flowSessionId',
  // Power Platform environment disable. The disable code is a fixed Microsoft
  // enum (UserRequested, OperationsInitiated, TenantPolicyEvaluation, ...) and
  // is the stated justification class for taking an environment offline, so it
  // is a closed vocabulary rather than admin-authored prose.
  'disableCode',
  // Bulk writes that abort on a client-side timeout. A timed-out bulk operation
  // is indeterminate — Dataverse may still have applied some or all rows — so
  // recording that the outcome is unknown is materially different from
  // recording a clean failure.
  'timedOut',
  // Set when an upstream returned 2xx but a shape we cannot parse, so we
  // cannot confirm whether the write actually landed.
  'indeterminate',
  // Temporary Access Pass issuance and delivery (wave 34). A TAP is a
  // passwordless credential that can sign in AS the target user, so the
  // issuance parameters are recorded -- but the pass value itself is a live
  // credential and must NEVER be recorded, in these keys or any other.
  'lifetimeInMinutes',
  'isUsableOnce',
  'tapMethodId',
  'chatId',
  'messageId',
  'deliveryChannel',
  // Power Automate flow lifecycle (wave 35). Principal object ids are recorded
  // by value because they identify exactly who gained or lost access to a flow;
  // their displayName and email are not, being free text supplied by the caller.
  'scope',
  'addCount',
  'removeCount',
  'addedPrincipalIds',
  'removedPrincipalIds',
  // Entitlement management resource grants and cross-tenant Conditional Access
  // propagation (wave 36). Catalog, package, resource and tenant identifiers are
  // recorded by value because they define exactly what access was granted and
  // where. Request justification text is never recorded, matching the PIM rule.
  'catalogId',
  'originId',
  'originSystem',
  'accessPackageId',
  'resourceRoleId',
  'sourceTenantId',
  'namedLocationId',
  'successCount',
  'failureCount',
  'targetTenantCount',
  'createdId',
  // Intune remote device actions, SharePoint site lifecycle and multi-tenant
  // registration (wave 37). keepUserData/keepEnrollmentData are recorded because
  // they decide what survives a remote wipe. macOsUnlockCode is a credential and
  // is never recorded; nor is a tenant's caller-supplied displayName.
  'keepEnrollmentData',
  'keepUserData',
  'siteId',
  'appOnlyClientId',
  'appOnlySecretRef',
  'authMode',
  'hasDomain',
  // ARM/Bicep deployment (wave 38). Template bodies and parameter *values* are
  // never recorded -- `parameters` routinely carries secrets such as
  // adminPassword -- so only file names and parameter names are captured.
  'templateFiles',
  'provisioningState',
  // Power Platform flow / environment-variable / Copilot Studio agent creation
  // (wave 39). Environment variable values routinely hold connection strings so
  // only their length is captured; agent instructions and topic text are
  // caller-supplied free text and are never recorded.
  'valueLength',
  'valueId',
  'topicCount',
  'aiModel',
  'language',
  'enableGenerativeAnswers',
  'hasDescription',
  // Azure SQL / Fabric capacity state changes and Intune settings-catalog
  // policy creation (wave 40).
  'serverName',
  'resourceGroup',
  'databaseName',
  'capacityName',
  'platforms',
  'technologies',
  // Dataverse team creation, Graph change-notification subscriptions and
  // environment-group membership (wave 41). Dataverse team ids are the
  // security subjects of the row (who administers it, which business unit it
  // belongs to, which Entra object it is bound to), so they are recorded by
  // value; the team name is caller-supplied free text and is not.
  'teamtype',
  'membershiptype',
  'administratorid',
  'businessunitid',
  'azureactivedirectoryobjectid',
  // Where Graph will deliver change notifications. Recorded as a host only --
  // never the full URL, which can carry a token in its query string, and never
  // clientState, which is the shared secret that authenticates them.
  'notificationHost',
  'hasUserScope',
  'parentGroupId',
  // Azure DevOps. `project` scopes every DevOps write and is a stable ADO
  // identifier, and `pipelineId` / `repoId` / `repositoryId` identify the
  // object acted on. Without them a "pipeline was run" record names no
  // pipeline.
  'project',
  'pipelineId',
  'repoId',
  'repositoryId',
  // Queuing a pipeline run executes whatever code is on the requested ref,
  // using the pipeline's service connections. `refName` is therefore the entire
  // security decision: running `main` and running an attacker-authored branch
  // are the same API call with a different ref.
  'refName',
  // Creating a pipeline points it at a YAML file in a repository; that file IS
  // the code that will later run, so the path is the security-relevant part of
  // the definition. The pipeline's display name is admin-authored free text and
  // is deliberately not recorded.
  'yamlPath',
  // Committing to a repository. Branch, path and add-vs-edit are what identify
  // the change; the file CONTENT is never recorded — it is unbounded and may
  // itself contain secrets.
  'branch',
  'filePath',
  'changeType',
  // Service connection creation. The connection type and authorization scheme
  // are fixed Azure DevOps vocabularies describing what the connection can
  // reach and how it authenticates. The credential material inside
  // `authorization.parameters` is never recorded.
  'endpointType',
  'authScheme',
  // Variable group creation. Variable NAMES follow the same field-names-not-
  // values discipline used for policy bodies, and `secretVariableCount` records
  // how many of them were marked secret — values are never recorded, because a
  // variable group is exactly where pipeline secrets live.
  'variableNames',
  'secretVariableCount',

  // Build and release queueing. `definitionId` names which build/release
  // definition was run and `sourceBranch` names which ref it built, so together
  // they identify exactly which code executed — the same reasoning as `refName`
  // on the pipelines API. `hasParameters` records only *whether* caller-supplied
  // build parameters were passed, never the parameters themselves, because that
  // payload is a free-form variable bag that can carry secrets.
  'definitionId',
  'sourceBranch',
  'hasParameters',
  // Release creation. The artifact list determines which previously-built
  // binaries get deployed; only the count is recorded, since each entry is an
  // unbounded object rather than a scalar.
  'artifactCount',
  // Azure DevOps project creation. Project visibility is the security decision
  // here — a `public` project exposes its source, work items and build logs
  // anonymously on the internet. It is a fixed two-value enum after
  // normalization, not free text. Deliberately named distinctly from the
  // generic `visibility` field used elsewhere, which remains excluded.
  'projectVisibility',
  // The process template a project was created from. A fixed Microsoft enum
  // (agile/scrum/cmmi/basic), not caller-authored text.
  'processTemplate',
  // The Azure DevOps Graph scope descriptor a security group was created under.
  // A service-generated identifier that resolves the group's blast radius.
  'groupDescriptor',
  // The Azure DevOps project a repository was created inside, by identifier.
  'projectId',
  // Work item creation. The type is a fixed work-item-type name (Task, Bug,
  // User Story, …) drawn from the project's process template, not free text,
  // and `assignedTo` is a subject identifier — the same credential/subject
  // exception already applied elsewhere. Titles and descriptions are business
  // content and are recorded only as field names via `changedFields`.
  'workItemType',
  'assignedTo',
  // Copilot Credits allocation writes (`licensing/allocationsV2`). `quantity` is
  // the allocated amount itself — the security decision a write makes. The five
  // enforcement-rule booleans are recorded individually rather than as the
  // upstream `enforcementRules` array, which is not a scalar and would
  // otherwise be silently dropped by normalization; `tenantPoolEnabled` is the
  // one that matters most, since it decides whether the environment keeps
  // drawing from unallocated tenant capacity once its own allocation is
  // exhausted. `entitlementId` names which currency was allocated (today always
  // `MCSMessages`, future-proofed for others). `environmentIds` is the bulk
  // form of the existing single `environmentId` field: the set of environments
  // one allocation write applied to, bounded by the bulk route's own
  // MAX_BULK_ALLOCATION_ENVIRONMENTS cap so the array cannot grow without limit.
  'entitlementId',
  'quantity',
  'tenantPoolEnabled',
  'alertEnabled',
  'payGoEnabled',
  'denyEnabled',
  'throttleEnabled',
  'environmentIds',
  // Per-environment outcome of one environment-limit request (Power Platform
  // `licensing/allocationsV2`). Each environment appears in exactly one outcome
  // list, so the lists together stay within the route's MAX_ALL_ENVIRONMENTS
  // (300) bound, and the counts say how many of each there were. `scopeType` is
  // the fixed enum `selected` | `all`. Without these the record could not say
  // which environments changed or whether each write was confirmed.
  'scopeType',
  'verifiedCount',
  'unchangedCount',
  'skippedCount',
  'mismatchCount',
  'verifiedEnvironmentIds',
  'unchangedEnvironmentIds',
  'skippedEnvironmentIds',
  'mismatchEnvironmentIds',
  'failedEnvironmentIds',
  // Change-freeze override markers. The portal warns rather than blocks writes
  // during a freeze; these fixed fields make the override reconstructable from
  // the audit trail without recording any free-form change text.
  'changeFreezeOverride',
  'changeFreezeWindowIds',
  'changeFreezeWindowCount',
  // Declared change-freeze window bounds (ISO timestamps). Window names and
  // reasons are free text and are deliberately not recorded.
  'windowStart',
  'windowEnd',
])

function normalizeAuditValue(value: unknown): string | number | boolean | null {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => normalizeAuditValue(entry))
      .filter((entry) => entry !== null)
      .join(',')
  }
  return null
}

export function sanitizeAuditDetails(details?: Record<string, unknown>): Record<string, unknown> {
  if (!details) return {}

  const sanitized: Record<string, unknown> = {}
  const dropped: string[] = []

  for (const [key, value] of Object.entries(details)) {
    if (!AUDIT_DETAIL_ALLOWLIST.has(key)) {
      dropped.push(key)
      continue
    }
    const normalized = normalizeAuditValue(value)
    if (normalized !== null && normalized !== '') {
      sanitized[key] = normalized
    } else if (value !== null && value !== undefined && value !== '') {
      // Allowlisted but not representable (e.g. a plain object): only scalars
      // and arrays of scalars survive normalization.
      dropped.push(key)
    }
  }

  if (dropped.length > 0 && process.env.NODE_ENV !== 'production') {
    console.warn(
      `[Audit] Dropped non-persistable audit detail key(s): ${dropped.join(', ')}. ` +
        'Add the key to AUDIT_DETAIL_ALLOWLIST in src/lib/securityAudit.ts and pass a scalar value.'
    )
  }

  return sanitized
}

function getRequestMetadata(request?: Request): Record<string, unknown> {
  if (!request) return {}

  const forwardedFor = request.headers.get('x-forwarded-for')
  const realIp = request.headers.get('x-real-ip')
  const userAgent = request.headers.get('user-agent')

  let path: string | undefined
  try {
    path = new URL(request.url).pathname
  } catch {
    path = undefined
  }

  return {
    method: request.method,
    path,
    ip: forwardedFor?.split(',')[0]?.trim() || realIp || undefined,
    userAgent: userAgent || undefined,
  }
}

export async function logSensitiveAction(input: SensitiveActionInput): Promise<void> {
  try {
    const session = input.session ? await verifySession() : null
    const actorId = input.session ? session?.user?.email : input.actorId
    if (!actorId) throw new Error('Audit actor context is required')
    // Most delegated operations target home. Only the operation itself may
    // override its audit partition; arbitrary URL/cookie preferences must not
    // redirect or suppress security events.
    const selectedTenantId = input.tenantId ?? input.session?.user?.tenantId ?? null
    if (!selectedTenantId) throw new Error('Audit tenant context is required')
    const tenantId = await resolveRegisteredTenantId(selectedTenantId)
    const actorEmail = session?.user?.email || 'unknown'
    const now = new Date().toISOString()
    const freezeDetails = await getChangeFreezeAuditDetails(tenantId, new Date(now))

    const batch: AuditLogBatchInput = {
      source: 'manual',
      records: [
        {
          activityDateTime: now,
          operation: input.operation,
          service: input.service,
          category: 'sensitive-action',
          resultStatus: input.resultStatus,
          userId: actorEmail,
          userPrincipalName: actorEmail,
          raw: {
            targetType: input.targetType,
            targetId: input.targetId,
            ...getRequestMetadata(input.request),
            ...sanitizeAuditDetails(input.details),
            ...freezeDetails,
          },
        },
      ],
    }
    let result: Awaited<ReturnType<typeof saveAuditLogBatchForActor>>
    try {
      result = await saveAuditLogBatchForActor(batch, { tenantId, userId: actorId })
    } catch (error) {
      // Passive visibility only: the failure is still handled exactly as before.
      recordStorageFailure('audit', error)
      throw error
    }
    // A rejected input (ok: false) is a caller error, not a storage failure.
    if (result.ok && result.failed > 0) recordStorageFailure('audit', new Error('Audit write reported failures'))
    else if (result.ok && result.saved > 0) recordStorageSuccess('audit')
    if (input.requirePersistence && (!result.ok || result.saved !== 1 || result.failed !== 0)) {
      throw new Error('Required audit record was not persisted')
    }
  } catch (error) {
    // Class and code only: the raw error can carry endpoints and identifiers.
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : 'unknown'
    console.error(`[Audit] Failed to log sensitive action (${error instanceof Error ? error.name : 'Error'}, ${code})`)
    if (input.requirePersistence) throw error
  }
}

/**
 * For a change that has already been applied and cannot be undone (a call to
 * Microsoft or a registry write): require the outcome record, but report a
 * failure instead of throwing so the caller can finish and say the record is
 * missing. Returns whether the record was saved.
 */
export async function persistAuditOutcome(input: AuditedRouteOutcomeInput): Promise<boolean> {
  try {
    await logSensitiveActionOutcome({ ...input, requirePersistence: true })
    return true
  } catch {
    return false
  }
}

function buildFailureDetails(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== 'object') {
    return {}
  }

  const maybeError = error as {
    statusCode?: number
    code?: string
  }

  return sanitizeAuditDetails({
    statusCode: maybeError.statusCode,
    errorCode: maybeError.code,
  })
}

export async function logSensitiveActionSuccess(input: AuditedRouteSuccessInput): Promise<void> {
  await logSensitiveActionOutcome({ ...input, resultStatus: 'success' })
}

export async function logSensitiveActionOutcome(input: AuditedRouteOutcomeInput): Promise<void> {
  await logSensitiveAction({
    request: input.request,
    session: input.session,
    operation: input.operation,
    service: input.service,
    resultStatus: input.resultStatus,
    targetType: input.targetType,
    targetId: input.targetId,
    tenantId: input.tenantId,
    requirePersistence: input.requirePersistence,
    details: sanitizeAuditDetails(input.details),
  })
}

export async function logSensitiveActionFailure(input: AuditedRouteFailureInput): Promise<void> {
  await logSensitiveAction({
    request: input.request,
    session: input.session,
    operation: input.operation,
    service: input.service,
    resultStatus: 'failure',
    targetType: input.targetType,
    targetId: input.targetId,
    tenantId: input.tenantId,
    requirePersistence: input.requirePersistence,
    details: {
      ...buildFailureDetails(input.error),
      ...sanitizeAuditDetails(input.details),
    },
  })
}

export function auditErrorResponse(error: unknown, fallbackMessage: string) {
  if (error && typeof error === 'object' && 'statusCode' in error) {
    const statusCode = (error as { statusCode?: number }).statusCode || 500
    const message = 'message' in error ? String((error as { message?: string }).message || fallbackMessage) : fallbackMessage
    return NextResponse.json({ error: message }, { status: statusCode })
  }

  const message = error instanceof Error ? error.message : fallbackMessage
  return NextResponse.json({ error: message }, { status: 500 })
}
