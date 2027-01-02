# W7：Personal Worker 隔离委派准入

[English](managed-w7-isolation.md) | [简体中文](managed-w7-isolation.zh-CN.md)

## 决策与证据

**本片只做拒绝回归。** 在 #23639 与 DW5（`9385314a4b3dc`）组合树上，创建并注册 `pw_*` 工作区不代表获准自动写入。经审批的 Agent 编辑或前台 Shell 命令不能证明委派写入者已经隔离。不改生产开关、SQL、Worker、Gateway 或启动器。

- `worker-gateway/src/worker-worktree.ts` 先调用 Worker `create`，再把 `idempotencyKey` 交给 `registerWorkspace`。仅注册去重无法保证只创建一个 checkout。`serve/src/managed-local-worker-worktree.ts` 返回 `workspace`、`branch`、`baseCommit` 和 `sourceWorkspaceId`，不提供全程排他租约、停止确认或最终交付。
- `QwenHostedHarnessConnector.mayDelegateWorktree` 要求匹配本地项目。EXTERNAL_SHELL 还仅允许前台执行。`SessionDelegationStore.Source.mayDelegate` 要求公共 Shell，排除了两种 EXTERNAL 配置。
- `SessionDelegationService.create` 中的 `local` 表示工作区 ID 相同，不代表本地存储。跨工作区创建拒绝 worktree 请求体；同工作区创建依赖 `JdbcSessionDelegationStore.localProject` 联表确认已注册的 LOCAL 存储。两者都无法安全地创建远端 checkout。保留 LOCAL 冻结交付和普通委派路径。

## 接线条件（未实施）

1. 要求经认证的 Worker 提供绑定租户、节点、仓库、物理 checkout、执行域和代次的 W6a/b 证据。跨别名、跨副本排斥竞争写入者，覆盖共享 Git 元数据。仅凭能力声明、路径或工作区 ID 不予放行。证据过期或缺失就拒绝。
2. 复用写者授权、已提交的子任务意图、来源 Turn、所有者与全体作者授权和冻结审批策略。拒绝计划模式、递归委派和权限放宽。创建或写入前须明确审批；派发前对已注册目标复核授权和策略。仅在符合条件的 Hosted 创建和加载路径发布能力。
3. 按租户、父会话和子运行持久预留唯一操作。断线后按同一操作身份核对 DW5 创建和注册结果，不盲目重建。绑定返回的独立 `pw_*` 代次，不用父工作区或调用方指定的路径。仅准入一个子会话和首个 Turn，随后重放既有委派回执。数据库事务不跨 Worker I/O。
4. 启动前停止优先。派发后请求停止，Worker 确认进程终止前保留互斥，结果未知时隔离。堆叠前须有 Worker 确认的交付，绑定操作、仓库、代次、子 Turn、基线和结果提交。绝不用控制面 HEAD 或 LOCAL 回执推断远端。保留脏树与未发布工作。

## 验收与待决问题

`QwenHostedHarnessDelegationTest` 检查两种 Hosted 委派决策。`SessionDelegationDispatchTest` 检查无目标持久拒绝、资格变化后重放，以及本地仓库仍可读时的 EXTERNAL 存储。以已有 LOCAL 成功和停止用例为对照。这些夹具不证明 NAT 执行。

开放前须明确 W6a/b 证据、停止确认与交付回执如何跨重连保留和过期。以独立主机验证并发别名、授权撤销、重复派发、创建中断线、停止竞态和过期交付。成功时只有一个 checkout 和一个子会话，拒绝时无自动写，恢复后不重复执行。
