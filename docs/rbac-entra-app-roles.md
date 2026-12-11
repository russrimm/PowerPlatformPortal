# Portal RBAC — Entra ID integration

The portal resolves each signed-in user's role from their verified Entra ID
token at login time. The highest mapped **app role, directory role, or group
role** wins. Email/domain/object-ID mappings and the default are used only when
none of those claims produces a role; an email admin mapping does not override a
claimed viewer role. How an identity is established, and why an email address is
never enough on its own, is described in [Identity model](#identity-model).

| Source                                | How it maps                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------- |
| Entra **App Roles** (`roles` claim)   | `PortalAdmin` → `admin`, `PortalOperator` → `operator`, `PortalViewer` → `viewer` |
| Entra **directory roles** (`wids`)    | Global Administrator / Privileged Role Administrator → `admin`; mapped operational admins → `operator`; Global Reader / Security Reader → `viewer`. The exact retained map is in `src/lib/rbac.ts`; Power Platform Administrator alone is not mapped to portal admin. |
| Entra **security groups** (`groups`)  | Group object ID appears in `RBAC_ADMIN_GROUPS` / `RBAC_OPERATOR_GROUPS` / `RBAC_VIEWER_GROUPS` env vars; applies to the operator tenant (see below) |
| Object ID, email and domain lists     | `RBAC_ADMIN_OBJECT_IDS`, `RBAC_ADMIN_EMAILS`, `RBAC_ADMIN_DOMAINS`, etc.; apply to the operator tenant unless an entry is scoped to a tenant (see below) |
| Fallback                              | `RBAC_DEFAULT_ROLE` or `viewer`                                             |

## Identity model

An Entra ID token carries two immutable identifiers, the tenant (`tid`) and the
user's object ID (`oid`). Everything else about the user (`email`, UPN,
`preferred_username`, display name) is an attribute that a tenant administrator
can set to any value. In a deployment that admits any organization
(`AUTH_SIGNIN_TENANT_ID=organizations`), an administrator of *another* tenant can
create a user whose email equals one of your administrators' addresses and
obtain a perfectly valid token for it. This is the "nOAuth" class of
vulnerability. The portal therefore applies these rules:

1. **Sign-in verifies the token.** The ID token's signature, issuer, audience,
   `tid`, `exp`, `sub` and `oid` are checked, and the session is bound to that
   tenant, subject and object ID. A session without a verified object ID is not
   accepted; sessions created before this binding existed must sign in once
   again.
2. **Claims earned in one tenant are valid in that tenant.** App roles, directory
   roles and the like come from the user's own tenant and give a role in that
   tenant's context only.
3. **Operator lists apply to the operator tenant.** `RBAC_*_EMAILS`,
   `RBAC_*_DOMAINS`, `RBAC_*_GROUPS` and `RBAC_*_OBJECT_IDS` apply to identities
   whose verified tenant is the **operator tenant**: the tenant GUID in
   `HOME_TENANT_ID`, else `AUTH_AZURE_AD_TENANT_ID`, `AZURE_TENANT_ID` or an
   `AUTH_SIGNIN_TENANT_ID` GUID, in that order. A token from any other tenant
   that asserts a listed email gets the default role, not the listed one. If no
   operator tenant is configured, unscoped entries match nobody (the server logs
   a warning, without identifiers), so set `HOME_TENANT_ID`.
4. **Scoping an entry to another tenant is explicit.** Write
   `<tenant-guid>:<value>`, for example
   `RBAC_ADMIN_EMAILS=alice@contoso.com,00000000-0000-0000-0000-000000000000:partner@fabrikam.com`.
   A scoped entry applies to that tenant only.
5. **Email is only a lookup key.** It is matched exactly after trimming
   surrounding spaces and ignoring ASCII case. Anything else (inner whitespace,
   control or zero-width characters, non-ASCII characters, more or fewer than one
   `@`) never matches, so lookalike addresses cannot collide. Internationalized
   addresses therefore cannot be used in email lists; use an object ID instead.
