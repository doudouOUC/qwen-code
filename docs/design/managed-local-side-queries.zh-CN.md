# Managed Local `/btw` 与 `/recap` 侧向查询（目录与默认模型支持）

[English](managed-local-side-queries.md) | [简体中文](managed-local-side-queries.zh-CN.md)

## 背景与范围

Managed Agent Server、Hosted Harness（`side-query/1`）与 Managed Web Shell 已完整实现了 actor 私有的 `/btw` 与 `/recap` 侧向查询链路，但此前强制要求 Session 绑定不可变的显式 `model_config`（`ma_session.model_config_digest != null`）。由于 `qwen serve --managed`（Managed Local）创建的 Session 全部使用宿主模型目录或默认模型（`model_config_digest == null`，同时也借此保留 `capabilities.modelChange`），导致 Managed Local 无法使用 `/btw` 和 `/recap`。

本变更通过新增开关 `qwen.managed-agent.side-queries-catalog-models-enabled`（默认 `false`）支持目录/默认模型 Session 的侧向查询：多租户托管部署保持默认 fail-closed，而 `managed-local`（`application-managed-local.yml` 与 `qwen serve --managed`）默认启用 `/btw` 与 `/recap`。

## 契约与不变量

- **配置与默认 fail-closed**：
  - `application.yml` 中 `qwen.managed-agent.side-queries-enabled` 与 `qwen.managed-agent.side-queries-catalog-models-enabled` 均保持默认 `false`。
  - `application-managed-local.yml` 与 `managedLocalJavaEnvironment()`（`SPRING_APPLICATION_JSON`）同时开启两项开关。
  - `capabilities.modelChange` 仍仅依赖 `session.modelConfigDigest() == null`，因此 Managed Local Session 在获得 `capabilities.sideQueries: true` 的同时完整保留切换模型能力。
- **零表结构迁移的规范化摘要**：
  - 对具备显式 `model_config` 的 Session 行为完全不变（`modelResolution: "explicit"`，Harness 照常请求 `POST /model-config`）。
  - 对无显式 `model_config` 且开启 `side-queries-catalog-models-enabled` 的 Session，`SideQueryModels` 解析当前目录 `TurnModelSelection`（或 `AgentDefinition` 固定模型，或宿主默认模型），将其规范化 JSON 哈希为 71 字符的 `sha256:<64 hex>` 摘要写入 `ma_side_query.model_config_digest`。
  - 无需任何 SQL 迁移；`reusableRecap` 自动在模型未变时复用 recap，并在切换模型后自动失效重算。
  - `POST /input`（`FrozenInput`）重新校验当前目录模型摘要与受理时记录的 `model_config_digest` 一致（若受理与拉取之间发生模型切换或开关关闭，则 fail-closed 返回 `409 model_config_unavailable`），并返回 `modelResolution: "catalog"` 与可选的 `modelSelection`。
- **Hosted Harness 目录模型解析**：
  - 当 `FrozenInput.modelResolution === 'catalog'` 时，Hosted Harness 跳过 `POST /model-config`，按与主回合一致的规则（`loadHostedSettings`、`resolveHostedCatalogModelConfiguration`、`loadCliConfig`、`applyHostedModelPin`、`prepareHostedCatalogContextWindow`，含 `qwen-route:m1:` 消歧模型 ID）从宿主配置解析模型。
  - API Key 协议（`USE_OPENAI`、`USE_OPENAI_RESPONSES`、`USE_ANTHROPIC`、`USE_GEMINI`）继续走单次调用的 `generateManagedSideQuery`。
  - 账号态协议（`QWEN_OAUTH`、`QWEN_SUBSCRIPTION`）仅使用已缓存凭据（`requireCachedCredentials: true`，绝不触发交互式登录），通过共享 `collectManagedSideQueryStream` 与 512 KiB 输出上限的单次流式调用执行，并在 `finally` 中释放临时配置。

## 验收要求

- 多租户默认关闭（`side-queries-catalog-models-enabled=false`）：目录/默认模型 Session 继续被拒绝（`409 explicit_model_config_required`、`capabilities.sideQueries=false`）。
- 开启目录模型支持（`side-queries-catalog-models-enabled=true`）：`context()` 返回可用、`admit()` 落库规范 `sha256:` 摘要、`reusableRecap` 在同模型复用且切模型失效、`frozen()` 返回 `modelResolution: "catalog"` 与 `modelSelection` 并在中途切模型时 fail-closed。
- Hosted Harness `hosted-side-query`：`modelResolution === 'catalog'` 时跳过 `/model-config`、拒绝非法 `modelResolution`、支持目录/默认 API Key 与缓存 OAuth 模型，显式 `model-config` 路径保持不变。
- `managed-local` profile 与 `managedLocalJavaEnvironment()` 默认启用两项开关；配置参考文档通过 `--check` 校验。
