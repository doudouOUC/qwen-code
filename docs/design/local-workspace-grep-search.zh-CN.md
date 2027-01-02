# 本地托管工作区原生 `grep_search` 对齐设计

[English](local-workspace-grep-search.md) | [简体中文](local-workspace-grep-search.zh-CN.md)

- **状态**：Implemented（[DW2](external-workspace-grep-search.zh-CN.md) 后续跟进 PR 1b，#23867）
- **日期**：2027-01-03

## 1. 问题背景

[DW2（`external-workspace-grep-search.zh-CN.md`）](external-workspace-grep-search.zh-CN.md) 已分切片落地 Core `RipGrepTool` 目录围栏与 Runtime Worker 执行器（切片 1，#23657）、Java Runtime Broker 只读准入与生命周期校验（切片 2，#23656）以及 External Workspace 能力协商与公共 Hosted Harness 通道（切片 3）。

但本地托管工作区——包括 `qwen serve --managed` 默认使用的 `hosted-workspace-shell/1`、普通文件会话 `hosted-workspace-files/1..4` 以及只读快照子代理 `hosted-workspace-read/1`——仍未开放 `grep_search`，导致模型不得不退回 `run_shell_command` 调用 `rg`/`grep`（丧失只读并发批处理、免审批放行与结构化目录围栏），或退回 `glob` + `read_file` 逐文件读取。

## 2. 目标与非目标

### 目标

1. 在本地托管工作区搜索 profile（`hosted-workspace-files/1..4`、`hosted-workspace-shell/1,3,4`）与只读快照子代理 profile（`hosted-workspace-read/1`）上暴露 `HOSTED_GREP_TOOL`（`grep_search`）。
2. 在公共 Plan Mode（`HOSTED_PUBLIC_PLAN_READS`）与团队成员 Plan Mode（`HOSTED_PLAN_MODE_READS`）中将 `grep_search` 作为只读工具放行。
3. 支持通过 `extension_source` 对扩展包只读资产执行 `grep_search`（覆盖 `extensionToolDeclaration`、`extensionToolInput`、`managed-extension-context-setup` 与 `ManagedToolExecutor`），保持 `selected.assetRoot` 严格围栏且不篡改包含 `extension://` 的正则 `pattern`。
4. 在 Hosted Harness（`hosted-workspace-tool-turn.ts`）与 Java（`ManagedExtensionAgentLaunch.java`）的公共/扩展包子代理启动白名单中准入 `grep_search`。

### 非目标

- **保持 Resident / CSI 工作区排除**：`this.residentWorkspace` 继续仅声明 `HOSTED_WORKSPACE_FILE_TOOLS`（`read_file`、`write_file`、`edit`），并在 Broker 获取前拒绝 `grep_search`。
- **保持 Confined Shell、Memory-only 与 Team-Lead profile 不变**（这些 profile 原本也未声明 `glob`）。
- **保持 External Workspace 能力协商 fail-closed**：`hosted-workspace-external-files/1` 与 `hosted-workspace-external-shell/1` 继续依赖 `/runtimes:capabilities` 返回 `grepSupported === true`。
- **不新增 `WorkspaceToolProfiles` 版本、`capabilityDigest` 或 SQL Flyway 迁移**：沿用 [Managed Workspace basic tool alignment](2026-11-06-managed-basic-tools.zh-CN.md) 的演进模式。

## 3. 设计决策与依据

