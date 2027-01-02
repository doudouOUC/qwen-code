# Hosted Harness Workspace Skill Discovery and `worker-home/skills` Bridge

[中文版](managed-workspace-skill-discovery.zh-CN.md)

## Motivation

`qwen serve --managed` already supports an immutable per-Session Skill catalog (`managed-agent-skills`), compact `skill` tool exposure, leading `/skill-name` prompt invocations, `disabled_skills`, and Web Shell Skills menu listing. However, Skills stored inside a Managed Workspace (`.qwen/skills/*/SKILL.md` and `.agents/skills/*/SKILL.md`) and host Skills explicitly synced into `<managedDataDir>/worker-home/skills/*/SKILL.md` via the Managed Local assets bridge are not automatically discovered when creating a Managed Session.

In addition, `HostedSkillCatalog.instructions()` previously interpolated full Skill descriptions (up to 4,096 bytes each) into `<available_skills>`, allowing large descriptions to bloat the Hosted prompt prefix.

This design closes that parity gap cleanly without SQL schema changes, without runtime filesystem polling, and without allowing untrusted Skills to grant tool approvals or execute hooks.

## Goals and Non-Goals

### Goals

1. **Opt-in Workspace and `worker-home/skills` Skill discovery at Session creation**:
   - Controlled by `qwen.managed-agent.workspace-skills-enabled` (default `false` for multi-tenant Hosted deployments; `true` in `managed-local` / `qwen serve --managed`).
   - Optionally reads synced user Skills from `qwen.managed-agent.workspace-skills-worker-home-directory` (default `""`; `${QWEN_MANAGED_AGENT_LOCAL_DATA_DIRECTORY}/worker-home/skills` in `managed-local`).
2. **Immutable per-Session snapshot with zero SQL migration**:
   - Discovered Skills are pinned into the existing `creationSkills` receipt snapshot at Session creation time and flow unchanged through `managed-agent-skills`, `HostedSkillCatalog`, and `ManagedSkillCatalogService`.
   - Zero-Skill Sessions still emit neither the `skill` tool declaration nor an `<available_skills>` prompt block (+0 tokens).
3. **Strictly instruction-only execution**:
   - Discovered Skills never populate `allowed_tools`, `asset_directory`, or extension pin fields.
   - Frontmatter containing `hooks`, `paths`, `arguments`, `args-file`, or a non-`inherit` `model` override is skipped rather than executed or failing Session creation.
4. **300-character listing description cap**:
   - `HostedSkillCatalog.instructions()` caps each rendered `<available_skills>` listing description at 300 Unicode code points (with `…` suffix) while preserving full descriptions in `entries()` and API metadata.

### Non-Goals

- Live hot-reload of Workspace Skills during an existing Session.
- Granting `allowedTools`, hooks, MCP servers, or shell preprocessing from Workspace or `worker-home` Skills.
- Discovering Workspace Skills on `EXTERNAL`, `CONFINED_SHELL`, or `READ` profiles.

## Architecture

### 1. Workspace File Worker (`operation: "instructions"`, `skills: true`)

`readWorkspaceFiles` extends its read-only `instructions` operation with a `skills: true` mode (mutually exclusive with `recursive` and `rules`, paginated via `after`):

- Scans only direct subdirectories of `.qwen/skills` and `.agents/skills` inside the anchored Workspace root.
- Skips transient install directories (`.backup-<pid>-<ts>`, `.installing-<pid>-<ts>`), private segments, and symbolic links (`lstat` + `O_NOFOLLOW` + `realpath` equality).
- Reads each `SKILL.md` up to 64 KiB as valid UTF-8 without NUL bytes and returns `{ protocolVersion: 1, skills: [{ name, text } | { name, skipped }], next?, truncated }` bounded to the 56 KiB reply envelope.
- Older workers that do not understand `skills: true` return `null` from `WorkspaceFileImport.skills(...)`, so discovery degrades cleanly without breaking Session creation.

### 2. Shared Instruction-Only Parser and Discovery

