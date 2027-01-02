# Managed Web Shell 侧边栏状态筛选

[English](managed-sidebar-status-filters.md) | [简体中文](managed-sidebar-status-filters.zh-CN.md)

## 背景与范围

Local Daemon Web Shell 已通过 `SessionActionQueue` 提供 `全部` / `待我处理`（`All` / `Needs me`）快捷筛选按钮与 `筛选会话`（`Filter sessions`）菜单（包含 `处理中`、`等待外部` 与具体待处理原因，参见 [sidebar-action-view.zh-CN.md](sidebar-action-view.zh-CN.md)）。但此前 Managed Web Shell 在两种形态下均缺少该能力：

- **纯 Managed 模式**（`--managed-only`、`--managed-web`、嵌入式 Managed）：`ManagedSessionsPage` 仅提供 `未归档` / `已归档` 切换，待审批项仅在弹窗收件箱中查看。
- **双源模式**（`qwen serve --managed`）：`WebShellSidebar` 在挂载 `managedWorkspaces` 或选择 Managed 工作区筛选时直接禁用了 `useSidebarActionQueue`。

本变更在两种 Managed 界面上补齐侧边栏状态筛选，直接复用 `buildSessionActionQueue`、`SessionActionQueue`、`buildManagedSessionDetailsModel` 以及已有的 6 语言 `sessionActionMessages`。

## 契约与数据一致性规则

- **统一分类规则**：通过 `buildManagedSessionDetailsModel` 将 Managed 会话摘要适配为 `DaemonSessionSummary`（使用 `managed:<workspaceId>` 命名空间键，界面展示人类可读的工作区名称或“无工作区会话”），交由 `buildSessionActionQueue` 与共享行构建器 `buildSessionActionQueueRows` 分类排序。归档会话与归档视图不参与筛选。
- **当前会话实时审批叠加**：`/sessions/get` 不返回 `pendingApproval` / `pendingQuestion`，后台轮询也会跳过当前活跃会话。分类前用实时 `approvals.actions` 叠加当前会话的审批/提问标记（加载成功且无错误时以实时状态为准，新增或已处理的审批立即反映），若当前会话尚未出现在分页列表中也一并纳入，避免活跃会话被误过滤。
- **按需游标分页扫描**：当筛选为 `All` 且菜单关闭时，不发起额外 `listSessions` 请求，`Needs me` 徽标基于已加载会话以 `N+` 提示展示。切换到非 `All` 筛选或打开筛选菜单后，`useManagedActionQueue` 沿 `nextCursor` 完整拉取所有未归档分页（含游标防环与取消中止）。加载中或部分失败时保留已知行，仅在 `complete` 覆盖下显示精确计数与空态。
- **空闲转待处理刷新**：处于非 `All` 筛选状态（`filtered === true`）时，启动低频可见性感知刷新（15 秒间隔，`document.hidden` 时暂停，回到可见时立即刷新），确保全部会话原本空闲时后续新产生的待审批/异常会话能够自动出现。收件箱与 PR 已读确认事件即时触发重算。
- **界面归属**：
  - 纯 Managed（`!home`）：`ManagedSessionsPage` 在未归档导航内挂载 `SessionActionQueue`（归档视图及嵌入式内联搜索时隐藏），筛选状态持久化至 `managed:<provider.storageKey>`。
  - 双源模式（`home` + `WebShellSidebar`）：由 `WebShellSidebar` 持有统一 `SessionActionQueue` 栏，无键冲突合并 Local 与 Managed 行，合并覆盖态（`loading` > `error`/`partial` > `complete`）与 `Retry`，并通过 `ManagedSidebarHostFilters` 向 Managed 侧同步 `actionQueueEnabled` / `actionQueueFiltered`。保留对旧版自定义 `sessionContent` 的排除，并在 `lockedWorkspaceCwd` 锁定时排除 Managed 行。

## 验收要求

- 纯 Managed 独立/嵌入模式：验证 `All`、`Needs me`、`Waiting on others` 与原因筛选切换；当前会话实时审批/提问叠加（出现与消解）；超过 50 条会话的游标分页（`loading`、`partial`/`error` + `Retry`、`complete`）；空闲转待处理定时刷新；`Archived` 视图隐藏筛选栏。
- 双源 `WebShellSidebar`：验证 Local + Managed 行合并与键隔离、选中 Managed 行路由且不调用本地 `onLoadSession`、合并覆盖态与 `Retry`、`managed:<workspaceId>` 筛选兼容、`lockedWorkspaceCwd` 隔离及 `sessionContent` 保持排除。
