# W6b: Worker execution evidence

[English](worker-execution-evidence.md) | [简体中文](worker-execution-evidence.zh-CN.md)

## Boundary

`personal-worker-agent.ts` hosts a listener, not a sealed process tree. A detached child can outlive STOP. Gateway GONE concerns the lease or runtime identity only. During local startup a missing presence record can even precede a live runtime. Neither cancellation, disconnect, drain nor group exit proves recursive emptiness or permits releasing write protection.

## Decision

Reject top-level `processDomain` (including null) in Worker PROVISION and in `provider-service.ts` provision, observe and reattach after protocol validation but before translation or reuse. Return 409 `process_domain_unavailable`. During tracked startup report unknown on observation and refuse STOP with 503. Successful STOP reports `processDomain.verified: false`, including forwarded and repeated requests. Ordinary leases remain compatible. No registration, checkout, policy or durable journal changes.

Linux lacks a trusted launcher sealing entry and migration before execution and observing recursive cgroup v2 emptiness on the same handle. Other platforms also lack a verified backend. How to provide that backend and persist receipts across executor replacement remains open.

## Acceptance

Test refusal and a bounded detached child after STOP. Across isolated NAT, interrupt an individually approved synthetic Git commit in flight and separately withhold its completed receipt. Query V3 status on the original executor by session, prompt, call and argument digest; never replay a write. A cancellation request is not settlement. Unknown stays unknown. Check HEAD, parent and reflog independently: a settled execution need not mean Git success, and a commit does not prove delivery or tree exit. Approval receipts alone do not count.