- `ManagedSkillMarkdownParser` parses `SKILL.md` frontmatter with SnakeYAML's `SafeConstructor` and strict `LoaderOptions` (duplicate keys disabled, zero collection aliases, bounded nesting depth and code points).
- Strips `allowedTools` / `allowed-tools` / `mcpServers`, rejects unsupported frontmatter keys (`hooks`, `paths`, `arguments`, `args-file`, non-`inherit` `model`), extracts `disable-model-invocation` (`model_invocable: false`) and `user-invocable` (`user_invocable: false`), and validates every entry via `AgentDefinitionExtensions.sessionSkills(...)`.
- `WorkerHomeSkillsReader` applies the same symlink-refusal, bounded-directory, bounded-file, and instruction-only parser checks to `<workspace-skills-worker-home-directory>/*/SKILL.md` and omits `base_directory` because `worker-home` resides outside the Workspace root.
- `JdbcWorkspaceSkillDiscovery` combines Workspace Skills (`.qwen/skills` taking precedence over `.agents/skills`, setting `base_directory` to the relative skill directory) with `worker-home/skills` (lowest precedence), capped at 64 discovered Skills and 512 KiB total UTF-8 JSON bytes. Workspace read failures log a warning and degrade to an empty workspace list rather than failing Session creation.

### 3. Session Creation Precedence and Idempotency

- `ManagedAgentService.createWorkspaceSession` runs discovery **after** idempotency replay lookup and capability validation, and **outside** `requestDigest`:
  - Retrying an existing `Idempotency-Key` replays the original Session and its immutable Skill snapshot even if `SKILL.md` files changed on disk.
  - When `selection` was omitted and discovery ran against the default Workspace, `selection` is pinned to that resolved Workspace before transactional admission.
- `ManagedSessionSkillAdmission` merges Skills inside `AgentSessionAdmissions`:
  1. Pinned AgentDefinition Skills, caller-supplied Skills, Extension Package Skills, and server-injected `loop` retain their exact existing validation and precedence.
  2. Discovered Skills are appended only on eligible profiles (excluding `CONFINED_SHELL`, `EXTERNAL`, and `READ`) when `sessionSkillsSupported` is true.
  3. Any discovered Skill whose name collides with an already-admitted Skill or Extension Package Skill is skipped; if adding another discovered Skill would exceed the 256-entry or 2 MiB catalog ceiling, remaining discovered Skills are omitted gracefully rather than failing creation.

### 4. Hosted Prompt Listing Budget

- `HostedSkillCatalog` exports `HOSTED_SKILL_LISTING_MAX_DESC_CHARS = 300` and applies Unicode code-point truncation only when building `<available_skills>` in `instructions()`.

## Constraints and Security Invariants

- **Fail-closed multi-tenant default**: `qwen.managed-agent.workspace-skills-enabled` defaults to `false` and `qwen.managed-agent.workspace-skills-worker-home-directory` defaults to `""`.
- **No symlink escape or arbitrary host reads**: Both the file worker and `WorkerHomeSkillsReader` refuse symbolic links (`O_NOFOLLOW` / `NOFOLLOW_LINKS` + `realpath` containment). `workspace-skills-worker-home-directory` is a server-configured absolute path, never caller-controlled.
- **No silent permission elevation**: Workspace and `worker-home` Skills can never declare `allowed_tools`, hooks, or extension pins.
- **Zero SQL schema change**: Reuses `ma_request_receipt` (`SESSION_CREATE_ACTOR`) and `managed-agent-skills` resources without modifying any Flyway migration.

## Acceptance Criteria

1. In `managed-local` (`qwen serve --managed`), `.qwen/skills/*/SKILL.md`, `.agents/skills/*/SKILL.md`, and `<dataDir>/worker-home/skills/*/SKILL.md` are discovered on Session creation with precedence `caller / definition / extension > .qwen/skills > .agents/skills > worker-home/skills`.
2. Symlinked skill directories or `SKILL.md` files, unsupported frontmatter (`hooks`, `paths`, `arguments`, `args-file`, non-`inherit` `model`), and oversized or malformed files are safely skipped without failing Session creation; `allowedTools` is stripped.
3. Multi-tenant Hosted deployments with default settings (`workspace-skills-enabled=false`) perform zero workspace/worker-home skill discovery.
4. Sessions with 0 effective Skills emit no `skill` tool declaration and no `<available_skills>` block; Sessions with Skills truncate `<available_skills>` listing descriptions to 300 Unicode code points while preserving full descriptions in `entries()`.
5. Idempotent Session creation retries continue replaying the original Session and immutable Skill snapshot even after workspace `SKILL.md` files change.