6. **Unverified or guest email is not trusted.** If the token carries the
   optional `xms_edov` claim (email domain owner verified) and it is false, or
   the user is a guest (`acct` = 1) without `xms_edov` = true, the email is not
   used for any lookup. The object-ID lists, groups and app roles still apply.
7. **Cross-tenant access is admission, not a default role.** In a tenant other
   than your own, you are admitted only if you come from the operator tenant
   (which gets the bootstrap lists or the default role) or hold an explicit
   per-tenant assignment. Everyone else has no role there at all: no read access,
   no listing of the tenant, no probes with its stored credentials.
8. **Portal-wide changes need the operator tenant.** Registering or removing
   tenants, and reading the deployment's storage health, require an admin from
   the operator tenant. Managing per-tenant roles
   requires `rbac.manage` and an identity issued by the target tenant or the
   operator tenant.
9. **Selections are never grants.** A `?tenant=` value or tenant cookie chooses
   which admitted tenant to show; for stores that key data by tenant, a selection
   the identity is not admitted to is ignored.

### Operator-friendly lookup versus bound object ID

| Method | Where | Bound to | Use it for |
| ------ | ----- | -------- | ---------- |
| `RBAC_*_OBJECT_IDS=<oid>` or `<tid>:<oid>` | environment | tenant + object ID | The bootstrap administrator. Strongest; use for anyone who can change roles. |
| `RBAC_*_EMAILS`, `RBAC_*_DOMAINS` | environment | operator tenant (or a scoped tenant) | Convenience for the operator tenant's people. Anyone who can edit directory attributes in that tenant can change what these match. |
| Per-tenant assignment by email (`/multi-tenant/admin`, `POST /api/multi-tenant/roles`) | `App_Data/tenant-rbac.json` | bound to the first identity that uses it (below) | Giving someone a role in one registered tenant. |
| Per-tenant assignment with `identityTenantId` and `objectId` | same | tenant + object ID, from the first request | Admitting an identity from a tenant that is neither the target nor the operator tenant (for example a partner), and any assignment you want bound immediately. |

A per-tenant assignment is stored under the user's email as a lookup key. Its
binding works like this:

- **Explicit binding.** Pass both `identityTenantId` and `objectId` when granting
  (the API accepts them; the admin page grants by email only). The assignment
  then applies to exactly that tenant and object ID, and to nobody else with the
  same email.
- **Bound on first use.** An assignment without a binding is honored only for an
  identity from the **target tenant** or the **operator tenant** whose verified
  email matches. The first such identity that uses it is recorded
  (`"action":"bind"` in `tenant-rbac-audit.jsonl`, written before the binding is
  stored, like every role change); from then on a different
  object ID with the same email is refused. Grant the role to a person right
  before they first sign in, or grant with `objectId`, so the first use is theirs.
- **Re-granting** replaces the assignment and its binding. Revoking removes both.
- A changed email, a different tenant, a different object ID, or an unverified
  email cannot inherit an assignment.

### Single-tenant versus multi-tenant deployment

**Recommended for any internet-reachable or public deployment: single tenant.**
Set `AUTH_SIGNIN_TENANT_ID` to your organization's tenant GUID and register the
app as single-tenant. Only your directory can sign in, `tid` is constant, and
every rule above collapses to "the bootstrap lists and app roles of one
directory". Prefer `RBAC_*_OBJECT_IDS` and Entra app roles over email lists.

Use `organizations` only when you deliberately serve several organizations, for
example a partner who signs in with each customer's own account. In that mode:

- set `HOME_TENANT_ID` to the operator tenant so the bootstrap lists apply to
  your own people and to nobody else;
- every organization's administrators can sign in, get admin (via their own
  directory roles or app role assignments) **in their own tenant context**, and
  see only that tenant;
