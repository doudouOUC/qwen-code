# Web Shell 侧栏子会话多状态聚合展示（S1–S3）

[English](ws-subsession-status-summary.md) | [简体中文](ws-subsession-status-summary.zh-CN.md)

状态：已实现（S1 + S2 + S3）

## 问题背景

当 Web Shell 侧栏中的一个父会话管理几十个子会话（例如 62 个派生会话）时，父行在展开后仅展示一个裸总数（折叠时仅展示单一最高优先级状态的 `count/total`）。在桌面紧凑树行（`.compactTreeRow`）中，左侧槽位被折叠箭头占用，父会话自身的状态图标（`.sessionStatusSlot`）被排到标题右侧、紧邻子会话计数按钮，由此带来三个可用性问题：

1. **状态归属混淆**：运行中的父会话与展开后的裸总数相邻，呈现为 `◌ 62`，容易误读为“62 个子会话都在运行”，而 `◌` 实际属于父会话本身。
2. **展开后丢失聚合信息**：父会话展开后仅渲染限量预览（桌面 5 个、触屏 3 个），其余子会话仍折叠在 `再显示 N 个` 下，但 `SessionTreeToggleButton` 在 `tree.expanded` 为 `true` 时直接清除了全部聚合状态。
3. **单状态盲区**：`summarizeSessionTreeChildStatus` 仅保留最高优先级的单一状态，丢失了同时存在的运行中、待人工处理（批准 / 输入）、出错、需继续执行、刚完成未读与空闲数量，行内控件与悬停详情卡片均无法一次看全。

## 目标

- **S1 — 展开/折叠一致保留聚合，并区分父会话自身状态**：单次遍历计算完整互斥的子会话状态分布（`SessionTreeChildStatusCounts`），父行在展开与折叠状态下均保留子会话聚合，并在视觉上清晰分隔父会话自身的 `.sessionStatusSlot` 与子会话汇总胶囊。
- **S2 — 多状态紧凑展示与窄屏自适应**：在 `SessionTreeToggleButton` 内紧凑展示非零状态段（`running`、`attention = approval + input`、`error`、`continuation`，无更高优先级活动状态时回退展示 `unread`），后接细分隔线与子会话总数（`◌ 5  ◉ 2  ⚠ 1 │ 62`）；零值隐藏、不增加行高，并在窄容器下按紧急度渐进收敛。
- **S3 — 悬停/操作表/详情弹窗完整分布与无障碍补齐**：增强 `SessionDetailsContent`（同时服务于桌面悬停 `SessionDetailsTooltip`、触屏 `SessionActionSheet` 与桌面详情弹窗），展示子会话完整状态分布（包含 `空闲`，不将空闲等同于任务成功完成），并在 toggle 按钮的 `aria-label` 与 `title` 中补齐完整无障碍描述。

## 非目标（后续切片）

- **S4（延后）**：点击聚合状态段直接快捷筛选对应子会话。
- **S5（延后）**：可选的微型分段状态条。
- 不新增后端接口或额外轮询，所有统计严格基于已加载的 `DaemonSessionSummary` 子会话列表与现有未读 / continuation 信号派生。

## 方案设计

### 1. 数据模型（`sessionTree.ts`、`useSessionTree.ts`、`scheduled-task-session-groups.ts`）

在 `sessionTree.ts` 中新增纯数据结构：

```ts
export interface SessionTreeChildStatusCounts {
  total: number;
  running: number;
  approval: number;
  input: number;
  continuation: number;
  error: number;
  unread: number;
  idle: number;
  /** 仅当子会话上报 `activeWorkState` 为 unknown/unsupported 时存在 */
  unknown?: number;
}
```

- `summarizeSessionTreeChildStatus(children, isSessionUnread, continuationSessionIds)`
  单次遍历 `children` 返回 `{ status, count, counts }`，保持原有优先级（`approval > input > continuation > error > running > unread`），并维持不变量 `running + approval + input + continuation + error + unread + idle + (unknown ?? 0) === total`。显式定时任务 `continuationSessionIds` 与通用 `needsContinuation` 子会话（仅在非运行且非 `backgroundTurn` 时）均优先于 `error`。`activeWorkState` 为 `unknown`/`unsupported` 的子会话计入 `unknown` 而非 `idle`，详情分布复用既有 `sidebar.activityUnknown` 文案。
- 会话树统计、行图标和详情共用待处理状态。仅当两个等待标记均缺失时，才根据待处理请求推断状态。显式为假的标记会排除过期请求。
- `SessionTreeRow` 与 `SessionTreeRenderOptions` 新增 `childStatusCounts?: SessionTreeChildStatusCounts`。
- `useSessionTree` 通过 `renderOptions` 透传 `row.childStatusCounts`，并在 `buildRows` 支持透传 `continuationSessionIds`。
- `groupedScheduledTaskWaiting` 按 run 返回需继续执行的子会话 ID 集合，由 `withScheduledTaskRoots` 直接传给 `buildRows`，在单次遍历内精确归桶，避免跨桶双计。
- `completedChildGoals` 保持仅在折叠且全空闲目标子会话（且无 unknown 活动状态子会话）场景下展示，与既有目标进度行为一致。

