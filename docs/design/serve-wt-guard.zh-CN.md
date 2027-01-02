# Serve 拒绝不支持的工作树创建保护参数

[English](serve-wt-guard.md) | [简体中文](serve-wt-guard.zh-CN.md)

状态：已在本地实现，并完成模拟 Gateway/Java 定向回归验证。

## 问题

Serve 的 `/v1/personal-workers/workspaces/:workspaceId/worktree` 路由使用默认剥离未知字段的 schema 解析 `create` 请求。若调用方在 Serve 尚未支持前传入较新的工作树创建保护字段或内部补偿字段，剥离行为会把受保护的 `create` 静默降级为普通 `create`。

## 方案与范围

- 使用 `z.never().optional()` 显式按存在性拒绝九个保留 `create` 字段（`checkoutIdentity`、`expectedMarker`、`checkoutMarker`、`scope`、`worktreeInspect`、`allowCheckoutReceipts`、`operationId`、`requestDigest`、`compensationId`），包括值为 `null` 和 `false` 的情况，在接触 Worker Gateway 或 Java 之前返回 HTTP `400`。
- 保留普通 `create` 与 `inspect` 对无关额外字段（如 `actorId`）的默认剥离行为，不将 schema 改为 `.strict()`，以维持既有兼容性。
- 保持内部补偿操作（`compensateCreate`）被操作联合类型拒绝，并维持成功/错误响应的白名单投影，确保不外泄内部字段（`compensationId`、`operationId`、`requestDigest`），同时保留既有的公开恢复状态（`compensation`、`canonicalRoot`、`compensationErrorCode`）。
- 超出范围：不实现受保护工作树创建，也不对外暴露补偿凭据。

## 约束与后续工作

- 后续在 `create` 上引入任何新的保护字段时，必须显式更新保留列表或在 Serve 层实现完整支持。
- `packages/qwen` 无对应路由；此防降级护栏位于共享的 `packages/serve` worker 管理层。

## 验收标准

- 模拟 Gateway/Java 单元测试验证：九个保留字段各自在有无 `idempotencyKey` 时均返回 HTTP `400`，且上游调用次数为零。
- 模拟 Gateway/Java 单元测试验证：普通 `create`（有无 `idempotencyKey`）继续剥离 `actorId`、按预期转发请求体，并完成 Java 注册、物化与能力同步确认。
- 模拟 Gateway/Java 单元测试验证：`inspect` 继续剥离未知字段，并仅投影白名单响应字段。
- 隔离内存边界验证确认：内部 `compensateCreate` 被 `parseWt` 拒绝，且向成功或错误响应注入的 `compensationId` / `operationId` / `requestDigest` / `allowCheckoutReceipts` 不会被 `handleWt` 外传，同时公开恢复字段保持正常投影。