| 涉及层面                    | 设计决策                                                                                                                                                                                                                                                                                                                     | 理由                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本地搜索与只读 profile      | 在 `isHostedWorkspaceSearchProfile(this.profile)` 分支及 `HOSTED_WORKSPACE_READ_TOOLS` 中与 `HOSTED_GLOB_TOOL` 并列声明 `HOSTED_GREP_TOOL`。                                                                                                                                                                                 | 与 [2026-11-06-managed-basic-tools.zh-CN.md](2026-11-06-managed-basic-tools.zh-CN.md) 声明 `glob` 的方式保持一致。`managed-local` 与配套的 Local/SSH worker 已包含切片 1 的围栏 `RipGrepTool` + `prepareManagedGrep`，切片 2 也已在 Java Runtime Broker 与 `WorkspaceProfileLifecycleVerifier` 准入 `grep_search`。 |
| 审批与并发                  | 复用 `SEARCH_PREAPPROVED_TOOLS`（`['glob', 'grep_search']`）、`isHostedWorkspaceGlobProfile` 与 `HOSTED_READONLY_BROKER_TOOL_NAMES`。                                                                                                                                                                                        | 本地搜索与只读 profile 均已属于 `isHostedWorkspaceGlobProfile`，因此 `grep_search` 自动在 `default`/`auto`/`auto-edit` 模式下免审批并支持 6 路并发只读执行，无需新增审批分支。                                                                                                                                      |
| Plan Mode                   | 将 `'grep_search'` 加入 `HOSTED_PUBLIC_PLAN_READS` 与 `HOSTED_PLAN_MODE_READS`，同步更新拒绝提示文案。                                                                                                                                                                                                                       | `grep_search` 严格只读且零副作用，规划阶段开放可避免退化为 Shell 命令。                                                                                                                                                                                                                                             |
| 扩展资产 `extension_source` | 在 `extensionToolDeclaration`、`extensionToolInput`、`checkHostedGrepInput(..., allowExtensionSource)` 与 `managed-extension-context-setup` 中放行 `'grep_search'`；仅对 `path` 重写 `extension://`（绝不重写正则 `pattern`）；当 `tools.extensionAssets === true` 时在 `ManagedToolExecutor` 中跳过工作区兄弟会话目录回调。 | 保护搜索字面量 `extension://...` 的正则表达式不被误改，同时通过 `containmentRoot = selected.assetRoot`、`realpath` 校验与 `revalidate()` 维持严格只读隔离。                                                                                                                                                         |
| 公共/扩展包子代理启动       | 在 `hosted-workspace-tool-turn.ts` 子代理 `allowed` 过滤及 Java `ManagedExtensionAgentLaunch.profileTool()` 中加入 `'grep_search'`。                                                                                                                                                                                         | 保持 Hosted Harness 启动快照固定与 Java `ManagedExtensionAgentLaunch.require()` 校验在普通与只读 profile 上一致。                                                                                                                                                                                                   |

## 4. 约束与风险

- **Local/SSH worker 配套部署前提**：本地托管工作区与 `glob` 一致直接声明 `grep_search`（不经每回合 `/runtimes:capabilities` 探测），因此配套 Local/SSH worker 需包含切片 1（#23657）；`qwen serve --managed` 的 Harness 与 Local Runtime Worker 共用同一 `runtime.cliEntry` 产物。
- **恢复路径的精确声明匹配**：升级前挂起的审批若携带旧声明快照，恢复时按 [2026-11-06-managed-basic-tools.zh-CN.md](2026-11-06-managed-basic-tools.zh-CN.md) 约定严格拒绝而不放宽校验。
- **Token 开销**：新增 `HOSTED_GREP_TOOL` 仅增加 992 字节线缆 JSON（约 ~248 tokens），使 `hosted-workspace-shell/1` 基线从约 1,930 tokens 增至约 2,178 tokens，同时保留 `ask_user_question`。

## 5. 验证计划与验收条件

1. **Profile 声明与排除**：
   - 本地 `hosted-workspace-files/1..4`、`hosted-workspace-shell/1,3,4` 与 `hosted-workspace-read/1` 与 `glob` 并列声明 `grep_search`。
   - Resident/CSI 工作区省略并在 Broker 获取前拒绝 `grep_search`。
   - External `/1` profile 在 `grepSupported === false` 时继续省略并拒绝 `grep_search`。
2. **Plan Mode**：公共 Plan Mode 与团队成员 Plan Mode 均允许声明与执行 `grep_search`，并继续拒绝写工具。
3. **扩展资产**：`extensionToolDeclaration`、`extensionToolInput`、`checkHostedGrepInput` 与 `ManagedToolExecutor`（`managed-context-worker`）支持 `extension_source` 与 `extension://<id>/<rel>` 路径、保留含 `extension://` 的正则 `pattern`，并严格校验 `selected.assetRoot` 围栏。
4. **子代理启动**：`HostedWorkspaceToolTurn` 与 Java `ManagedExtensionAgentLaunch` 在 `files/*`、`shell/*`、`read/1` 上均准入 `grep_search`。
5. **工程门禁**：TypeScript 编译、`tsc --noEmit`、Prettier、ESLint、Oxlint、`ts-file-size-ratchet.mjs`、`check-serve-boundary.mjs`、受影响 Vitest 测试套件，以及 Java 聚焦单测与两套 Checkstyle 检查（`checkstyle:check` 与 `checkstyle:check@runtime-broker-checkstyle`）。
