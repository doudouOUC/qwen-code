# Local Managed Workspace Native `grep_search` Alignment

[English](local-workspace-grep-search.md) | [简体中文](local-workspace-grep-search.zh-CN.md)

- **Status**: Implemented (PR 1b follow-up to [DW2](external-workspace-grep-search.md), #23867)
- **Date**: 2027-01-03

## 1. Problem Statement & Context

[DW2 (`external-workspace-grep-search.md`)](external-workspace-grep-search.md) landed contained `grep_search` across Core `RipGrepTool` and the Runtime Worker executor (Slice 1, #23657), Java Runtime Broker read-only admission and lifecycle verification (Slice 2, #23656), and External Workspace capability negotiation + Hosted Harness plumbing (Slice 3).

However, Local Managed Workspaces — including `qwen serve --managed` (`hosted-workspace-shell/1`), ordinary file sessions (`hosted-workspace-files/1..4`), and read-only snapshot children (`hosted-workspace-read/1`) — still omitted `grep_search`, forcing models to shell out to `rg`/`grep` (losing read-only parallel batching, search pre-approval, and structured containment) or scan files via `glob` + `read_file`.

## 2. Goals & Non-Goals

### Goals

1. Expose `HOSTED_GREP_TOOL` (`grep_search`) on Local Managed Workspace search profiles (`hosted-workspace-files/1..4`, `hosted-workspace-shell/1,3,4`) and snapshot read-only child profiles (`hosted-workspace-read/1`).
2. Allow `grep_search` as a read-only tool in both Public Plan Mode (`HOSTED_PUBLIC_PLAN_READS`) and Team-Member Plan Mode (`HOSTED_PLAN_MODE_READS`).
3. Support read-only extension package asset searching via `extension_source` (`extensionToolDeclaration`, `extensionToolInput`, `managed-extension-context-setup`, and `ManagedToolExecutor`), preserving strict containment inside `selected.assetRoot` and leaving regex `pattern` arguments untouched when they contain `extension://`.
4. Admit `grep_search` in public/package child agent launch allowlists across Hosted Harness (`hosted-workspace-tool-turn.ts`) and Java (`ManagedExtensionAgentLaunch.java`).

### Non-Goals

- **Resident / CSI Workspaces remain excluded**: `this.residentWorkspace` continues to declare only `HOSTED_WORKSPACE_FILE_TOOLS` (`read_file`, `write_file`, `edit`) and refuses `grep_search` before Broker acquisition.
- **Confined Shell, Memory-only, and Team-Lead profiles remain unchanged** (none of them declare `glob`).
- **External Workspace capability negotiation stays fail-closed**: `hosted-workspace-external-files/1` and `hosted-workspace-external-shell/1` continue to require `grepSupported === true` from `/runtimes:capabilities`.
- **No new `WorkspaceToolProfiles` version, `capabilityDigest`, or SQL Flyway migration**: follows the precedent in [Managed Workspace basic tool alignment](2026-11-06-managed-basic-tools.md).

## 3. Design Decisions & Rationale

| Surface                      | Decision                                                                                                                                                                                                                                                                                                                                            | Rationale                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local search & read profiles | Declare `HOSTED_GREP_TOOL` alongside `HOSTED_GLOB_TOOL` under `isHostedWorkspaceSearchProfile(this.profile)` and in `HOSTED_WORKSPACE_READ_TOOLS`.                                                                                                                                                                                                  | Matches how `glob` is declared in [2026-11-06-managed-basic-tools.md](2026-11-06-managed-basic-tools.md). `managed-local` and paired Local/SSH workers already ship Slice 1's contained `RipGrepTool` + `prepareManagedGrep`, and Slice 2 already admits `grep_search` in the Java Runtime Broker and `WorkspaceProfileLifecycleVerifier`. |
| Approval & concurrency       | Reuse `SEARCH_PREAPPROVED_TOOLS` (`['glob', 'grep_search']`), `isHostedWorkspaceGlobProfile`, and `HOSTED_READONLY_BROKER_TOOL_NAMES`.                                                                                                                                                                                                              | Local search and read profiles are already covered by `isHostedWorkspaceGlobProfile`, so `grep_search` is automatically pre-approved in `default`/`auto`/`auto-edit` modes and runs up to 6-way parallel without new approval policy code.                                                                                                 |
| Plan Mode                    | Add `'grep_search'` to `HOSTED_PUBLIC_PLAN_READS` and `HOSTED_PLAN_MODE_READS`, and update refusal copy.                                                                                                                                                                                                                                            | `grep_search` is strictly read-only with zero workspace side-effects; allowing it in Plan Mode eliminates shell fallback during planning.                                                                                                                                                                                                  |
| Extension `extension_source` | Admit `'grep_search'` in `extensionToolDeclaration`, `extensionToolInput`, `checkHostedGrepInput(..., allowExtensionSource)`, and `managed-extension-context-setup`. Rewrite `extension://` **only** on `path` (never on regex `pattern`). Skip workspace sibling-session callbacks in `ManagedToolExecutor` when `tools.extensionAssets === true`. | Preserves regex patterns that literally search for `extension://...` strings, while keeping extension asset searches strictly contained within `selected.assetRoot` (`containmentRoot` + `realpath` verification + `revalidate()`).                                                                                                        |
| Public/package child launch  | Add `'grep_search'` to `hosted-workspace-tool-turn.ts` child `allowed` filter and Java `ManagedExtensionAgentLaunch.profileTool()`.                                                                                                                                                                                                                 | Keeps Hosted Harness child launch snapshot pinning and Java `ManagedExtensionAgentLaunch.require()` validation consistent on both ordinary and read-only profiles.                                                                                                                                                                         |

## 4. Constraints & Risks

- **Paired deployment assumption for Local/SSH workers**: Local Managed Workspaces declare `grep_search` directly without per-turn `/runtimes:capabilities` probing (matching `glob`), so Local/SSH worker binaries must include Slice 1 (#23657). `qwen serve --managed` runs Harness and Local Runtime Workers from the same `runtime.cliEntry` bundle.
- **Exact tool-declaration matching on recovery**: Pending approvals saved before this change carry the prior declaration snapshot; as documented in [2026-11-06-managed-basic-tools.md](2026-11-06-managed-basic-tools.md), recovery refuses mismatched schemas rather than silently relaxing validation.
- **Token budget**: Adding `HOSTED_GREP_TOOL` adds 992 wire JSON chars (~248 tokens) to `hosted-workspace-shell/1`, raising the 10-tool Managed Local baseline from ~1,930 to ~2,178 tokens while retaining `ask_user_question`.

## 5. Validation Plan & Acceptance Criteria

1. **Profile declarations & exclusions**:
   - Local `hosted-workspace-files/1..4`, `hosted-workspace-shell/1,3,4`, and `hosted-workspace-read/1` declare `grep_search` alongside `glob`.
   - Resident/CSI workspaces omit and refuse `grep_search` before Broker acquisition.
   - External `/1` profiles still omit and refuse `grep_search` when `grepSupported === false`.
2. **Plan Mode**: Public Plan Mode and Team-Member Plan Mode advertise and execute `grep_search` while continuing to refuse mutating tools.
3. **Extension assets**: `extensionToolDeclaration`, `extensionToolInput`, `checkHostedGrepInput`, and `ManagedToolExecutor` (`managed-context-worker`) accept `grep_search` with `extension_source` and `extension://<id>/<rel>` `path`, preserve literal `extension://` regex `pattern` strings, and enforce `selected.assetRoot` containment.
4. **Child launch**: `HostedWorkspaceToolTurn` and Java `ManagedExtensionAgentLaunch` admit `grep_search` for package/public child agents on `files/*`, `shell/*`, and `read/1`.
5. **Checks**: TypeScript build, `tsc --noEmit`, Prettier, ESLint, Oxlint, `ts-file-size-ratchet.mjs`, `check-serve-boundary.mjs`, affected Vitest suites, plus Java focused tests and both Checkstyle executions (`checkstyle:check` and `checkstyle:check@runtime-broker-checkstyle`).
