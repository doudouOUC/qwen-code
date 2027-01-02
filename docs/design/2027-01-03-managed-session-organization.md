# Managed Agent Session Pinning and Custom Groups (`session_organization`)

[English](2027-01-03-managed-session-organization.md) | [简体中文](2027-01-03-managed-session-organization.zh-CN.md)

Status: Implemented (#23043). Date: 2027-01-03.

## Problem and Current State

Managed Agent sessions support rename, archive, unarchive, and delete, but cannot be pinned, tagged with a quick color, or assigned to custom workspace groups. The legacy local daemon already exposes this capability as `session_organization` (see [qwen-serve-protocol.md](../developers/qwen-serve-protocol.md) and `SessionOrganizationService`), and [capability-parity.ts](../../packages/serve/src/capability-parity.ts) currently records `session_organization` as `NO_MANAGED_EQUIVALENT`.

Client-side substitutes cannot meet the requirements:

- Browser storage does not survive switching browsers or devices.
- Workspace-local files require a running runtime, generate shell/file traffic for sidebar metadata, and lack transactional multi-replica concurrency control.
- Session lists are keyset-paginated by `gmt_create DESC, session_id DESC`, so clients cannot assemble a complete pinned section or group view without scanning every page.

## Goals and Scope

### In Scope

- Control-plane persistence for per-session organization (`isPinned`, `pinnedAt`, `groupId`, `color`, `updatedAt`) and per-workspace custom groups (`id`, `name`, `color`, `order`, `createdAt`, `updatedAt`).
- WebShell RPC routes (`/api/agent/web-shell/v1/...`) and Public REST twins (`/v1/agents/...`) for updating session organization and managing workspace session groups.
- Server-side session listing extensions (`view=organized`, `group=all|pinned|ungrouped|<groupId>`, optional `workspaceId`) with stable keyset pagination and no filesort on the default unpinned path.
- Capability advertisement on workspace discovery (`capabilities.sessionOrganization`) and session projections (`capabilities.sessionOrganization`), plus parity matrix registration (`packages/serve/src/capability-parity.ts`).
- WebShell client, provider, sidebar bridge, and UI integration for Managed session pinning, color tags, and custom groups.

### Out of Scope

- Pinning whole workspaces (#12444).
- Real-time cross-tab push of organization edits (reload and explicit refresh reconcile state).
- Moving sessions between workspaces.
- ACP JSON-RPC extensions (`session_organization` is REST-only in the daemon contract).

## Design

### 1. Ownership and Access Control

- **Scope**: Custom groups belong to `(tenant_id, workspace_id)` and session organization belongs to `(tenant_id, session_id)`, matching the daemon's workspace-level organization contract and Managed Agent's rename ownership model.
- **Session organization write**: Requires an authenticated actor (`401 actor_required`) and a visible non-`DELETED`, non-`IMPORTING` session:
  - Foreign tenant, missing session, `DELETED`/`IMPORTING`, `owner_only = 1` non-owner, or bound workspace without a read grant (or `REMOVED`) returns `404 session_not_found`.
  - Bound session caller with only `READER` role returns `403 session_operation_forbidden`; `OPERATOR` and `OWNER` are admitted.
  - Works across `ACTIVE`, `CLOSED`, and `ARCHIVED` sessions, while a turn is running or when the runtime is stopped, and never starts a runtime or calls the Harness.
  - Assigning a non-null `groupId` requires the session to be bound to a workspace and the group to exist in that same `(tenant_id, workspace_id)`; otherwise returns `404 group_not_found`. Unbound sessions may set `isPinned`, `color`, and `groupId: null`.
- **Workspace group read**: Requires an authenticated actor (`401 actor_required`) and a read grant (`READER`, `OPERATOR`, or `OWNER`) on a non-`REMOVED` workspace; otherwise returns `404 workspace_not_found`.
- **Workspace group write (create/update/delete)**: Requires an authenticated actor (`401 actor_required`), a readable non-`REMOVED` workspace (`404 workspace_not_found`), and `OPERATOR` or `OWNER` role (`403 workspace_forbidden` for `READER`).

### 2. Compatible Schema Migration (`V34__compat_session_organization.sql`)

Two additive tables are introduced in a `compat_`-marked Flyway migration so older builds continue starting without migrating (per [2026-12-21-managed-schema-compatible-migrations.md](2026-12-21-managed-schema-compatible-migrations.md)). Existing `ma_session` columns, locks, and `gmt_modified` are left untouched.

- **`ma_session_group`**:
  - Columns: `tenant_id`, `workspace_id`, `group_id`, `name`, `name_normalized` (trimmed lowercase for case-insensitive uniqueness under `utf8mb4_bin`), `color`, `sort_order` (`BIGINT`), `gmt_create`, `gmt_modified`, `id` (`AUTO_INCREMENT` PK).
  - Keys/Indexes: `uk_ma_session_group_business_key (tenant_id, group_id)`, `uk_ma_session_group_name (tenant_id, workspace_id, name_normalized)`, `idx_ma_session_group_workspace (tenant_id, workspace_id, sort_order, name, group_id)`.
- **`ma_session_organization`**:
  - Columns: `tenant_id`, `session_id`, `workspace_id` (nullable copy from `ma_session`), `is_pinned` (`TINYINT UNSIGNED DEFAULT 0`), `pinned_at` (`BIGINT UNSIGNED NULL`), `group_id` (`VARCHAR(64) NULL`), `color` (`VARCHAR(16) NULL`), `gmt_create`, `gmt_modified`, `id` (`AUTO_INCREMENT` PK).
  - Keys/Checks/Indexes: `uk_ma_session_organization_business_key (tenant_id, session_id)`, `ck_ma_session_organization_boolean_values`, `ck_ma_session_organization_pinned`, `idx_ma_session_organization_pinned (tenant_id, is_pinned, pinned_at, session_id)`, `idx_ma_session_organization_group (tenant_id, group_id, session_id)`.

### 3. Validation and Lifecycle Semantics

- **Color options**: Preset tokens are `["red", "orange", "yellow", "green", "blue", "purple"]`. Group `color` accepts a preset token or `#RRGGBB` hex (normalized lowercase); session `color` accepts a preset token or `null` (`400 invalid_group_color`).
- **Group `name`**: Trimmed 1–64 characters with no control, zero-width, or bidirectional override characters (`400 invalid_group_name`). Case-insensitive trimmed uniqueness per workspace (`409 group_name_conflict`). Maximum 200 groups per workspace (`400 group_limit_reached`).
- **Group `order` & update**: Safe integer (`-9007199254740991` to `9007199254740991`, `400 invalid_group_order`). Defaults on create to `MAX(sort_order) + 1` (or `0` when empty). Groups sort by `(sort_order ASC, name ASC, group_id ASC)`. An empty group update patch returns `400 invalid_request`.
- **Group delete**: Runs in one transaction: removes the group row and clears `group_id = NULL, gmt_modified = now` on referencing `ma_session_organization` rows while preserving `is_pinned`, `pinned_at`, and `color`. Returns `{ "deleted": true }` when removed or `{ "deleted": false }` when absent.
- **Session organization update (tri-state PATCH)**: Uses JSON presence semantics so omitted fields remain unchanged while explicit `null` clears `groupId` or `color`. Setting `isPinned: true` keeps an existing `pinnedAt` unchanged; `isPinned: false` clears `pinnedAt`. Clearing all fields retains the row with an updated `gmt_modified` timestamp so clients can reconcile stale background polls. An empty patch returns `400 invalid_request`.
- **Activity time invariance**: Organization writes never modify `ma_session.gmt_modified` or `ma_session.version`, preserving session activity timestamps and default time-sorted list order.
- **Archive & delete**: Archiving/unarchiving does not touch `ma_session_organization`. Deleting a session synchronously deletes its `ma_session_organization` row when `DELETE` completes in `AgentLifecycleOperations.completeOperation`, with fallback cleanup in `ManagedSessionRetirementStore.deleteOwnerBatch`.
- **Timestamps on the wire**: Organization timestamps (`pinnedAt`, `updatedAt`, `organizationUpdatedAt`, and group `createdAt`/`updatedAt`) are serialized as UTC ISO-8601 strings matching the daemon protocol.

### 4. Server-Side List Views, Filters, and Pagination

- `POST /api/agent/web-shell/v1/sessions/query` (`WebShellListRequest`) and `GET /v1/agents/sessions` accept optional `view` (`"organized"`), `group` (`"all" | "pinned" | "ungrouped" | "<groupId>"`), and `workspaceId` (`workspace_id` on Public).
- `group` without `view=organized` returns `400 invalid_session_group_filter`. Unknown `view` returns `400 invalid_session_view`. An unknown or unauthorized `<groupId>` returns `404 group_not_found`.
- Filter semantics match the daemon:
  - `pinned`: `is_pinned = 1`.
  - `ungrouped`: `group_id IS NULL AND color IS NULL`.
  - `<groupId>`: `group_id = ? AND color IS NULL`.
  - `all`: all authorized sessions ordered with pinned first, then unpinned.
- **Two-phase keyset pagination** avoids cross-table MySQL filesort:
  - For `view=organized` with `group=all`, Phase `P` queries pinned rows driving from `ma_session_organization` joined to `ma_session` ordered by `(ma_session.gmt_create DESC, ma_session.session_id DESC)`; when Phase `P` exhausts before filling `limit`, Phase `U` fills the remaining slots from `ma_session` (`idx_ma_session_list`) filtered to unpinned rows.
  - Default requests without `view`/`group`/`workspaceId` keep the existing `v3:` cursor format. Organized or workspace-filtered requests emit a `v4:` cursor binding normalized filter parameters, section (`P` or `U`), and `(createdAt, sessionId)` (or `U:START` when Phase `P` ended exactly on the page boundary while Phase `U` still has rows).
- Session projections (`sessions/query`, `sessions/get`, `sessions/search`, and public `GET /v1/agents/sessions`, `GET /v1/agents/sessions/{sessionId}`) batch-load organization state in one query and populate `isPinned`, `pinnedAt`, `groupId`, `color`, `organizationUpdatedAt`, and `capabilities.sessionOrganization`.

### 5. HTTP Surface and Capabilities

| Capability                       | WebShell Route (`POST /api/agent/web-shell/v1/...`) | Public Route (`/v1/agents/...`)                             | RuleClass                         |
| -------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| `SESSION_ORGANIZATION_UPDATE`    | `/sessions/organization/update`                     | `PATCH /sessions/{sessionId}/organization`                  | `SESSION_PR_OPERATOR`             |
| `WORKSPACE_SESSION_GROUP_LIST`   | `/workspaces/session-groups/query`                  | `GET /workspaces/{workspaceId}/session-groups`              | `WORKSPACE_INSTRUCTIONS_READER`   |
| `WORKSPACE_SESSION_GROUP_CREATE` | `/workspaces/session-groups/create`                 | `POST /workspaces/{workspaceId}/session-groups`             | `WORKSPACE_INSTRUCTIONS_OPERATOR` |
| `WORKSPACE_SESSION_GROUP_UPDATE` | `/workspaces/session-groups/update`                 | `PATCH /workspaces/{workspaceId}/session-groups/{groupId}`  | `WORKSPACE_INSTRUCTIONS_OPERATOR` |
| `WORKSPACE_SESSION_GROUP_DELETE` | `/workspaces/session-groups/delete`                 | `DELETE /workspaces/{workspaceId}/session-groups/{groupId}` | `WORKSPACE_INSTRUCTIONS_OPERATOR` |

- Workspace discovery (`POST /api/agent/web-shell/v1/workspaces/query` and `GET /v1/agents/workspaces`) advertises `capabilities.sessionOrganization` (`session_organization` on Public).
- Session capabilities (`WebShellSessionCapabilities` and `SessionCapabilities`) advertise per-session `sessionOrganization` (`session_organization` on Public) reflecting the caller's write authorization.
- `packages/serve/src/capability-parity.ts` updates `session_organization` to `managed` with surface evidence for all five capabilities.

### 6. WebShell Client Integration

- Regenerate `packages/web-shell/client/components/managed/generated/managed-agent-api.ts` from the updated OpenAPI spec.
- Extend `JavaManagedAgentClient`, `ManagedAgentProvider`, and `createJavaManagedAgentProvider` with `organization` methods and list filter forwarding.
- Update `managed-sidebar-bridge.ts` merge helpers so background polls and detail reads preserve newer organization metadata even when `session.updatedAt` is unchanged.
- In `ManagedSessionsPage`, fetch a dedicated `view: 'organized', group: 'pinned'` catalog (following cursor continuation up to 10 pages / 500 pinned sessions) when `sessionOrganization` is supported so pinned sessions older than page 1 always appear in the Pinned section without disturbing `startManagedBackgroundPoll`'s creation-time probe cursor on the main list.
- In `ManagedWorkspaceNavigation` and `ManagedSessionActions`, gate pin/color/group controls on advertised capabilities, give pinned sessions a single owner in the top Pinned section (excluding them from workspace color/custom/ungrouped buckets while the Pinned section is active, matching the local daemon), reuse `SessionGroupSection` and pinned-timestamp ordering (`pinnedAt ASC, sessionId ASC`), and support workspace group creation, rename/recolor, deletion, and session assignment on desktop and touch viewports.

## Constraints and Risks

- `ClassSizeRatchetTest` caps persistence classes at 800 lines; keep organization store and organized session queries in dedicated new classes (`JdbcManagedSessionOrganizationStore`, `AgentSessionOrganizationQueries`) rather than growing `AgentSessionQueries` or `ManagedAgentStore`.
- `ModuleArchitectureTest` enforces package ownership and dependency direction: interfaces/records live in `contracts`, JDBC implementations in `persistence`, authorization/orchestration service in `control-plane`, and HTTP controllers in `server`.
- Local MySQL 8.4 integration tests must run in CI if the local environment lacks a runnable `mysqld` binary; H2 tests alone do not substitute for MySQL acceptance.

## Validation Plan

- **Java unit & contract tests (H2)**:
  - Store tests covering group CRUD, case-insensitive uniqueness, 200-group limit, delete clearing `groupId` while keeping `isPinned`, tri-state session updates, `pinnedAt` preservation, archive retention, delete cleanup, and `gmt_modified` invariance.
  - Controller & service tests covering tenant/actor isolation (foreign tenant 404, unauthorized workspace 404, `READER` write 403, `owner_only` 404, `REMOVED` workspace 404, cross-workspace group 404), stopped runtime / running turn / archived session support, and organized/pinned/ungrouped/group pagination across page boundaries.
  - Gate tests: `ModuleArchitectureTest`, `ClassSizeRatchetTest`, `SurfaceRegistryGateTest`, `SurfaceAdmissionAcceptanceTest`, `ManagedAgentApiContractTest`, `ManagedSchemaTest`, `ManagedSchemaCompatibleMigrationTest`, `ManagedSchemaConfigurationTest`, `ManagedLocalH2MigrationTest`, Checkstyle (both executions), and SpotBugs.
- **MySQL 8.4 integration tests**: `ManagedSessionOrganizationMySqlIT`, `ManagedSchemaMySqlIT`, `ManagedSchemaCompatibleMigrationMySqlIT` (CI-gated when local MySQL is unavailable).
- **TypeScript & WebShell tests**: `npm run build && npm run typecheck`, `packages/serve` `capability-parity.test.ts`, and WebShell unit tests covering client, provider, sidebar bridge merge, pinning, and custom group UI.

## Acceptance Criteria

- Pin, color, and group state persists in SQL and survives page reload, server restart, and different browsers.
- Reading and mutating organization works while the runtime is stopped or a turn is running, and never starts a runtime.
- A pinned session older than page 1 appears in the Pinned section via server-side `view=organized` / `group=pinned`.
- Tenant and actor isolation matches rename's read/write boundaries without disclosing unauthorized sessions or groups.
- Archiving keeps organization state; deleting a session removes it.
- Changing organization does not modify session activity time (`updatedAt`) or default time-sorted list order.
- Clients show organization controls only when the server advertises `sessionOrganization`.