### 2. 多状态紧凑切换控件（`SessionTreeControls.tsx`、`WebShellSidebar.module.css`）

更新 `SessionTreeToggleButton`，使其无论 `tree.expanded` 是展开还是折叠均反映 `tree.childStatus` 与 `tree.childStatusCounts`：

- **向后兼容**：当调用方仅传入 `childStatus` 而未传 `childStatusCounts` 时，按最小信息合成展示状态，不伪造误导性计数。
- **单子会话（`childCount === 1`）**：展示 `[图标] 1`（continuation 展示 `继续 1`），不重复显示 `│ 1`。
- **全部空闲**：仅显示 `{childCount}` 且不设 `data-child-status`。当紧凑父行自身 `.sessionStatusSlot` 非空时，为该中性计数补上柔和胶囊边框与额外前导间距，使 `◌  [ 62 ]` 不会被误读为“62 个运行中”。
- **多子会话且存在非空闲状态（`childCount > 1`）**：
  - 主状态段按固定扫描顺序从左到右仅渲染非零项：
    1. `running`：`<RunningRingIcon />` + 数量（`--session-running-color`）
    2. `attention`（`approval + input`）：有 `approval` 时用 `<ShieldAlertIcon />`，否则用 `<CircleHelpIcon />` + 数量（有 `approval` 用 `--session-approval-color`，否则用 `--session-question-color`）
    3. `error`：`<TriangleAlertIcon />` + 数量（`--session-error-color`）
    4. `continuation`：`t('sidebar.continuationNeededShort')` + 数量（`--session-continuation-color`）
  - 回退段：当上述四类均为 0 且 `unread > 0` 时，渲染 `unread` 圆点 + 数量（`--session-running-color`）。
  - 分隔线与总数：`<span className={styles.sessionTreeStatusDivider} />` 后接弱化色调的 `{childCount}`。
  - 每个状态段带 `data-child-status-segment` 承载独立语义色，并带 `data-child-status-rank`（按 `attention > continuation > error > running > unread` 紧急度编号，`1` 为最紧急）。
  - 状态胶囊（`data-child-status`，含多状态段 `data-child-status-multi` 与计数单状态段 `data-child-status-counted`）统一采用主题卡片/浮层底面（`var(--card)` / `var(--popover)`）并保留状态色边框与图标，总数使用 `var(--muted-foreground)`，确保蓝、橙/黄、红状态与弱化总数在深浅色主题的常规、选中与悬停态下均满足 WCAG 2.1 AA（≥ 4.5:1）对比度。
- **窄屏自适应**：
  - 主侧栏、二级工作区、多选行与多主机行中带有树切换按钮的父行（`[data-has-tree-toggle='true']`）统一声明 `container-type: inline-size; container-name: session-row;`（同时包含 `.compactPrMarkers` 时合并为 `compact-pr-row session-row`）。
  - 行宽不超过 28em 时，用播放图标表示待继续状态，桌面和触屏行收起重复文字，保留父会话状态图标和无障碍标签。不超过 22em 时，隐藏第 4 个状态段。
  - 在 `@container session-row (max-width: max(255px, 17em))` 或 `.sidebar.mobileOpen[data-narrow]` 下，隐藏 `data-child-status-rank` >= `3` 的状态段（保留前 2 个最紧急状态段和总数）。
  - 在 `@container session-row (max-width: max(215px, 11em))` 或 `.sidebar[data-ultra-narrow]` 下，隐藏 `data-child-status-rank` >= `2` 的状态段（保留最紧急状态段和总数）。不超过 7em 时，仅保留最紧急状态图标和总数，分项数量仍可从无障碍说明和详情中获取。
- **无障碍描述**：
  - `aria-label` 与 `title` 列出总数及全部非零非空闲状态（`running`、`approval`、`input`、`continuation`、`error`、`unread`），`childCount === 1` 时保持原有简洁格式。

### 3. 悬停 / 操作表 / 详情弹窗状态分布（`SessionDetailsChildStatusBreakdown.tsx`、`SessionDetailsTooltip.tsx`、`SessionActionSheet.tsx`、`WebShellSidebar.tsx`）

