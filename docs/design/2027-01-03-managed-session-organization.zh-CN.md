# Managed Agent 会话置顶与自定义分组（`session_organization`）

[English](2027-01-03-managed-session-organization.md) | [简体中文](2027-01-03-managed-session-organization.zh-CN.md)

状态：已实现（#23043）。日期：2027-01-03。

## 问题与现状

Managed Agent 会话目前已支持重命名、归档、取消归档和删除，但尚不支持置顶（Pin）、快速颜色标签（Color）或放入自定义工作区分组（Groups）。本地 legacy daemon 已通过 `session_organization` 提供该能力（见 [qwen-serve-protocol.md](../developers/qwen-serve-protocol.md) 与 `SessionOrganizationService`），而 [capability-parity.ts](../../packages/serve/src/capability-parity.ts) 当前将 `session_organization` 记录为 `NO_MANAGED_EQUIVALENT`。

客户端替代方案无法满足验收需求：

- 浏览器本地存储无法跨浏览器或跨设备同步。
- 工作区内文件依赖运行中的 Runtime，会为侧栏元信息引入文件与 Shell 流量，且缺乏事务并发控制。
- 会话列表按 `gmt_create DESC, session_id DESC` 分页，客户端无法在不拉取全部历史页的情况下构建完整的置顶区或分组视图。

## 目标与范围

### 范围内

- 控制面持久化每条会话的组织状态（`isPinned`、`pinnedAt`、`groupId`、`color`、`updatedAt`）以及每个工作区的自定义分组（`id`、`name`、`color`、`order`、`createdAt`、`updatedAt`）。
- 提供 WebShell RPC 路由（`/api/agent/web-shell/v1/...`）与 Public REST 对应路由（`/v1/agents/...`），用于更新会话组织状态及管理工作区分组。
- 扩展服务端会话列表能力，支持 `view=organized`、`group=all|pinned|ungrouped|<groupId>` 与可选 `workspaceId` 过滤，保证稳定 keyset 分页且在默认未置顶路径无 filesort。
- 在工作区发现接口（`capabilities.sessionOrganization`）与会话投影（`capabilities.sessionOrganization`）上声明能力，并更新能力对照矩阵（`packages/serve/src/capability-parity.ts`）。
- WebShell 客户端、Provider、侧栏桥接层及 UI 接入 Managed 会话置顶、颜色标签与自定义分组能力。

### 范围外

- 整工作区置顶（#12444）。
- 组织状态修改的跨标签页实时推送（通过页面刷新或显式刷新同步）。
- 跨工作区迁移会话。
- ACP JSON-RPC 扩展（daemon 协议中 `session_organization` 仅为 REST 能力）。

## 设计方案

### 1. 归属作用域与访问控制

- **作用域**：自定义分组归属 `(tenant_id, workspace_id)`，会话组织状态归属 `(tenant_id, session_id)`，与 daemon 的工作区级组织契约及 Managed Agent 的重命名归属模型保持一致。
- **会话组织状态修改**：要求已认证 actor（`401 actor_required`）以及可见的非 `DELETED`、非 `IMPORTING` 会话：
  - 跨租户、会话不存在、`DELETED`/`IMPORTING`、`owner_only = 1` 且非 owner、或绑定工作区无读权限（含已 `REMOVED` 工作区）均返回 `404 session_not_found`。
  - 绑定工作区的会话，仅持 `READER` 角色返回 `403 session_operation_forbidden`；`OPERATOR` 与 `OWNER` 允许修改。
  - 在 `ACTIVE`、`CLOSED`、`ARCHIVED` 状态下均可读写，Runtime 停止或 Turn 运行中均可用，且绝不启动 Runtime 或调用 Harness。
  - 设置非空 `groupId` 时要求目标会话已绑定工作区，且分组属于同一个 `(tenant_id, workspace_id)`，否则返回 `404 group_not_found`。未绑定工作区的会话可设置 `isPinned`、`color` 与 `groupId: null`。
- **工作区分组读取**：要求已认证 actor（`401 actor_required`）并对非 `REMOVED` 工作区具有读权限（`READER`、`OPERATOR` 或 `OWNER`），否则返回 `404 workspace_not_found`。
- **工作区分组写入（创建/更新/删除）**：要求已认证 actor（`401 actor_required`）、可读的非 `REMOVED` 工作区（`404 workspace_not_found`），以及 `OPERATOR` 或 `OWNER` 角色（`READER` 返回 `403 workspace_forbidden`）。

