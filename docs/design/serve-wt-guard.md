# Reject Unsupported Worktree Create Safeguards in Serve

[English](serve-wt-guard.md) | [简体中文](serve-wt-guard.zh-CN.md)

Status: Implemented and verified locally with mocked Gateway/Java regression tests.

## Problem

The Serve `/v1/personal-workers/workspaces/:workspaceId/worktree` endpoint parses `create` payloads with a stripping schema. If a caller sends newer worktree-create safeguard or internal compensation fields before Serve supports them, stripping those keys silently downgrades a protected `create` into an ordinary `create`.

## Decision and Scope

- Explicitly reject presence of nine reserved `create` fields with `z.never().optional()` (`checkoutIdentity`, `expectedMarker`, `checkoutMarker`, `scope`, `worktreeInspect`, `allowCheckoutReceipts`, `operationId`, `requestDigest`, `compensationId`), including `null` and `false` values, returning HTTP `400` before touching Worker Gateway or Java.
- Preserve default stripping for unrelated extra fields (such as `actorId`) on ordinary `create` and `inspect` requests instead of switching the schema to `.strict()`, maintaining backward compatibility.
- Keep internal compensation operations (`compensateCreate`) rejected by the operation union and keep response/error projection allowlist-based so internal fields (`compensationId`, `operationId`, `requestDigest`) are never exposed, while retaining existing public error recovery status (`compensation`, `canonicalRoot`, `compensationErrorCode`).
- Out of scope: implementing protected worktree creation or exposing compensation receipts.

## Constraints and Follow-up

- Any new safeguard field introduced on `create` requires updating the reserved list or implementing full support in Serve.
- Downstream `packages/qwen` has no counterpart route; this guard lives in shared `packages/serve` worker management.

## Validation Criteria

- Mocked Gateway/Java unit tests verify that each of the nine reserved fields (with and without `idempotencyKey`) returns HTTP `400` with zero upstream calls.
- Mocked Gateway/Java unit tests verify that ordinary `create` (with and without `idempotencyKey`) strips `actorId`, forwards the expected body, and confirms Java registration, materialization, and capability sync.
- Mocked Gateway/Java unit tests verify that `inspect` strips unknown fields and projects only allowlisted response fields.
- Targeted in-memory verification confirms that internal `compensateCreate` is rejected by `parseWt` and that injected `compensationId` / `operationId` / `requestDigest` / `allowCheckoutReceipts` fields are not leaked by `handleWt` in success or error responses while public recovery fields remain projected.