- 新增独立兄弟组件 `SessionDetailsChildStatusBreakdown.tsx`，保证 `SessionDetailsTooltip.tsx` 维持在 2,000 行软阈值内、`WebShellSidebar.tsx` 净增远低于 +30 行硬门禁。
- 在 `[data-web-shell-session-details-children]` 内保留原有的 `ListTreeIcon` + `sidebar.subSessions` 标题行；传入 `childStatusCounts` 且 `total > 0` 时，紧随其后渲染语义化列表 `<ul>`（`[data-web-shell-session-details-child-statuses]`），按运维扫描顺序列出所有非零项：
  1. `running`（`sidebar.running`）— `<RunningRingIcon />`
  2. `approval`（`sidebar.waitingForApproval`）— `<ShieldAlertIcon />`
  3. `input`（`sidebar.userInputNeeded`）— `<CircleHelpIcon />`
  4. `continuation`（`sidebar.continuationNeeded`）— 状态圆点
  5. `error`（`sidebar.subSessionStatusError`）— `<TriangleAlertIcon />`
  6. `unknown`（`sidebar.activityUnknown`）— `<AlertCircleIcon />`（仅 `activeWorkState` 为 `unknown`/`unsupported` 时出现，不并入空闲）
  7. `unread`（`sidebar.completedUnread`）— 状态圆点
  8. `idle`（`sessionsOverview.status.idle`）— 空心弱化圆环
- 全部文案复用 6 种语言（`en`、`zh-CN`、`zh-TW`、`ja`、`ru`、`ar`）中已有的 i18n 键，并补齐俄语缺失的 `sidebar.continuationNeeded*` 两项，避免继续执行行回退英文。
- 在 `WebShellSidebar.tsx` 中将 `childStatusCounts` 透传给 `SessionDetailsTooltip`、`SessionActionSheet` 与 `detailsDialogModel`。弹窗或操作表打开期间，子会话汇总与驱动行内胶囊、悬停卡片的同一棵已渲染行树保持实时同步，固定/筛选/分组/定时任务作用域不会出现口径漂移。

## 设计决策与权衡

- **复用 `SessionDetailsTooltip` 而非在 toggle 按钮上嵌套第二个悬浮层**：父行本身已由 `SessionDetailsTooltip` 包裹，悬停聚合胶囊会自然打开该详情卡片，且同一套 `SessionDetailsContent` 自动复用到触屏 `SessionActionSheet` 和桌面详情弹窗，避免双悬浮层冲突与闪烁。
- **行内合并 `approval + input` 为人工关注段，S3 详情拆开展示**：窄行内两者同属“需人工介入”，合并展示可显著降低宽度占用；悬停详情与 `aria-label` 则完整区分“等待批准”与“需要用户输入”。
- **保持 `.compactTreeRow .sessionStatusSlot` 为 `position: static`**：保留既有 30px 标题对齐轴和 CSS 契约测试，通过胶囊边框与间距区分父状态和子聚合，从根本上消除 `◌ 62` 歧义。

## 约束与风险

- **大文件门禁**：`WebShellSidebar.tsx`（>5,000 行，硬上限 +30 净增）与 `SessionDetailsTooltip.tsx`（约 2,140 行，>2,000 软棘轮）。通过拆出 `SessionDetailsChildStatusBreakdown.tsx` 并将 `WebShellSidebar.tsx` 改动控制在最小 props 透传与行树实时同步内规避。
- **既有样式与单测契约**：`WebShellSidebar.css.test.ts` 与 `WebShellSidebar.mobile-tree.css.test.ts` 锁定了 `.sessionTreeToggle` 尺寸、减弱动效停转及状态填充色。保留既有选择器，并将新增断言拆分到独立主题测试文件。
- **RTL 与减弱动效**：所有间距采用 CSS 逻辑属性；运行转圈动画在 `[data-child-status='running']`、`[data-child-status-segment='running']` 以及 `SessionDetailsChildStatusBreakdown` 中均遵守 `prefers-reduced-motion: reduce`。

## 验证计划与验收标准

1. 单元测试验证：
   - `summarizeSessionTreeChildStatus` 与 `buildSessionTree` 产出精确互斥的 `childStatusCounts` 且求和等于 `total`，覆盖定时任务 `continuation` 合并。
   - `SessionTreeToggleButton` 在展开与折叠态均保留多状态聚合，零值隐藏，running/attention/error/unread/continuation 具备不同 DOM 形态，输出 `data-child-status-rank`，单子会话与全空闲格式简洁，且无障碍描述完整。
   - `SessionDetailsTooltip`、`SessionActionSheet` 与 `SessionDetailsContent` 在传入 `childStatusCounts` 时展示完整非零状态分布（含 `空闲`），仅传 `childSessionCount` 时保持兼容。
   - CSS 契约测试锁定父子视觉分隔、多状态分段色、窄屏/超窄屏容器规则及 `prefers-reduced-motion`。
2. 真实 Chromium 浏览器验证（浅色与深色主题、桌面常规宽度、窄宽度、悬停详情卡片），确认无截断、无行高增加、父子状态清晰分离、对比度清晰。在 276px 到 480px 的宽度范围内，分别使用英文和俄文、标准和放大字号，确认定时任务标题可见且菜单可操作。使用移动版 Chromium 和 WebKit，在放大字号和本地化长标签下打开操作表。
3. 构建、类型检查、lint、格式化及 `ts-file-size-ratchet.mjs` / `check-test-file-size.mjs` 全部通过。
