# Hosted Harness Workspace Skill 自动发现与 `worker-home/skills` 桥接

[English](managed-workspace-skill-discovery.md)

## 背景与动机

`qwen serve --managed` 已经具备不可变的单会话 Skill 快照（`managed-agent-skills`）、精简的 `skill` 工具声明、行首 `/skill-name` 触发、`disabled_skills` 以及 Web Shell Skills 菜单展示能力。但是，当创建 Managed Session 时，位于 Managed Workspace 内部的 Skill（`.qwen/skills/*/SKILL.md` 与 `.agents/skills/*/SKILL.md`）以及用户通过 Managed Local 资产桥接显式同步到 `<managedDataDir>/worker-home/skills/*/SKILL.md` 的宿主机 Skill 尚未被自动发现并注入会话目录。

此外，`HostedSkillCatalog.instructions()` 此前会将完整的 Skill 描述（单条最长可达 4,096 字节）直接拼入 `<available_skills>`，存在膨胀 Hosted 提示词前缀的风险。

本设计在不引入 SQL 表结构变更、不进行运行时文件系统轮询、且不向不可信 Skill 授予工具自动批准或 Hook 执行权限的前提下，补齐该能力差距。

## 目标与非目标

### 目标

1. **会话创建时显式开关控制的 Workspace 与 `worker-home/skills` 发现**：
   - 由 `qwen.managed-agent.workspace-skills-enabled` 控制（多租户 Hosted 默认 `false`；`managed-local` / `qwen serve --managed` 开启为 `true`）。
   - 可选从 `qwen.managed-agent.workspace-skills-worker-home-directory` 读取已同步的用户 Skill（默认空字符串；`managed-local` 为 `${QWEN_MANAGED_AGENT_LOCAL_DATA_DIRECTORY}/worker-home/skills`）。
2. **零 SQL 迁移的不可变会话快照**：
   - 发现的 Skill 在 Session 创建时固化到现有的 `creationSkills` 回执快照中，自动贯通 `managed-agent-skills`、`HostedSkillCatalog` 与 `ManagedSkillCatalogService`。
   - 零 Skill 会话仍不输出 `skill` 工具声明，也不注入 `<available_skills>` 提示块（+0 token）。
3. **严格仅指令（instruction-only）执行语义**：
   - 自动发现的 Skill 永不携带 `allowed_tools`、`asset_directory` 或扩展包固定元数据。
   - frontmatter 中包含 `hooks`、`paths`、`arguments`、`args-file` 或非 `inherit` 的 `model` 覆盖时直接跳过，既不执行也不阻断 Session 创建。
4. **300 字符目录列表描述上限**：
   - `HostedSkillCatalog.instructions()` 在渲染 `<available_skills>` 时将单条描述截断至最多 300 个 Unicode 码点（末尾附 `…`），同时在 `entries()` 与 API 元数据中保留完整描述。

### 非目标

- 在既有 Session 生命周期内热加载 Workspace Skill 变更。
- 允许 Workspace 或 `worker-home` Skill 授予 `allowedTools`、注册 Hook、MCP Server 或执行 Shell 预处理。
- 在 `EXTERNAL`、`CONFINED_SHELL` 或 `READ` profile 上启用 Workspace Skill 自动发现。

## 架构设计

### 1. Workspace 文件 Worker（`operation: "instructions"`、`skills: true`）

在 `readWorkspaceFiles` 的只读 `instructions` 操作下新增 `skills: true` 模式（与 `recursive`、`rules` 互斥，支持 `after` 游标分页）：

- 仅扫描已锚定 Workspace 根目录下 `.qwen/skills` 与 `.agents/skills` 的一级子目录。
- 跳过临时安装目录（`.backup-<pid>-<ts>`、`.installing-<pid>-<ts>`）、私有目录段及符号链接（`lstat` + `O_NOFOLLOW` + `realpath` 一致性校验）。
- 以严格 UTF-8（禁止 NUL 字节）读取每个不超过 64 KiB 的 `SKILL.md`，在 56 KiB 回复包限制内分页返回 `{ protocolVersion: 1, skills: [{ name, text } | { name, skipped }], next?, truncated }`。
- 旧版文件 Worker 不识别 `skills: true` 时，`WorkspaceFileImport.skills(...)` 返回 `null`，自动平滑降级而不影响 Session 创建。

### 2. 统一的仅指令解析器与发现组件

