# Role-Based Permissions Matrix

This document describes the permission system and access control matrix for Owlgarth Finances.

## Permission Layers

The application implements a four-layer security model:

```
Layer 1: Authentication (JWT Validation)
   └── Is this a valid user?

Layer 2: Workspace Membership
   └── Does user belong to target workspace?

Layer 3: Role-Based Permissions
   └── Does user's role allow this action?

Layer 4: Resource Ownership Validation
   └── Does resource belong to user's workspace?
```

## Role Hierarchy

| Role | Level | Description |
|------|-------|-------------|
| **Owner** | 1 (Highest) | Full workspace control, can manage all members |
| **Admin** | 2 | Can manage members (with restrictions) and all data |
| **Member** | 3 | Can create/edit/delete budget data only |
| **Viewer** | 4 (Lowest) | Read-only access to all data |

## Complete Permissions Matrix

Two role groups drive enforcement:
- **`ADMIN_ROLES`** (owner, admin) - structural resources: accounts, budgets,
  periods, and enabled currencies.
- **`WRITE_ROLES`** (owner, admin, member) - day-to-day records: transactions,
  transfers, categories, planned transactions, recurring rules, category budget
  amounts, receipts, and tags.

### Account Management (`ADMIN_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View accounts + balances | ✓ | ✓ | ✓ | ✓ |
| Create account | ✓ | ✓ | ✗ | ✗ |
| Edit account | ✓ | ✓ | ✗ | ✗ |
| Archive / Unarchive | ✓ | ✓ | ✗ | ✗ |
| Delete account (record-free) | ✓ | ✓ | ✗ | ✗ |
| Reorder accounts | ✓ | ✓ | ✗ | ✗ |

### Currency Management (`ADMIN_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View catalog + enabled currencies (usage included) | ✓ | ✓ | ✓ | ✓ |
| Enable / disable / create custom currency | ✓ | ✓ | ✗ | ✗ |
| Reorder enabled currencies (first = primary) | ✓ | ✓ | ✗ | ✗ |
| Hide / un-hide an enabled currency (new-record pickers) | ✓ | ✓ | ✗ | ✗ |

### Budget & Period Management (`ADMIN_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View budgets, periods, summaries | ✓ | ✓ | ✓ | ✓ |
| Create / edit / archive budget | ✓ | ✓ | ✗ | ✗ |
| Create / edit / delete period (custom cadence) | ✓ | ✓ | ✗ | ✗ |
| Copy / clear / apply forward a period's plan | ✓ | ✓ | ✗ | ✗ |

### Category & Planned-Amount Management (`WRITE_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View categories | ✓ | ✓ | ✓ | ✓ |
| Create / edit / archive / delete / merge category | ✓ | ✓ | ✓ | ✗ |
| Undo a category merge (within its 24-hour window) | ✓ | ✓ | ✓ | ✗ |
| Reorder categories (one slot up/down per move) | ✓ | ✓ | ✓ | ✗ |
| Set / clear category budget amount | ✓ | ✓ | ✓ | ✗ |

### Transaction Management (`WRITE_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View transactions | ✓ | ✓ | ✓ | ✓ |
| Create / edit / delete transaction | ✓ | ✓ | ✓ | ✗ |
| Attach / remove tags on a transaction | ✓ | ✓ | ✓ | ✗ |
| Bulk-reassign account | ✓ | ✓ | ✓ | ✗ |
| Manage line items | ✓ | ✓ | ✓ | ✗ |

### Tags (`WRITE_ROLES` to write)

Tags are workspace-shared: every member sees every tag.

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View tags / filter and group by tag | ✓ | ✓ | ✓ | ✓ |
| Create / edit / delete a tag | ✓ | ✓ | ✓ | ✗ |

### Bookmarks (personal, no role gate)

