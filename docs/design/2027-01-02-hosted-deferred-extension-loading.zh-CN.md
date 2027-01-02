# 新建 Hosted Session 时延后加载扩展包

[English](2027-01-02-hosted-deferred-extension-loading.md) | [简体中文](2027-01-02-hosted-deferred-extension-loading.zh-CN.md)

状态：由添加本文的同一改动实现。其效果尚未在 [#23240](https://github.com/QwenLM/qwen-code/issues/23240) 的环境中测量。对应该 issue 的工作流 2（惰性 Runtime 绑定）。

## 问题

带扩展包的新 Session 在发出首个模型请求之前要等待 Worker，即使同一个 Workspace 中的另一个 Session 已经加载过相同的包。#23240 的 trace 显示，在已预热的外部 Worker 上使用 18 个包时，从 Turn 准入到首个模型请求共 2,131 ms，其中 `extension-prepare` 和 `extension-activate` 占 601 ms。

此时模型并不需要 Worker，它需要的是扩展包贡献的文本：上下文文件、Skill 摘要和 Hook 目录。在同一位置选择相同包的每个 Session，得到的文本都相同。

该 trace 所用的版本缺少此前的大部分修复，因此其绝对数值不能代表本改动所基于的代码。已在 issue 中请求重新测量。本设计不依赖测量结果，但延迟目标依赖它。

## 现状

下表列出没有本改动时，带扩展包的新 Session 在已预热的外部 Worker 上发出首个模型请求之前要等待的步骤。

| 步骤                        | Worker 请求                                     | 等待原因                                  |
| --------------------------- | ----------------------------------------------- | ----------------------------------------- |
| `POST /session`             | `extension-prepare`，有时之前还有包的探测或上传 | 返回扩展包贡献的文本                      |
| `POST /session`             | `extension-activate`                            | 配置记录要在它之后才变为 `active`         |
| `POST /session`             | MCP 连接与发现（启用了任一 MCP 服务器时）       | 模型请求需要工具 schema                   |
| `/prompt`                   | `extension-status`                              | 检测 Worker 是否重启过                    |
| 首个在 Worker 上运行的 Hook | `context`、`activation`，然后是 Hook 本身       | Hook 可以阻止、改写提示词，或向其追加内容 |

三个已有事实决定了设计方向：

- **Worker 本来就可能落后于记录。** Worker 原地重启后，记录仍是 `active`，而 Worker 内存中什么都没有。Harness 会在 Turn 之前查询状态，然后重新 prepare 和 activate。目前这一步失败时只写日志。
- **记录格式是封闭的。** TypeScript 和 Java 两侧的读取方都会拒绝未知的阶段和字段。未落定的记录还会阻止控制面提交 Turn。新增“已选定、未加载”这样的阶段，需要两侧协调升级，并修改 Turn 准入。
- **第一条记录需要 Runtime。** 它保存拥有这些包的 Runtime 的绑定和 generation。两者由 Broker 提供，Broker 只有在最近 30 秒内没有确认过 Worker 时才会联系 Worker。

## 目标

- 如果没有 Hook 必须先在 Worker 上运行，也没有启用 MCP 服务器，新 Session 的首个模型请求不等待扩展包加载。
- 有这类 Hook 的 Session，只等待首个 Hook 开始时尚未完成的那部分加载。
- 扩展包加载完成之前，任何工具、Hook 或 MCP 调用都不会到达 Worker。
- 不改变记录格式、公开 API 和 Worker 协议。

## 非目标

- 尚无 Runtime 的全新实例。见[后续步骤](#后续步骤)。
- Hook 语义。默认仍为阻塞，因为 `UserPromptSubmit` Hook 可能用于执行策略。
- 把创建 Session 和首个提示词合并为一次请求，以及存储提交所花的时间。
- `external-workspace` 以外的 Runtime，以及运行扩展包 agent 的子 Session。它们保持当前路径。

## 设计

概括：Harness 记住 Worker 对某个包选择的回答。下一个选择相同的 Session 直接使用该回答，立即提交配置，并在后台加载扩展包。所有使用 Worker 的操作都等待这次加载。

### 1. 复用 prepare 的回答

配置变为 `active` 后，Harness 把成功的 `extension-prepare` 回答保存在内存中。此后每次加载都用最新的回答替换它。键包含除 Session 之外、该回答所依赖的全部内容：

- 租户和 Workspace
- Runtime 绑定和 generation
- 工具 profile，以及扩展包 agent 是否可以在外部 Worker 上运行
- 有序的包 pin，含其设置版本
- AgentDefinition 的 MCP 服务器和 Hook 目录（如有）

把 Runtime 放进键里可以让规则保持简单：平台、Workspace 路径和已安装的程序，都与 Worker 检查这些包时相同。

有一个值确实属于 Session：Hook 目录的 ID，由 Worker 从 Session ID 推导得出。Harness 用同一个共享函数计算它，并写入复用的目录。

有些回答从不保存，因为其他 Session 无法原样使用：

- 启用了 MCP 服务器。其工具 schema 来自 Worker 本身。
- Worker 没有返回 Hook 目录的描述。
- 扩展包含有 prompt Hook，或者 Hook 的 matcher 或名称中带有变量。Worker 会在这些位置填入该 Session 的目录，而 Harness 会读取填入后的结果。其他 Hook 的命令只留在 Worker 上。

缓存按总大小设上限（32 MiB 的 JSON 文本），超出时淘汰最久未使用的条目。缓存保存的是文本，因此每个 Session 解析出自己的副本，不会改动其他 Session 的内容。每个 Harness 进程有自己的缓存，因此对每个进程、Runtime 和包选择，第一个 Session 走当前路径。

### 2. 不经过 Worker 提交

命中时，初始配置仍依次经过与今天相同的四个阶段（`preparing`、`prepared`、`committed`、`active`），内容也相同，只是中间不询问 Worker。

这些记录需要 Harness 和 Runtime 双方的确认。Runtime 一侧写入时带 `deferred: true`，这样日志不会声称一个尚未发生的确认。读取方只跟随这些确认中的引用，因此多一个字段不影响它们。

只有初始选择可以延后加载。之后更改扩展包或 MCP 服务器时，需要 Worker 先停止旧的内容，因此保持当前路径。

没有缓存条目时、Runtime 不是 `external-workspace` 时，以及在运行扩展包 agent 的子 Session 中，也保持当前路径。

### 3. 后台加载

提交 `active` 后立即开始加载，依次执行 `extension-prepare` 和 `extension-activate`，与重新加载已重启的 Worker 的步骤相同。

执行 activate 之前，Harness 检查新的回答：与每次加载一样，pin 和执行模式必须与记录一致。此外，Hook 目录必须与复用的目录相等，并且不能出现新的 MCP 服务器。只有在 Worker 原地更新之后，其他文本才可能不同。此时接受新的文本，与今天经历过这种更新的每个 Session 相同。

加载正在进行时，首个 `/prompt` 不发送 `extension-status`。如果本 Harness 在不到 5 秒前激活了这些包，也跳过该请求；这覆盖了创建后立即发送的消息。第二条规则对每个带扩展包的 Session 都有效，包括在 `active` 之前加载的 Session。

### 4. Worker 之前的统一关口

工具、Hook 和 MCP 都从同一个 Broker 调用 `tool-sessions:acquire` 开始。关口就设在这里：该调用等待扩展包加载完成。它通过每个 Session 的 Broker 选项（这些选项已经携带生命周期授权）以及每个 Turn 的工具选项传入，因此这些调用方不需要各自检查。文件回退、提问恢复和清理仍使用普通选项。它们操作的 Runtime 已被该 Session 之前的 Turn 使用过，因此扩展包已经加载。

有四条路径需要自己等待：

- 在 Worker 上运行的 Hook，在写入第一条记录之前等待；这样失败时不会留下需要核对的记录
- 更改扩展包或 MCP 服务器
- 从 Worker 导入 Skill；扩展包加载期间 Worker 会拒绝该操作
- 关闭、删除或挂起 Session

`extension-prepare` 和 `extension-activate` 不执行 acquire，因此加载不会等待自己。

### 5. 加载失败时

目前 `extension-prepare` 失败会使创建失败。延后加载时 Session 已经存在，因此失败会在首次使用 Worker 时出现。

| 失败                     | 结果                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| 临时失败，例如超时或 503 | 正在等待的步骤失败。下一次使用时重新加载。两个请求都可以安全地重复。                           |
| Worker 已重启或已消失    | 与今天相同：下一个提示词重新加载扩展包，或把 Session 迁移到下一个 Runtime。                    |
| Hook 与复用的内容不同    | 该 Session 不能使用 Worker，原因写入 Harness 日志。缓存中已是新的回答，供下一个 Session 使用。 |

以下两条规则适用于所有失败：

- **Turn 失败，而不是阻塞。** 关口在发送 acquire 请求之前就失败，因此没有工具运行过，也没有占用任何资源。该错误必须归类为明确的拒绝，否则 Session 会等待一次并不需要的恢复。[#23879](https://github.com/QwenLM/qwen-code/pull/23879) 对发现 Worker 已丢失的情况做了同样的修改。
- **Hook 绝不跳过。** 如果阻塞 Hook 因加载失败而无法运行，则 Turn 失败。

客户端看到的事件是通用的 Turn 失败，原因只写入 Harness 日志。

从不使用 Worker 的纯文本 Turn，即使加载失败也能完成。

### 6. 恢复、关闭与混合版本

**在 `active` 之后崩溃。** 下一个 Harness 看到 `active` 记录，而 Worker 上没有扩展包。这就是 Worker 重启的情形，现有逻辑已经会重新加载。

**在 `committed` 与 `active` 之间崩溃。** 这里需要修改。目前 Harness 预期 Worker 至少已经 prepare 过扩展包，否则要求恢复。新规则只适用于初始配置：如果 Worker 报告 revision 为 0 且没有进行中的激活，说明从未激活过任何内容，Harness 就执行 prepare 和 activate。

**关闭。** 迟到的 `extension-prepare` 可能在 Session 释放之后又在 Worker 上重建状态。因此关闭、删除和挂起都先等待正在进行的加载结束，再执行释放。

**混合版本。** 旧版 Harness 接管 `active` 记录时，会重新加载扩展包。如果它在 `committed` 与 `active` 之间接管，则会要求恢复。这段时间内只有存储提交，但在滚动升级期间仍可能发生。回滚不需要修改数据。

**无法加载的 Session。** 在 Worker 上运行的 `SessionEnd` Hook 与其他 Hook 一样等待加载。因此，与今天相同，只有 Worker 重新应答后，关闭这样的 Session 才会成功。如果 Hook 本身不同（第 5 节），则关闭无法完成；今天，如果 Worker 更新使某个 Session 的 Hook 发生变化，也会出现同样的情况。

**并发请求。** 配置未落定时，重命名、修改审批和关闭会被 409 拒绝。这段时间内不再有 Worker 请求，因此会变短；后台加载也不会引起这类拒绝。

## 对各类 Session 的效果

| 已预热外部 Worker 上第二个及之后的 Session                       | 首个模型请求仍需等待的内容                             |
| ---------------------------------------------------------------- | ------------------------------------------------------ |
| 模型之前没有在 Worker 上运行的 Hook，且没有 MCP                  | 不等待扩展包加载                                       |
| `SessionStart` 或 `UserPromptSubmit` 上有 `command` 或 HTTP Hook | 剩余的加载，然后是 `context`、`activation` 和这些 Hook |
| 同样的 Hook，但全部标记为 `async`                                | 剩余的加载，以及每个 Hook 的派发                       |
| 启用了任一 MCP 服务器                                            | 与今天相同                                             |

如果 Broker 在最近 30 秒内没有确认过 Worker，则表中每一行都仍要先完成这次确认。

因此，#23240 的 trace 能改善多少取决于其中的扩展包。它在模型之前有五次 Hook 请求。issue 中已询问哪些 Hook 会阻塞，以及是否有扩展包声明了 MCP 服务器。

## 考虑过的替代方案

- **在记录中新增阶段。** 它能更直接地描述状态，但旧的读取方会拒绝它，Turn 准入也必须认识它。复用 `active` 则两者都不需要。
- **首个模型请求之前完全没有 Worker 请求。** 可以等模型请求发出后才开始加载。这样请求计数为零，但有 Hook 的 Session 会失去并行的收益。用户等待的是时间而不是请求数，因此本设计要求的是模型请求不**等待** Worker。
- **发布扩展包时由控制面计算文本。** 这样也能覆盖第一个 Session 和全新实例。但它需要在控制面中放入扩展包编译器，或为每个平台保存结果。可作为后续步骤的候选方案。
- **只按包摘要缓存。** 命中率更高，但平台、Workspace 路径和程序检查可能与实际使用的 Worker 不同。

## 风险

- **错误出现得更晚。** 在该 Worker 上已不可用的扩展包，会在首次使用时失败，而不是在创建时失败。由于键中包含 Runtime，这只限于条目保存之后同一 Runtime 上发生的变化。
- **Worker 在加载后立即丢失。** 首个提示词在 5 秒内不查询状态。如果 Worker 恰好在这段时间内重启或被替换，要到首次使用时才会发现。此时工具步骤会使 Turn 失败，而 Hook 可能使 Turn 等待恢复。此前，该提示词会重新加载扩展包或迁移 Session。因此这个窗口设得很短。
- **扩展包授权。** 控制面在创建 Session 时检查这些 pin，并在 `extension-prepare` 期间再次查找它们。现在第二次查找发生时，模型可能已经看到文本。目前已发布的扩展包无法撤回。如果以后增加撤回功能，它必须同时使该缓存失效。
- **绕过关口的路径。** 遗漏的调用方会过早使用 Worker。第 4 节列出了不使用关口的调用方，以及它们为何是安全的。
- **内存。** 每个 Harness 进程最多增加缓存上限大小的内存。常驻堆曾经限制过 Harness 的吞吐量。该上限是一个选择，而不是测量结果：真实条目的大小目前未知。

## 验证

使用脚本化 Worker 的单元测试：

- Worker 始终不应答第二个 Session 的加载：其配置仍变为 `active`，首个提示词也不等待。
- 在 `extension-activate` 成功之前不发送 acquire。
- Workspace、Runtime、generation、profile 或包选择任一不同，都视为未命中。带 MCP 服务器或 prompt Hook 的回答从不保存。
- 复用的 Hook 目录与 Worker 为同一 Session 返回的目录相等。
- Worker 返回不同的 Hook：不执行 activate，该步骤失败，下一个 Session 使用新的回答。
- 临时失败：该 Turn 失败但不阻塞 Session，下一个 Turn 重新加载并完成。
- Harness 在 `active` 之前以及加载期间停止：下一个 Harness 完成加载。
- 加载期间更改扩展包：等待加载结束。

真实进程（server、Harness、独立的外部 Worker、MySQL、脚本化模型），使用一个带一个命令 Hook、不带 MCP 服务器的扩展包：

- 第二个 Session 在扩展包请求仍在进行时就发出首个模型请求。之后它的工具调用和 Hook 在 Worker 上运行。
- 使用复用回答的 Session 在 Harness 和 Worker 都重启之后能继续运行，并能关闭。
- 在首个提示词之前停止 Worker：模型回答之后该 Turn 失败；Worker 恢复后，下一个 Turn 完成。没有本改动时，该 Session 无法打开，其首个 Turn 在 Worker 恢复后的 60 秒内仍然阻塞，测试随后结束。

从创建请求到首个模型请求的时间，针对第一个之后的 Session。每格为两轮测试的 P50 / P95（毫秒），每轮 20 个 Session。延迟加在发往 Worker 的每个请求上：

| Session                            | 延迟  | 之前                 | 之后                 |
| ---------------------------------- | ----- | -------------------- | -------------------- |
| 模型之前没有 Hook                  | 无    | 221 / 282, 215 / 249 | 165 / 190, 162 / 190 |
| 模型之前没有 Hook                  | 50 ms | 376 / 449, 397 / 442 | 161 / 195, 157 / 186 |
| 一个阻塞的 `UserPromptSubmit` Hook | 无    | 332 / 472, 322 / 368 | 301 / 350, 306 / 344 |
| 一个阻塞的 `UserPromptSubmit` Hook | 50 ms | 732 / 828, 735 / 818 | 621 / 755, 622 / 678 |

这些数字来自一台机器和一个小扩展包。它们说明等待已经消除，不代表实际部署的收益。

尚待完成：在 #23240 的环境中做前后对比，Harness、Worker 和 server 使用同一版本。

## 验收标准

1. 在最近 30 秒内确认过的 Worker 上，对没有 MCP 服务器、模型之前也没有 Worker Hook 的 Session，只要 Harness 进程已保存该选择的回答，首个模型请求就不等待任何 Worker 请求。
2. 扩展包激活之前，任何工具、Hook 或 MCP 调用都不会到达 Worker。
3. 加载失败绝不会使 Session 进入待恢复状态。
4. 不符合条件的 Session 行为不变。
5. 在 #23240 环境中的测量给出从创建到首个模型请求的 P50 和 P95 前后对比，并按有无阻塞 Hook 分别列出。

#23240 要求 300 ms。在其 trace 中，2,131 ms 里有 996 ms 不属于 Worker 请求，因此仅靠本设计无法达到。目标应在重新测量之后确定。

## 后续步骤

- **MCP 服务器。** 按服务器定义和设置版本复用已发现的工具 schema。这需要为工具会变化的服务器制定规则。
- **全新实例。** 第一条记录需要 Runtime，而此时它还不存在；并且只有在证明旧 Runtime 已消失后，记录才能更换 Runtime。复用的回答也需要一个不含 Runtime 的键。这需要单独设计。

## 待定问题

1. 真实部署中有多少 Session 符合条件？这取决于 issue 中关于 Hook 和 MCP 的问题。如果几乎所有 Session 都有 MCP 服务器，那么下一步就是复用其 schema。
2. 一个 Workspace 由多少个 Harness 进程提供服务，它们多久重启一次？这决定命中率，以及每进程一份缓存是否足够。