- `ManagedSkillMarkdownParser` 使用 SnakeYAML 的 `SafeConstructor` 与严格 `LoaderOptions`（禁用重复键、集合别名上限 0、限定嵌套深度与码点数）解析 `SKILL.md` frontmatter。
- 剥离 `allowedTools` / `allowed-tools` / `mcpServers`，拒绝不支持的 frontmatter 键（`hooks`、`paths`、`arguments`、`args-file`、非 `inherit` 的 `model`），提取 `disable-model-invocation`（`model_invocable: false`）和 `user-invocable`（`user_invocable: false`），并通过 `AgentDefinitionExtensions.sessionSkills(...)` 校验每一条产出。
- `WorkerHomeSkillsReader` 对 `<workspace-skills-worker-home-directory>/*/SKILL.md` 应用相同的拒绝符号链接、目录与文件体积上限及仅指令解析校验，并省略 `base_directory`（因为 `worker-home` 位于 Workspace 之外）。
- `JdbcWorkspaceSkillDiscovery` 合并 Workspace Skill（`.qwen/skills` 优先于 `.agents/skills`，`base_directory` 设为相对目录）与 `worker-home/skills`（最低优先级），总上限为 64 个 Skill 与 512 KiB UTF-8 JSON 字节。Workspace 读取失败时仅记录警告并降级为空列表，不阻断 Session 创建。

### 3. 会话创建优先级与幂等性

- `ManagedAgentService.createWorkspaceSession` 在幂等重放查找与能力校验**之后**、且在 `requestDigest` **之外**执行发现：
  - 重放已有 `Idempotency-Key` 时，即使磁盘上的 `SKILL.md` 已被修改，仍稳定返回原 Session 及其不可变 Skill 快照。
  - 当请求未显式指定 `selection` 且在默认 Workspace 上执行了发现时，在进入事务准入前将 `selection` 锁定为该已解析 Workspace。
- `ManagedSessionSkillAdmission` 在 `AgentSessionAdmissions` 内执行合并：
  1. 既有 AgentDefinition 固定 Skill、调用方显式传入 Skill、扩展包 Skill 与服务端注入 `loop` 保持原有校验与优先级不变。
  2. 仅在 `sessionSkillsSupported` 为真且 profile 合法（排除 `CONFINED_SHELL`、`EXTERNAL` 与 `READ`）时追加自动发现的 Skill。
  3. 与已准入 Skill 或扩展包 Skill 同名的发现项直接跳过；若追加会超出 256 条或 2 MiB 目录上限，则优雅截断剩余发现项而不令创建失败。

### 4. Hosted 提示词列表预算

- `HostedSkillCatalog` 导出 `HOSTED_SKILL_LISTING_MAX_DESC_CHARS = 300`，仅在 `instructions()` 构造 `<available_skills>` 时按 Unicode 码点安全截断描述。

## 约束与安全不变量

- **多租户默认关闭（fail-closed）**：`qwen.managed-agent.workspace-skills-enabled` 默认 `false`，`qwen.managed-agent.workspace-skills-worker-home-directory` 默认空字符串。
- **杜绝符号链接逃逸与任意路径读取**：文件 Worker 与 `WorkerHomeSkillsReader` 均拒绝符号链接（`O_NOFOLLOW` / `NOFOLLOW_LINKS` + `realpath` 归属校验）；`workspace-skills-worker-home-directory` 仅由服务端配置绝对路径，不可由调用方传入。
- **禁止静默提权**：Workspace 与 `worker-home` Skill 永不能声明 `allowed_tools`、Hook 或扩展包固定字段。
- **零 SQL Schema 变更**：完全复用 `ma_request_receipt`（`SESSION_CREATE_ACTOR`）与 `managed-agent-skills` 资源，不改动任何 Flyway 迁移脚本。

## 验收标准

1. 在 `managed-local`（`qwen serve --managed`）下，Session 创建自动发现 `.qwen/skills/*/SKILL.md`、`.agents/skills/*/SKILL.md` 和 `<dataDir>/worker-home/skills/*/SKILL.md`，优先级为 `调用方 / AgentDefinition / 扩展包 > .qwen/skills > .agents/skills > worker-home/skills`。
2. 符号链接目录或 `SKILL.md`、不支持的 frontmatter（`hooks`、`paths`、`arguments`、`args-file`、非 `inherit` 的 `model`）以及超大或格式错误的文件被安全跳过而不阻断 Session 创建；`allowedTools` 被剥离。
3. 默认配置的多租户 Hosted 部署（`workspace-skills-enabled=false`）不执行任何 Workspace 或 `worker-home` Skill 发现。
4. 零有效 Skill 的 Session 不输出 `skill` 工具声明和 `<available_skills>` 块；有 Skill 的 Session 将 `<available_skills>` 列表描述截断至 300 个 Unicode 码点，同时在 `entries()` 中保留完整描述。
5. 幂等重试创建 Session 在磁盘 `SKILL.md` 变更后仍返回原 Session 及其不可变 Skill 快照。