### 2. 兼容式 Schema 迁移（`V34__compat_session_organization.sql`）

通过标记 `compat_` 的 Flyway 迁移新增两张纯增量表，确保旧版本服务端无需迁移即可继续在新库上启动（遵循 [2026-12-21-managed-schema-compatible-migrations.zh-CN.md](2026-12-21-managed-schema-compatible-migrations.zh-CN.md)）。不改动现有 `ma_session` 的列、行锁及 `gmt_modified`。

- **`ma_session_group`**：
  - 列：`tenant_id`、`workspace_id`、`group_id`、`name`、`name_normalized`（trimmed 小写，用于在 `utf8mb4_bin` 下实现忽略大小写唯一约束）、`color`、`sort_order`（`BIGINT`）、`gmt_create`、`gmt_modified`、`id`（`AUTO_INCREMENT` 主键）。
  - 键与索引：`uk_ma_session_group_business_key (tenant_id, group_id)`、`uk_ma_session_group_name (tenant_id, workspace_id, name_normalized)`、`idx_ma_session_group_workspace (tenant_id, workspace_id, sort_order, name, group_id)`。
- **`ma_session_organization`**：
  - 列：`tenant_id`、`session_id`、`workspace_id`（自 `ma_session` 复制的可空字段）、`is_pinned`（`TINYINT UNSIGNED DEFAULT 0`）、`pinned_at`（`BIGINT UNSIGNED NULL`）、`group_id`（`VARCHAR(64) NULL`）、`color`（`VARCHAR(16) NULL`）、`gmt_create`、`gmt_modified`、`id`（`AUTO_INCREMENT` 主键）。
  - 键、约束与索引：`uk_ma_session_organization_business_key (tenant_id, session_id)`、`ck_ma_session_organization_boolean_values`、`ck_ma_session_organization_pinned`、`idx_ma_session_organization_pinned (tenant_id, is_pinned, pinned_at, session_id)`、`idx_ma_session_organization_group (tenant_id, group_id, session_id)`。

### 3. 校验与生命周期语义

- **颜色选项**：预设 token 为 `["red", "orange", "yellow", "green", "blue", "purple"]`。分组 `color` 支持预设 token 或 `#RRGGBB` 十六进制色值（规范化为小写）；会话 `color` 仅支持预设 token 或 `null`（`400 invalid_group_color`）。
- **分组 `name`**：trim 后长度 1–64 字符，禁止控制字符、零宽字符与双向控制字符（`400 invalid_group_name`）。同工作区内按 trim 后忽略大小写唯一（`409 group_name_conflict`）。单工作区最多 200 个分组（`400 group_limit_reached`）。
- **分组 `order` 与更新**：安全整数（`-9007199254740991` 至 `9007199254740991`，`400 invalid_group_order`）。新建时默认为 `MAX(sort_order) + 1`（空时为 `0`）。分组按 `(sort_order ASC, name ASC, group_id ASC)` 排序。空的分组更新 patch 返回 `400 invalid_request`。
- **删除分组**：单事务内删除分组记录，并将引用该分组的 `ma_session_organization` 行更新为 `group_id = NULL, gmt_modified = now`，同时保留 `is_pinned`、`pinned_at` 和 `color`。删除存在分组返回 `{ "deleted": true }`，不存在返回 `{ "deleted": false }`。
- **会话组织状态更新（三态 PATCH）**：通过 JSON 字段存在性区分「未传（保持不变）」与「显式 `null`（清空 `groupId` 或 `color`）」。重复设置 `isPinned: true` 保留原有 `pinnedAt`；`isPinned: false` 清空 `pinnedAt`。全部字段清空后保留记录并更新 `gmt_modified`，确保客户端能够压过延迟到达的后台轮询快照。空 patch 返回 `400 invalid_request`。
- **活动时间不变性**：修改组织状态绝不写入 `ma_session.gmt_modified` 或 `ma_session.version`，保证会话活动时间与默认按时间排序的列表顺序不受影响。
- **归档与删除**：归档/取消归档不修改 `ma_session_organization`。删除会话在 `AgentLifecycleOperations.completeOperation` 完成 `DELETE` 的同一事务内同步删除对应 `ma_session_organization` 行，并在 `ManagedSessionRetirementStore.deleteOwnerBatch` 中保留兜底清理。
- **线缆时间戳格式**：组织时间戳（`pinnedAt`、`updatedAt`、`organizationUpdatedAt` 及分组 `createdAt`/`updatedAt`）序列化为 UTC ISO-8601 字符串，与 daemon 协议保持一致。

