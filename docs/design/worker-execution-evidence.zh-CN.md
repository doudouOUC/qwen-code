# W6b：Worker 执行证据

[English](worker-execution-evidence.md) | [简体中文](worker-execution-evidence.zh-CN.md)

## 边界

`personal-worker-agent.ts` 托管监听器而非封闭进程树。脱离进程组的子进程可在 STOP 后存活。Gateway GONE 只描述租约或运行时身份。本地启动时，缺少 presence 记录甚至可能先于运行时上线。取消、断线、排空和进程组退出均不能证明整棵树为空，也不能据此释放写保护。

## 决策

Worker PROVISION 拒绝顶层 `processDomain`（含 null）；`provider-service.ts` 的 provision、observe、reattach 在协议校验后、转换或复用前同样拒绝，返回 409 `process_domain_unavailable`。已跟踪的启动期间观察返回 unknown，STOP 返回 503。STOP 成功也返回 `processDomain.verified: false`，包括转发和重复请求。兼容普通租约，不改注册、检出目录、策略或持久日志。

Linux 缺少可信启动器，无法在执行前封闭准入和迁移并通过同一句柄查证 cgroup v2 递归为空。其他平台也没有经过验证的后端。如何提供该后端及跨执行器更换持久保存回执仍待解决。

## 验收

验证拒绝路径和 STOP 后仍存活的有界脱离子进程。隔离 NAT 下分别在逐次审批的合成 Git 提交过程中断线、在完成后截断回执。用原会话、提示、调用及参数摘要在原执行器查 V3 状态，绝不重发写入。请求取消不是结算，未知保持未知。独立核对 HEAD、直接父和 reflog：执行结算不等于 Git 成功，提交也不证明回执送达或进程树退出。仅有审批回执不算通过。
