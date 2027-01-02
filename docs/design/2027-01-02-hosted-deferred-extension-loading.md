# Deferred extension loading for new Hosted Sessions

[English](2027-01-02-hosted-deferred-extension-loading.md) | [简体中文](2027-01-02-hosted-deferred-extension-loading.zh-CN.md)

Status: implemented in the change that adds this document. Its effect is not yet measured on the environment of [#23240](https://github.com/QwenLM/qwen-code/issues/23240). It covers workstream 2 (lazy Runtime binding) of that issue.

## Problem

A new Session with extension packages waits for the Worker before it sends its first model request, even when the same packages are already loaded for another Session in the same Workspace. The trace in #23240 shows 2,131 ms from Turn admission to the first model request, with 18 packages on a warm external Worker. `extension-prepare` and `extension-activate` take 601 ms of it.

The model does not need the Worker at that point. It needs the text that the packages contribute: context files, Skill summaries and the Hook catalog. That text is the same for every Session that selects the same packages in the same place.

The trace was recorded on releases that lack most of the earlier fixes, so its absolute numbers do not describe the code this change starts from. A new measurement has been requested on the issue. This design does not depend on its result, but the latency target does.

## Current state

This is what a new Session with packages on a warm external Worker waits for without this change, before the first model request.

| Step                               | Worker request                                                 | Why it waits                                            |
| ---------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------- |
| `POST /session`                    | `extension-prepare`, sometimes a package probe or upload first | Returns the text the packages contribute                |
| `POST /session`                    | `extension-activate`                                           | The configuration record becomes `active` only after it |
| `POST /session`                    | MCP connection and discovery, if any MCP server is enabled     | The model request needs the tool schemas                |
| `/prompt`                          | `extension-status`                                             | Detects a Worker that restarted                         |
| First Hook that runs on the Worker | `context`, `activation`, then the Hook itself                  | The Hook can block the prompt, rewrite it or add to it  |

Three existing facts shape the design:

- **The Worker may already lag behind the record.** After an in-place restart, the record says `active` while the Worker has nothing in memory. Before a Turn, the Harness asks for the status, then prepares and activates again. Today a failure there is only logged.
- **The record format is closed.** Both the TypeScript and the Java reader reject unknown phases and fields. An unsettled record also stops the control plane from submitting a Turn. A new phase such as "selected, not loaded" would need a coordinated upgrade of both sides and a change to Turn admission.
- **The first record needs a Runtime.** It stores the binding and generation of the Runtime that owns the packages. They come from the Broker, which contacts the Worker only if it has not confirmed it in the last 30 seconds.

## Goals

- The first model request of a new Session does not wait for package loading, if no Hook has to run on the Worker first and no MCP server is enabled.
- A Session with such Hooks waits only for the part of the loading that is still running when the first Hook starts.
- No tool, Hook or MCP call reaches the Worker before the packages are loaded.
- No change to the record format, the public API or the Worker protocol.

## Non-goals

- Fresh instances, where no Runtime exists yet. See [Later steps](#later-steps).
- Hook semantics. Blocking stays the default, because `UserPromptSubmit` Hooks can enforce policy.
- Merging Session creation and the first prompt into one request, and the time spent in store commits.
- Runtimes other than `external-workspace`, and child Sessions that run a package agent. They keep the current path.

## Design

In short: the Harness remembers what the Worker answered for a package selection. The next Session with the same selection uses that answer, commits its configuration at once and loads the packages in the background. Everything that uses the Worker waits for that load.

### 1. Reuse the prepared answer

The Harness keeps the answer of a successful `extension-prepare` in memory, once the configuration is `active`. Every later load replaces it with the newest answer. The key contains everything the answer depends on, except the Session:

- tenant and Workspace
- Runtime binding and generation
- tool profile, and whether package agents may run on the external Worker
- the ordered package pins, including their settings revision
- the MCP servers and the Hook catalog of the AgentDefinition, if any

The Runtime in the key keeps the rule simple. Platform, Workspace path and installed programs are then the same as when the Worker checked the packages.

One value does belong to the Session: the ID of the Hook catalog, which the Worker derives from the Session ID. The Harness computes it with the same shared function and puts it into the reused catalog.

Some answers are never kept, because another Session could not use them as they are:

- An MCP server is enabled. Its tool schemas come from the Worker itself.
- The Worker returned no description of the Hook catalog.
- A package has a prompt Hook, or a Hook matcher or name with a variable. The Worker fills in the Session's directory there, and the Harness reads the result. The commands of other Hooks stay on the Worker.

The cache is bounded by total size (32 MiB of JSON text) and drops the least recently used entry. It stores text, so each Session parses its own copy and cannot change that of another. Each Harness process has its own cache, so the first Session per process, Runtime and selection takes the current path.

### 2. Commit without the Worker

On a hit, the initial configuration goes through the same four phases as today (`preparing`, `prepared`, `committed`, `active`), with the same contents. The Worker is not asked in between.

The records need acknowledgements from both the Harness and the Runtime. The Runtime side is written with `deferred: true`, so that the journal does not claim a confirmation that has not happened. The readers only follow the references in these acknowledgements, so an extra field does not affect them.

Only the initial selection can be deferred. A later change of packages or MCP servers needs the Worker to stop the old ones first, so it keeps the current path.

Without a cache entry, on a Runtime other than `external-workspace` and in a child Session that runs a package agent, the current path stays as well.

### 3. Load in the background

The load starts right after `active` is committed. It runs `extension-prepare` and `extension-activate`, the same steps that reload a restarted Worker.

Before it activates, the Harness checks the new answer: the pins and the execution mode must be those of the record, as in every load. The Hook catalog must also equal the reused one, and no MCP server may have appeared. Other text can differ only after a Worker was updated in place. It is accepted then, as it is today for every Session that outlives such an update.

The first `/prompt` does not send `extension-status` while this load is running. It also skips it if this Harness activated the packages less than 5 seconds ago, which covers a message that follows the creation directly. This second rule helps every Session with packages, also those that load them before `active`.

### 4. One gate before the Worker

Tools, Hooks and MCP all start with the same Broker call, `tool-sessions:acquire`. The gate goes there: the call waits until the packages are loaded. It is passed in with the per-Session Broker options that already carry the lifecycle authority, and with the options of each Turn's tools, so these callers do not each need their own check. File rewind, question recovery and cleanup still use the plain options. They act on a Runtime that an earlier Turn of the Session used, so its packages are loaded.

Four paths need their own wait:

- a Hook on the Worker, before its first record is written; a failure then leaves no record to reconcile
- a change of packages or MCP servers
- importing a Skill from the Worker, which the Worker refuses while packages are loading
- closing, deleting or suspending the Session

`extension-prepare` and `extension-activate` do not acquire, so the load cannot wait for itself.

### 5. When loading fails

Today a failed `extension-prepare` fails the creation. With a deferred load the Session already exists, so the failure shows up at the first use of the Worker.

| Failure                                 | Result                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Temporary, for example a timeout or 503 | The step that waits fails. The next use loads again. Both requests are safe to repeat.                                    |
| The Worker restarted or is gone         | As today: the next prompt reloads the packages or moves the Session to the next Runtime.                                  |
| The Hooks differ from the reused ones   | The Session cannot use the Worker. The Harness log says why. The cache already holds the new answer for the next Session. |

Two rules apply to all of them:

- **The Turn fails; it does not block.** The gate fails before the acquire request is sent, so no tool has run and nothing is held. The error must be classified as a definite refusal. Otherwise the Session would wait for a recovery that is not needed. [#23879](https://github.com/QwenLM/qwen-code/pull/23879) makes the same change for a Worker that is found lost.
- **A Hook is never skipped.** If a blocking Hook cannot run because the load failed, the Turn fails.

The event that a client sees is the general Turn failure. The reason is in the Harness log only.

A text-only Turn that never uses the Worker completes even if the load fails.

### 6. Recovery, close and mixed versions

**Crash after `active`.** The next Harness finds an `active` record and a Worker without the packages. That is the restarted-Worker case, and it already reloads.

**Crash between `committed` and `active`.** This needs a change. Today the Harness expects the Worker to have at least prepared the packages, and otherwise asks for recovery. The new rule applies to the initial configuration only: if the Worker reports revision 0 and no pending activation, nothing was ever activated, so the Harness prepares and activates.

**Close.** A late `extension-prepare` could recreate state on the Worker after the Session released it. Close, delete and suspend therefore wait for the running load to settle before they release.

**Mixed versions.** An older Harness that takes over an `active` record reloads the packages. If it takes over between `committed` and `active`, it asks for recovery instead. Only store commits happen in that interval, but it can occur during a rolling upgrade. A rollback needs no data change.

**A Session that cannot load.** A `SessionEnd` Hook on the Worker waits for the load like any other Hook. Closing such a Session therefore succeeds only once the Worker answers again, as today. If the Hooks themselves differ (section 5), it cannot complete; the same happens today to a Session whose Hooks change with an update of the Worker.

**Concurrent requests.** Rename, approval changes and close are refused with 409 while the configuration is unsettled. That interval no longer contains Worker requests, so it gets shorter, and no such refusal is caused by the background load.

## Effect by Session type

| Session on a warm external Worker, after the first one          | What the first model request still waits for                     |
| --------------------------------------------------------------- | ---------------------------------------------------------------- |
| No Hooks on the Worker before the model, no MCP                 | No package loading                                               |
| `command` or HTTP Hooks on `SessionStart` or `UserPromptSubmit` | The rest of the load, then `context`, `activation` and the Hooks |
| The same Hooks, all marked `async`                              | The rest of the load and the dispatch of each Hook               |
| Any enabled MCP server                                          | The same as today                                                |

If the Broker has not confirmed the Worker in the last 30 seconds, that confirmation still comes first in every row.

Whether the trace in #23240 improves much therefore depends on its packages. It contains five Hook requests before the model. The issue now asks which of these Hooks block and whether any package declares an MCP server.

## Alternatives considered

- **A new phase in the record.** It describes the state more directly, but old readers reject it, and Turn admission would have to learn it. Reusing `active` needs neither.
- **No Worker request at all before the first model request.** The load could start only after the model request was sent. A request count would then read zero, but Sessions with Hooks would lose the overlap. The user waits for time, not for requests, so this design requires that the model request does not _wait_.
- **Computing the text in the control plane when a package is published.** This would also cover the first Session and fresh instances. It needs the package compiler in the control plane, or a stored result for each platform. It is a candidate for a later step.
- **Caching by package digest only.** The hit rate would be higher, but platform, Workspace path and program checks could then differ from the Worker that is used.

## Risks

- **Later error.** A package that no longer works on this Worker fails at first use instead of at creation. The key limits this to changes on the same Runtime since the entry was stored.
- **A Worker lost right after the load.** If the Worker restarts or is replaced in the 5 seconds in which the first prompt does not ask for its status, the loss is noticed only at its first use. A tool step then fails the Turn, and a Hook can leave the Turn waiting for recovery. Before, that prompt reloaded the packages or moved the Session. The window is short for this reason.
- **Package authorization.** The control plane checks the pins when it creates the Session, and looks them up again during `extension-prepare`. The second lookup now happens after the model may have seen the text. A published package cannot be withdrawn today. If that is added, it must also invalidate this cache.
- **A path around the gate.** A missed caller would use the Worker too early. Section 4 lists the callers that do not use it and why they are safe.
- **Memory.** The cache adds up to its limit per Harness process. Retained heap has limited Harness throughput before. The limit is a choice, not a measurement: the size of real entries is not known yet.

## Validation

Unit tests with a scripted Worker:

- The Worker never answers the load of the second Session: its configuration still becomes `active`, and the first prompt does not wait.
- No acquire is sent before `extension-activate` has succeeded.
- A different Workspace, Runtime, generation, profile or package selection is a miss. An answer with an MCP server or a prompt Hook is never kept.
- The reused Hook catalog equals the one the Worker returns for the same Session.
- The Worker returns other Hooks: no activation, the step fails, and the next Session uses the new answer.
- A temporary failure: the Turn fails without blocking the Session, and the next one loads and completes.
- The Harness stops before `active` and during the load: the next Harness completes the load.
- A package change during the load waits for it.

Real processes (server, Harness, separate external Worker, MySQL, scripted model), one package with one command Hook and no MCP server:

- The second Session sends its first model request while the package requests are still running. Its tool calls and Hooks then run on the Worker.
- A Session that took a reused answer goes on after the Harness and the Worker were both restarted, and closes.
- The Worker is stopped before the first prompt: the Turn fails after the model answered, and the next Turn completes once the Worker is back. Without this change the Session could not be opened, and its first Turn was still blocked 60 seconds after the Worker was back, when the test ended.

The time from the creation request to the first model request, for Sessions after the first one. Each cell shows P50 / P95 in ms of two runs with 20 Sessions each. The delay was added to every request to the Worker:

| Session                              | Delay | Before               | After                |
| ------------------------------------ | ----- | -------------------- | -------------------- |
| No Hook before the model             | none  | 221 / 282, 215 / 249 | 165 / 190, 162 / 190 |
| No Hook before the model             | 50 ms | 376 / 449, 397 / 442 | 161 / 195, 157 / 186 |
| One blocking `UserPromptSubmit` Hook | none  | 332 / 472, 322 / 368 | 301 / 350, 306 / 344 |
| One blocking `UserPromptSubmit` Hook | 50 ms | 732 / 828, 735 / 818 | 621 / 755, 622 / 678 |

These numbers come from one machine with one small package. They show that the wait is gone, not what a deployment gains.

Still open: before and after on the environment of #23240, with Harness, Worker and server on the same version.

## Acceptance criteria

1. On a Worker confirmed in the last 30 seconds, the first model request of a Session without MCP servers and without Worker Hooks before the model does not wait for any Worker request, once the Harness process holds the answer for that selection.
2. No tool, Hook or MCP call reaches the Worker before its packages are active.
3. A failed load never leaves the Session in the recovery state.
4. Sessions that do not qualify behave as before.
5. The measurement on the environment of #23240 states P50 and P95 from creation to the first model request, before and after, separately for Sessions with and without blocking Hooks.

#23240 asks for 300 ms. In its trace, 996 of 2,131 ms are outside Worker requests, so this design alone cannot reach that. The target should be set after the new measurement.

## Later steps

- **MCP servers.** Reuse discovered tool schemas by server definition and settings revision. This needs a rule for servers whose tools change.
- **Fresh instances.** The first record needs a Runtime, which does not exist yet, and the record may change Runtime only after the old one is proven gone. The reused answer would also need a key that does not contain the Runtime. This needs its own design.

## Open questions

1. How many Sessions of a real deployment qualify? This depends on the Hook and MCP questions on the issue. If nearly all have MCP servers, reusing their schemas is the next step.
2. How many Harness processes serve one Workspace, and how often do they restart? This decides the hit rate, and whether a cache per process is enough.
