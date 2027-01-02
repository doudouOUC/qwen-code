# W7: Admission for isolated Personal Worker delegation

[English](managed-w7-isolation.md) | [简体中文](managed-w7-isolation.zh-CN.md)

## Decision and evidence

**Refusal regression only.** On #23639 plus DW5 (`9385314a4b3dc`), creating a registered `pw_*` Workspace does not authorize automatic writes. An approved Agent edit or foreground Shell command is not evidence that a delegated writer is isolated. No production flag, SQL, Worker, Gateway or launcher changes.

- In `worker-gateway/src/worker-worktree.ts`, the Worker `create` call precedes `registerWorkspace` with `idempotencyKey`. Registration deduplication alone cannot guarantee one checkout. `serve/src/managed-local-worker-worktree.ts` returns `workspace`, `branch`, `baseCommit` and `sourceWorkspaceId`, not a lifetime exclusive lease, stop acknowledgement or final delivery.
- `QwenHostedHarnessConnector.mayDelegateWorktree` requires a matching local project. EXTERNAL_SHELL is also foreground-only. `SessionDelegationStore.Source.mayDelegate` requires a public Shell, excluding both EXTERNAL profiles.
- In `SessionDelegationService.create`, `local` means equal Workspace IDs, not storage locality. Cross-Workspace creation rejects a worktree envelope; same-Workspace creation needs `JdbcSessionDelegationStore.localProject`, which joins registered LOCAL storage. Neither can safely provision a new remote checkout. Keep LOCAL frozen delivery and ordinary delegation unchanged.

## Conditions for wiring (not implemented)

1. Require W6a/b proof from the authenticated Worker for this tenant, node, repository, physical checkout, execution domain and generation. Fence competing writers across aliases and replicas, including shared Git metadata. A declared feature, path or Workspace ID alone cannot qualify. Fail closed on stale or missing proof.
2. Reuse writer authorization, committed child intent, source Turn, owner and all authors' grants and frozen approval policy. Reject plan mode, recursive delegation and policy widening. Obtain explicit approval before provisioning or writing; recheck grants and policy on the registered destination before dispatch. Advertise only on eligible Hosted create/load paths.
3. Reserve one durable operation per tenant, parent Session and child run. Reconcile DW5 create/register by the same operation identity after disconnect; never blindly recreate. Bind the returned independent `pw_*` generation, not the parent or a caller-selected path. Admit one child and first Turn, then replay the existing delegation answer. Do not hold a database transaction across Worker I/O.
4. An early stop wins before launch. After dispatch, request stop and retain the fence until the Worker confirms process termination; quarantine unknown outcomes. Require a Worker-confirmed delivery bound to the operation, repository, generation, child Turn, base and resulting commit before stacking. Never infer remote state from control-plane HEAD or LOCAL receipts. Preserve dirty or unpublished work.

## Acceptance and open question

`QwenHostedHarnessDelegationTest` checks both Hosted decisions. `SessionDelegationDispatchTest` checks persistent refusal without a target, replay after eligibility changes and EXTERNAL storage with a still-readable local repository. Use existing LOCAL success and stop cases as controls. These fixtures do not certify NAT execution.

Before opening admission, specify how W6a/b proofs, stop acknowledgements and delivery receipts survive reconnect and expire. Verify with independent hosts, concurrent aliases, revoked grants, duplicate dispatch, disconnect during creation, stop races and stale delivery. Require one checkout and one child on success, no automatic writes on refusal and no duplicate effects after recovery.
