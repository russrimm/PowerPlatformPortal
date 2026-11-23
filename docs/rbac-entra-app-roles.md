# Portal RBAC — Entra ID integration

The portal resolves each signed-in user's role from their Entra ID token at
login time. The highest mapped **app role, directory role, or group role**
wins. Email/domain mappings and the default are used only when none of those
claims produces a role; an email admin mapping does not override a claimed
viewer role.

| Source                                | How it maps                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------- |
| Entra **App Roles** (`roles` claim)   | `PortalAdmin` → `admin`, `PortalOperator` → `operator`, `PortalViewer` → `viewer` |
| Entra **directory roles** (`wids`)    | Global Administrator / Privileged Role Administrator → `admin`; mapped operational admins → `operator`; Global Reader / Security Reader → `viewer`. The exact retained map is in `src/lib/rbac.ts`; Power Platform Administrator alone is not mapped to portal admin. |
| Entra **security groups** (`groups`)  | Group object ID appears in `RBAC_ADMIN_GROUPS` / `RBAC_OPERATOR_GROUPS` / `RBAC_VIEWER_GROUPS` env vars |
| Email / domain allowlist              | `RBAC_ADMIN_EMAILS`, `RBAC_ADMIN_DOMAINS`, etc.                             |
| Fallback                              | `RBAC_DEFAULT_ROLE` or `viewer`                                             |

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

## Optional: quick email/domain overrides

Useful for local development or one-off admin grants:

```
RBAC_ADMIN_EMAILS=alice@contoso.com
RBAC_ADMIN_DOMAINS=contoso.com
RBAC_OPERATOR_EMAILS=bob@contoso.com
RBAC_VIEWER_DOMAINS=partner.example.com
RBAC_DEFAULT_ROLE=viewer
```

Comma-separated, case-insensitive.

## Tenant authorization and navigation

This standalone application exposes only Power Platform and Copilot Studio
product navigation. Retained navigation-visibility claims are not authorization:
every API must check the session, required capability, and selected resource
tenant before calling the provider.

The verified account's organization supplies its default tenant. Explicit
resource tenants must be registered. Per-tenant overrides in
`App_Data/tenant-rbac.json` take precedence for that tenant; absent an override,
the session role applies only to its verified organization. Other tenants use
deliberate environment mappings/defaults, not the home organization's claimed
role. Neither changing a query/header/cookie tenant ID nor possessing a
registered tenant ID grants access.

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