- tenants are shared through the registry only by the operator tenant, and other
  tenants' people need an explicit per-tenant assignment;
- do not set `RBAC_DEFAULT_ROLE` above `viewer`; the default role applies to
  everyone admitted.

### Migrating from earlier versions

1. **Set `HOME_TENANT_ID`** (or keep `AZURE_TENANT_ID` set to your tenant) so the
   existing `RBAC_*` lists keep applying to you. This is the only required step
   for a deployment that signs in from one directory.
2. **Everyone signs in once more** after the upgrade; sessions without a verified
   object ID are rejected.
3. **Existing per-tenant assignments keep working** for the target tenant's own
   people and for operator-tenant people, and are bound at first use. Assignments
   that relied on a user from a third tenant need to be re-granted with
   `identityTenantId` and `objectId`.
4. **Optional hardening:** replace email entries for your administrators with
   `RBAC_ADMIN_OBJECT_IDS=<oid>` (find the object ID in Entra → Users).
5. **Per-user settings** for operator-tenant users keep their existing keys;
   users from other tenants get new, tenant-and-object-ID keyed settings.

### Residual limitations

- Within the operator tenant, email and domain lists trust that tenant's
  directory. A directory administrator (or anyone allowed to edit `mail`) can
  change which list entry a user matches. Use object IDs for sensitive roles.
- Binding on first use trusts whoever uses an unbound assignment first, among the
  identities allowed to use it. Explicit binding avoids this.
- Most data-reading routes check the signed-in session's role, which was issued
  by the user's own tenant, and rely on delegated tokens for cross-tenant reads;
  Entra enforces membership there. Routes that store data per tenant use the
  admission rules above. This guide does not change what Entra or Power Platform
  enforce.
- A role is computed when the user signs in and kept for the session (24 hours);
  removing a role takes effect at the next sign-in. Per-tenant assignments are
  read live (cached for up to 60 seconds).
- Group membership is read from the token and is subject to Entra's group-overage
  limit; use app roles for large directories.
- `xms_edov` is an optional claim; without it the portal cannot tell whether an
  email is domain-verified outside the guest rule above.
- Synthetic test sessions (`PORTAL360_ALLOW_SYNTHETIC_AUTH=1`, refused in
  production) have no verified tenant or object ID and are denied tenant-scoped
  routes.

Portal role → capability:

- `admin`     — full portal, including write actions and RBAC management
- `operator`  — portal read/write, reports, audit, and RBAC viewing; not RBAC management
- `viewer`    — read-only

**Note:** Portal roles gate the portal UI/API, not the underlying provider.
Power Platform/environment/Dataverse/Copilot Studio roles and any Azure
subscription/billing RBAC are independently enforced. PortalAdmin does not
grant those permissions. Use a narrowly assigned app role rather than granting
a broad directory administrator role just for portal access.

## Quickest path: grant yourself access via existing Entra role

If you sign in as a **Global Administrator** (or any of the mapped directory
roles above), you'll receive portal `admin` on your next login. No config
changes required.

## Recommended: dedicated Entra App Roles

For everyone else, define app roles on the portal's app registration so admins
can assign portal access through Enterprise Applications → *Users and groups*.