Bookmarks are one user's quick-access links (pinned rows render in the
sidebar and More menu, unpinned rows stay on the manage page) - any role,
viewers included, manages only its own rows.

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View / create / edit / reorder / pin / delete own bookmarks | ✓ | ✓ | ✓ | ✓ |

### Favorites (personal, no role gate)

Favorites are one user's saved transaction templates (quick fills on the
create flow) - the bookmarks rule: any role, viewers included, manages only
its own rows.

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View / create / edit / reorder / delete own favorites | ✓ | ✓ | ✓ | ✓ |

> A favorite references an account and/or category; deleting that account or
> category clears the reference (`SET_NULL`) instead of blocking. The create
> form validates references against the loaded active lists, so a favorite
> whose reference was archived since it was made saves with the reference
> cleared instead of failing.

### Notifications (personal, no role gate)

Notifications are one user's reminders, spanning all their workspaces - the
bookmarks rule: any role, viewers included, manages only its own rows.

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View own notifications + unread count, mark them read | ✓ | ✓ | ✓ | ✓ |
| View / update own reminder settings (kinds, moments, remind-at time, timezone, muted workspaces) | ✓ | ✓ | ✓ | ✓ |

### Receipt Attachment & Extraction (`WRITE_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View / download attachments | ✓ | ✓ | ✓ | ✓ |
| Upload / delete attachment | ✓ | ✓ | ✓ | ✗ |
| Trigger extraction | ✓ | ✓ | ✓ | ✗ |

> The attachment extraction endpoint (`POST .../attachments/{aid}/extract`)
> additionally requires the parser to be configured (`PARSER_URL`); otherwise it
> returns `503` and the UI hides it. This applies to that endpoint only, not to
> the receipts queue below.

### Receipts (`WRITE_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| Upload a receipt photo | ✓ | ✓ | ✓ | ✗ |
| View the receipts list / one receipt | ✓ | ✓ | ✓ | ✗ |
| Download the photo | ✓ | ✓ | ✓ | ✗ |
| Retry a receipt | ✓ | ✓ | ✓ | ✗ |
| Delete a receipt | ✓ | ✓ | ✓ | ✗ |
| Save a receipt as a transaction | ✓ | ✓ | ✓ | ✗ |

> Receipts are one queue per workspace: every owner, admin and member sees and
> handles every member's uploads (the uploader is recorded), like transactions.
> Uploading a receipt and saving it by hand work whether or not the parser is
> configured - a parser that is off only leaves receipts `waiting`, and a viewer
> gets `403` on every receipts endpoint.

### Transfer Management (`WRITE_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View transfers | ✓ | ✓ | ✓ | ✓ |
| Create / edit / delete transfer | ✓ | ✓ | ✓ | ✗ |

A transfer between workspaces (moving money to an account in another workspace
of the same user) additionally needs write access in both workspaces. What
each person sees and may do:

| Person | Sees | May do |
|---|---|---|
| Can write in both workspaces | "Main -> Family: Shared" | create, change and delete; both sides change together |
| Is in one workspace only, or can only read the other | "Another workspace" (read access: the real name) | delete their own side; the other side stays |
| Has one workspace | the option is not shown | - |

### Planned & Recurring Management (`WRITE_ROLES`)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View planned | ✓ | ✓ | ✓ | ✓ |
| Create / edit / delete / execute / unpay / restore planned | ✓ | ✓ | ✓ | ✗ |
| View recurring rules | ✓ | ✓ | ✓ | ✓ |
| Create / edit / delete recurring rule | ✓ | ✓ | ✓ | ✗ |

### Workspace Member Management

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View members list | ✓ | ✓ | ✓ | ✓ |
| Add new member | ✓ | ✓ | ✗ | ✗ |
| Manage pending invitations (list, resend, revoke) | ✓ | ✓ | ✗ | ✗ |
| Transfer ownership | ✓ | ✗ | ✗ | ✗ |
| Change member role | ✓ | ✓* | ✗ | ✗ |
| Remove member | ✓ | ✓* | ✗ | ✗ |
| Reset member password | ✓ | ✓* | ✗ | ✗ |
| Disable member 2FA | ✓ | ✓* | ✗ | ✗ |

