# Managed Web Shell sidebar status filters

[English](managed-sidebar-status-filters.md) | [简体中文](managed-sidebar-status-filters.zh-CN.md)

## Gap and scope

Local Daemon Web Shell ships `All` / `Needs me` status filter pills and the `Filter sessions` menu (`In progress`, `Waiting on others`, and actionable reasons) via `SessionActionQueue` ([sidebar-action-view.md](sidebar-action-view.md)). Managed Web Shell previously lacked this triage surface in both modes:

- **Pure Managed** (`--managed-only`, `--managed-web`, embedded Managed): `ManagedSessionsPage` only offered `Unarchived` / `Archived`, with pending actions hidden behind the inbox modal.
- **Dual-source Managed** (`qwen serve --managed`): `WebShellSidebar` explicitly disabled `useSidebarActionQueue` whenever `managedWorkspaces` was mounted or a Managed workspace filter was selected.

This change brings parity across both Managed surfaces while reusing `buildSessionActionQueue`, `SessionActionQueue`, `buildManagedSessionDetailsModel`, and the six-locale `sessionActionMessages` table.

## Contract and data-freshness rules

- **Shared classification**: Managed session summaries are adapted through `buildManagedSessionDetailsModel` into `DaemonSessionSummary` rows with a namespaced `managed:<workspaceId>` key (displaying the human-readable workspace label or `No-workspace sessions`) and classified by `buildSessionActionQueue` + the shared row builder (`buildSessionActionQueueRows`). Archived sessions and archived views are excluded.
- **Active-session live attention overlay**: `/sessions/get` omits `pendingApproval` and `pendingQuestion`, and background polling skips the active session. Before classification, live `approvals.actions` (when loaded without error) authoritatively updates the active session's approval/question flags so newly raised or resolved prompts are reflected immediately and never drop an active session out of `Needs me`. If the active session summary is not yet present in the paged list, it is included directly.
- **On-demand cursor pagination**: When `filter === 'all'` and the filter menu is closed, zero extra `listSessions` calls are issued; the `Needs me` badge reflects loaded sessions with partial (`N+`) semantics. When a non-`all` filter is active or the filter menu opens, `useManagedActionQueue` walks `provider.listSessions` across `nextCursor` (with cycle detection and abort on cancel/unmount). Known rows stay visible while loading or on partial failure; definitive counts and the empty state only appear on `complete` coverage.
- **Idle-to-attention refresh**: While a non-`all` filter is active (`filtered === true`), a visibility-aware low-frequency refresh (15 s, paused while `document.hidden`, resumed on visibility return) keeps the filtered queue fresh even when no session was previously running or pending. Inbox and PR acknowledgement events update rows immediately without rescanning.
- **Surface ownership**:
  - Pure Managed (`!home`): `ManagedSessionsPage` mounts `SessionActionQueue` inside the unarchived session navigation (hidden in `Archived` and during embedded inline search), persisting filter state under `managed:<provider.storageKey>`.
  - Dual-source (`home` + `WebShellSidebar`): `WebShellSidebar` owns the single unified `SessionActionQueue` bar, merges Local and Managed rows without key collisions, combines coverage (`loading` > `error`/`partial` > `complete`) and `Retry`, and propagates `actionQueueEnabled` / `actionQueueFiltered` down through `ManagedSidebarHostFilters`. Legacy custom `sessionContent` remains excluded; `lockedWorkspaceCwd` excludes Managed rows so a workspace-locked sidebar stays scoped.

## Acceptance

- Pure Managed standalone/embedded: switching between `All`, `Needs me`, `Waiting on others`, and reason filters; active-session approval/question overlay (raise and resolve); >50-session cursor pagination (`loading`, `partial`/`error` + `Retry`, `complete`); background idle-to-attention refresh; hidden in `Archived` view.
- Dual-source `WebShellSidebar`: merged Local + Managed rows, non-colliding keys, Managed row selection routing without calling local `onLoadSession`, combined coverage and `Retry`, `managed:<workspaceId>` filter compatibility, `lockedWorkspaceCwd` isolation, and legacy `sessionContent` exclusion.