### 4. 服务端列表视图、过滤与分页

- `POST /api/agent/web-shell/v1/sessions/query`（`WebShellListRequest`）与 `GET /v1/agents/sessions` 支持可选参数 `view`（`"organized"`）、`group`（`"all" | "pinned" | "ungrouped" | "<groupId>"`）以及 `workspaceId`（Public 路由为 `workspace_id`）。
- 未传 `view=organized` 时传入 `group` 返回 `400 invalid_session_group_filter`；非法 `view` 返回 `400 invalid_session_view`；不存在或无权访问的 `<groupId>` 返回 `404 group_not_found`。
- 过滤语义对齐 daemon：
  - `pinned`：`is_pinned = 1`。
  - `ungrouped`：`group_id IS NULL AND color IS NULL`。
  - `<groupId>`：`group_id = ? AND color IS NULL`。
  - `all`：全部已授权会话，置顶在前、未置顶在后。
- **两段式 Keyset 分页**避免跨表 MySQL filesort：
  - 当 `view=organized` 且 `group=all` 时，阶段 `P` 以 `ma_session_organization` 为驱动表关联 `ma_session` 按 `(ma_session.gmt_create DESC, ma_session.session_id DESC)` 查询置顶行；若阶段 `P` 不足 `limit` 条，阶段 `U` 沿 `ma_session` 的 `idx_ma_session_list` 索引补足未置顶行。
  - 未传 `view`/`group`/`workspaceId` 的默认请求沿用 `v3:` 游标格式；使用组织视图或工作区过滤时输出 `v4:` 游标，绑定规范化过滤条件、阶段标记（`P` 或 `U`）及 `(createdAt, sessionId)`（当阶段 `P` 恰好填满一页且阶段 `U` 仍有数据时使用 `U:START`）。
- 会话投影（`sessions/query`、`sessions/get`、`sessions/search` 以及 Public `GET /v1/agents/sessions`、`GET /v1/agents/sessions/{sessionId}`）通过单次批量查询填充 `isPinned`、`pinnedAt`、`groupId`、`color`、`organizationUpdatedAt` 及 `capabilities.sessionOrganization`。

### 5. HTTP 路由面与能力声明

| 能力标识                         | WebShell 路由（`POST /api/agent/web-shell/v1/...`） | Public 路由（`/v1/agents/...`）                             | RuleClass                         |
| -------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| `SESSION_ORGANIZATION_UPDATE`    | `/sessions/organization/update`                     | `PATCH /sessions/{sessionId}/organization`                  | `SESSION_PR_OPERATOR`             |
| `WORKSPACE_SESSION_GROUP_LIST`   | `/workspaces/session-groups/query`                  | `GET /workspaces/{workspaceId}/session-groups`              | `WORKSPACE_INSTRUCTIONS_READER`   |
| `WORKSPACE_SESSION_GROUP_CREATE` | `/workspaces/session-groups/create`                 | `POST /workspaces/{workspaceId}/session-groups`             | `WORKSPACE_INSTRUCTIONS_OPERATOR` |
| `WORKSPACE_SESSION_GROUP_UPDATE` | `/workspaces/session-groups/update`                 | `PATCH /workspaces/{workspaceId}/session-groups/{groupId}`  | `WORKSPACE_INSTRUCTIONS_OPERATOR` |
| `WORKSPACE_SESSION_GROUP_DELETE` | `/workspaces/session-groups/delete`                 | `DELETE /workspaces/{workspaceId}/session-groups/{groupId}` | `WORKSPACE_INSTRUCTIONS_OPERATOR` |

- 工作区发现接口（`POST /api/agent/web-shell/v1/workspaces/query` 与 `GET /v1/agents/workspaces`）声明 `capabilities.sessionOrganization`（Public 为 `session_organization`）。
- 会话能力（`WebShellSessionCapabilities` 与 `SessionCapabilities`）按调用方写权限下发单会话 `sessionOrganization`（Public 为 `session_organization`）。
- `packages/serve/src/capability-parity.ts` 将 `session_organization` 更新为 `managed` 并挂载上述五项 surface 证据。

### 6. WebShell 客户端接入