**\* Admin Restrictions:**
- Cannot manage other admins
- Cannot manage the owner
- Can only manage members and viewers

> Disabling member 2FA follows the same gate as reset password and additionally
> requires the target to have 2FA enabled (`400` otherwise). The member gets an
> email notice and must set up 2FA again at next login.

### Workspace Settings

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| View workspace settings | ✓ | ✓ | ✓ | ✓ |
| Update workspace name, icon, color | ✓ | ✓ | ✗ | ✗ |
| Delete workspace | ✓ | ✗ | ✗ | ✗ |

### Member Settings (Personal)

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| Member settings (personal, no role gate): page defaults, Home layout (own section order + visibility), UI preferences | ✓ | ✓ | ✓ | ✓ |

### Workspace Management

| Action | Owner | Admin | Member | Viewer |
|--------|:-----:|:-----:|:------:|:------:|
| Create new workspace | ✓ | ✓ | ✓ | ✓ |
| Switch between workspaces | ✓ | ✓ | ✓ | ✓ |
| Leave workspace (non-owner) | ✗ | ✓ | ✓ | ✓ |
| Delete workspace (owner only) | ✓ | ✗ | ✗ | ✗ |

## Backend Enforcement

All permissions are enforced server-side in Django Ninja endpoints:

```python
from common.auth import JWTAuth, WorkspaceJWTAuth
from common.permissions import require_role
from workspaces.models import ADMIN_ROLES, WRITE_ROLES

# Authentication + workspace validation (for workspace-scoped endpoints)
@router.get('/endpoint', auth=WorkspaceJWTAuth())
def endpoint(request):
    user = request.auth  # Authenticated User instance
    workspace_id = request.auth.current_workspace_id  # Guaranteed to be set
    
    # Use for_workspace() for queries
    transactions = Transaction.objects.for_workspace(workspace_id)

# Authentication only (for non-workspace endpoints)
@router.get('/workspaces', auth=JWTAuth())
def list_workspaces(request):
    return Workspace.objects.filter(members__user=request.auth)

# Role validation
membership = WorkspaceMember.objects.get(
    workspace_id=workspace_id,
    user=request.auth
)
if membership.role not in ADMIN_ROLES:
    raise HttpError(403, 'Insufficient permissions')

# Or use require_role helper
require_role(request.auth, workspace_id, WRITE_ROLES)
```

## Frontend Visibility

The frontend hides UI elements based on user role:

```typescript
const { canManageAccounts, canManageCurrencies, canWrite, canManageMembers } = usePermissions();

// Button visibility
{canManageAccounts && <Button>New account</Button>}   // ADMIN_ROLES (also budgets)
{canManageCurrencies && <Button>Manage currencies</Button>}  // ADMIN_ROLES - gates the workspace-settings currencies section
{canWrite && <Button>New transaction</Button>}         // WRITE_ROLES (records)
{canManageMembers && <Button>Add member</Button>}

// canManageAccounts / canManageCurrencies / canWrite are the new-model aliases
// of canManageBudgetAccounts / canManageBudgetData (both still exported);
// canManageCurrencies is the same ADMIN_ROLES check as canManageAccounts.
```

## Error Responses

| Code | Description |
|------|-------------|
| 401 | Not authenticated (invalid/missing token) |
| 403 | Not authorized (insufficient permissions) |
| 404 | Resource not found (or access denied to hide existence) |

## Security Notes

1. **Zero Trust**: Every request validates authentication, workspace membership, and role permissions
2. **Resource Isolation**: Users cannot access resources from other workspaces
3. **Cascading Access**: Resources inherit workspace scope through relationships
4. **Audit Trail**: All data records track created_by and updated_by user IDs