1. **Entra portal → App registrations → \<your portal app\> → App roles → Create app role**, three times:

   | Display name       | Value            | Description                    | Allowed member types |
   | ------------------ | ---------------- | ------------------------------ | -------------------- |
   | Portal Admin       | `PortalAdmin`    | Full access                    | Users/Groups         |
   | Portal Operator    | `PortalOperator` | Read + write actions           | Users/Groups         |
   | Portal Viewer      | `PortalViewer`   | Read-only                      | Users/Groups         |

   Or paste this into the manifest's `appRoles` array:

   ```json
   [
     {
       "allowedMemberTypes": ["User"],
       "description": "Full portal access, including write actions.",
       "displayName": "Portal Admin",
       "id": "00000000-0000-0000-0000-000000000001",
       "isEnabled": true,
       "value": "PortalAdmin"
     },
     {
       "allowedMemberTypes": ["User"],
       "description": "Power Platform portal read plus permitted write actions.",
       "displayName": "Portal Operator",
       "id": "00000000-0000-0000-0000-000000000002",
       "isEnabled": true,
       "value": "PortalOperator"
     },
     {
       "allowedMemberTypes": ["User"],
       "description": "Portal read-only access.",
       "displayName": "Portal Viewer",
       "id": "00000000-0000-0000-0000-000000000003",
       "isEnabled": true,
       "value": "PortalViewer"
     }
   ]
   ```

   Replace the placeholder `id` values with unique GUIDs.

2. **Entra portal → Enterprise applications → \<your portal app\> → Users and groups → Add user/group**.
   Pick a user or group, then select one of the three app roles, then Assign.

3. Have the user sign out and back in to the portal. The next `id_token`
   includes the `roles` claim and the portal will pick it up automatically.

## Optional: security-group mapping

If you'd rather manage access through existing security groups without adding
app roles, set the group object IDs as env vars:

```
RBAC_ADMIN_GROUPS=<group-object-id>,<another-group-object-id>
RBAC_OPERATOR_GROUPS=<group-object-id>
RBAC_VIEWER_GROUPS=<group-object-id>
```

For this to work the app registration must be configured to emit the `groups`
claim in the id_token (**Token configuration → Add groups claim**). If the user
belongs to more than the `groups` overage limit, Entra will not put the IDs on
the token — use app roles instead.

## Optional: object-ID, email and domain lists

Object IDs are the strongest bootstrap mapping because they are immutable.
Email and domain lists are convenient for local development or one-off grants:

```
RBAC_ADMIN_OBJECT_IDS=<user-object-id>
RBAC_ADMIN_EMAILS=alice@contoso.com
RBAC_ADMIN_DOMAINS=contoso.com
RBAC_OPERATOR_EMAILS=bob@contoso.com
RBAC_VIEWER_DOMAINS=partner.example.com
RBAC_DEFAULT_ROLE=viewer
```

Comma-separated; email and domain matching ignores ASCII case. Unscoped entries
apply to the operator tenant only (`HOME_TENANT_ID`); prefix an entry with
`<tenant-guid>:` to scope it to another tenant. See [Identity model](#identity-model)
for what these lists can and cannot prove.

## Tenant authorization and navigation

This standalone application exposes only Power Platform and Copilot Studio
product navigation. Retained navigation-visibility claims are not authorization:
every API must check the session, required capability, and selected resource
tenant before calling the provider.

The verified account's organization supplies its default tenant. Explicit
resource tenants must be registered. Per-tenant assignments in
`App_Data/tenant-rbac.json` take precedence for that tenant when they match the
verified identity (see [Identity model](#identity-model)); absent an assignment,
the session role applies only to its verified organization, and operator-tenant
identities get the operator lists or the default role in registered tenants.
Identities from any other tenant are not admitted to that tenant at all. Neither
changing a query/header/cookie tenant ID nor possessing a registered tenant ID
grants access.

Administrators manage registrations and tenant-role overrides at
`/multi-tenant/admin`. These stores are process-cached, single-instance files;
protect and back up the directory. Corrupt/unreadable registry or role files
must produce errors, not an empty authorized configuration. Redis alone does
not make these files safe for multi-instance writes.

## Verifying a user's resolved role

The auth callback logs the resolution on each sign-in:

```
[auth][jwt] Resolved role=admin (appRoles=1, wids=2, groups=0)
```

Look for these lines in the server log after a fresh sign-in. If the role isn't
what you expect, check that the user actually signed *out and back in* — both the
role and navigation claims are captured at token-mint time. Never include raw
ID/access tokens or callback URLs in a diagnostic report.