- 通过更新后的 OpenAPI 契约重新生成 `packages/web-shell/client/components/managed/generated/managed-agent-api.ts`。
- 扩展 `JavaManagedAgentClient`、`ManagedAgentProvider` 和 `createJavaManagedAgentProvider`，补充 `organization` 操作及列表过滤参数透传。
- 更新 `managed-sidebar-bridge.ts` 的合并逻辑，使后台轮询和详情读取在 `session.updatedAt` 不变时仍能保留较新的组织状态字段。
- 在 `ManagedSessionsPage` 中，当服务端支持 `sessionOrganization` 时独立查询 `view: 'organized', group: 'pinned'`（自动沿游标续页，最多 10 页 / 500 条置顶会话），确保早于第一页的老置顶会话始终显示在置顶区，同时不破坏主列表上 `startManagedBackgroundPoll` 依赖的创建时间游标探测逻辑。
- 在 `ManagedWorkspaceNavigation` 与 `ManagedSessionActions` 中依据能力声明展示置顶、颜色标签和分组操作，在置顶区启用时确保已置顶会话仅归属顶部置顶区（从工作区颜色/自定义分组/未分组分区中排除，对齐本地 daemon 语义），复用 `SessionGroupSection` 并保持按置顶时间排序（`pinnedAt ASC, sessionId ASC`），支持桌面端和移动端触屏交互。

## 约束与风险

- `ClassSizeRatchetTest` 将 `persistence` 模块类行数限制在 800 行以内；组织状态存储和组织视图查询拆入独立新类（`JdbcManagedSessionOrganizationStore`、`AgentSessionOrganizationQueries`），避免膨胀 `AgentSessionQueries` 或 `ManagedAgentStore`。
- `ModuleArchitectureTest` 严格限制包归属与模块依赖方向：接口与模型放入 `contracts`，JDBC 实现放入 `persistence`，鉴权与业务编排放入 `control-plane`，HTTP 控制器放入 `server`。
- 若本地缺少可执行的 MySQL 8.4 实例，真实 MySQL 集成测试需标记为待 CI 验证，不得以 H2 替代宣称 MySQL 验收通过。

## 验证计划

- **Java 单元与契约测试（H2）**：
  - Store 测试覆盖分组 CRUD、忽略大小写防重、200 分组上限、删组清 `groupId` 保留 `isPinned`、三态 PATCH 更新、`pinnedAt` 保持、归档保留、删除清理及 `gmt_modified` 不变性。
  - Controller/Service 测试覆盖租户/actor 隔离（跨租户 404、无权工作区 404、`READER` 写 403、`owner_only` 404、`REMOVED` 工作区 404、跨工作区分组 404）、停止 Runtime / 运行中 Turn / 已归档会话可读写，以及 organized/pinned/ungrouped/group 跨页稳定分页。
  - 架构与契约门禁：`ModuleArchitectureTest`、`ClassSizeRatchetTest`、`SurfaceRegistryGateTest`、`SurfaceAdmissionAcceptanceTest`、`ManagedAgentApiContractTest`、`ManagedSchemaTest`、`ManagedSchemaCompatibleMigrationTest`、`ManagedSchemaConfigurationTest`、`ManagedLocalH2MigrationTest`、双 Checkstyle 及 SpotBugs。
- **MySQL 8.4 集成测试**：`ManagedSessionOrganizationMySqlIT`、`ManagedSchemaMySqlIT`、`ManagedSchemaCompatibleMigrationMySqlIT`（本地不可用时记录为待 CI）。
- **TypeScript 与 WebShell 测试**：`npm run build && npm run typecheck`、`packages/serve` 的 `capability-parity.test.ts`，以及 WebShell 客户端、Provider、侧栏桥接、置顶与分组 UI 单元测试。

## 验收标准

- 置顶、颜色与分组状态持久化在控制面 SQL 中，刷新页面、重启服务或切换浏览器后保持不丢失。
- Runtime 停止或 Turn 运行中均可读写组织状态，且不触发 Runtime 启动。
- 早于第一页的老置顶会话可通过服务端 `view=organized` / `group=pinned` 出现在置顶区。
- 租户与 actor 隔离规则与 rename 的读写权限边界一致，不泄露未授权会话或分组存在性。
- 归档保留组织状态；删除会话同步清除其组织状态。
- 修改组织状态不改变会话活动时间（`updatedAt`）或默认按时间排序列表中的顺序。
- 客户端仅在服务端声明 `sessionOrganization` 能力时展示对应控件。
