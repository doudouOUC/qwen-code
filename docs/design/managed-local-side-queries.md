# Managed Local `/btw` and `/recap` side-queries (catalog & default models)

[English](managed-local-side-queries.md) | [简体中文](managed-local-side-queries.zh-CN.md)

## Gap and scope

The Managed Agent Server, Hosted Harness (`side-query/1`), and Managed Web Shell already implement actor-private `/btw` and `/recap` side-queries end-to-end, but only for Sessions carrying an immutable explicit `model_config` (`ma_session.model_config_digest != null`). Every `qwen serve --managed` (Managed Local) Session uses host catalog or default models (`model_config_digest == null`, which also enables `capabilities.modelChange`), so `/btw` and `/recap` were disabled in Managed Local.

This change introduces opt-in catalog/default-model side-query support gated behind `qwen.managed-agent.side-queries-catalog-models-enabled` (default `false`), keeping multi-tenant Hosted deployments fail-closed while enabling `/btw` and `/recap` by default in `managed-local` (`application-managed-local.yml` and `qwen serve --managed`).

## Contract and invariants

- **Configuration and fail-closed defaults**:
  - `qwen.managed-agent.side-queries-enabled` and `qwen.managed-agent.side-queries-catalog-models-enabled` both remain `false` in `application.yml`.
  - Both are enabled in `application-managed-local.yml` and `managedLocalJavaEnvironment()` (`SPRING_APPLICATION_JSON`).
  - `capabilities.modelChange` continues to depend only on `session.modelConfigDigest() == null`, so Managed Local Sessions retain model switching while advertising `capabilities.sideQueries: true`.
- **Zero-migration canonical digest**:
  - When a Session has an explicit `model_config`, behavior is unchanged (`modelResolution: "explicit"`, Harness calls `POST /model-config`).
  - When a Session has no explicit `model_config` and `side-queries-catalog-models-enabled` is `true`, `SideQueryModels` resolves the Session's current catalog `TurnModelSelection` (or pinned `AgentDefinition` model, or host default when neither is set) and hashes its canonical representation into a 71-character `sha256:<64 hex>` digest stored in `ma_side_query.model_config_digest`.
  - No SQL schema migration is required; `reusableRecap` automatically reuses recaps while the model selection is unchanged and invalidates reuse on model switches.
  - On `POST /input` (`FrozenInput`), the store re-verifies that the Session's current catalog model digest still matches the admitted `model_config_digest` (failing closed with `409 model_config_unavailable` if the model switched mid-admission or the flag was disabled) and returns `modelResolution: "catalog"` with optional `modelSelection`.
- **Hosted Harness catalog resolution**:
  - When `FrozenInput.modelResolution === 'catalog'`, the Hosted Harness skips `POST /model-config` and resolves the Session's model from host settings (`loadHostedSettings`, `resolveHostedCatalogModelConfiguration`, `loadCliConfig`, `applyHostedModelPin`, and `prepareHostedCatalogContextWindow`) using the same rules as main Hosted Harness turns (including `qwen-route:m1:` disambiguated model IDs).
  - API-key providers (`USE_OPENAI`, `USE_OPENAI_RESPONSES`, `USE_ANTHROPIC`, `USE_GEMINI`) run through the existing single-attempt `generateManagedSideQuery`.
  - Cached account providers (`QWEN_OAUTH`, `QWEN_SUBSCRIPTION`) run with `requireCachedCredentials: true` (never prompting interactive login) through a single-attempt streaming call sharing `collectManagedSideQueryStream` and the same 512 KiB output cap, always shutting down the temporary config in `finally`.

## Acceptance

- Multi-tenant default (`side-queries-catalog-models-enabled=false`): catalog/default Sessions remain rejected (`409 explicit_model_config_required`, `capabilities.sideQueries=false`).
- Catalog/default enabled (`side-queries-catalog-models-enabled=true`): `context()` reports available, `admit()` persists a canonical `sha256:` digest, `reusableRecap` reuses on same model and invalidates on model switch, `frozen()` returns `modelResolution: "catalog"` + `modelSelection` and fails closed on mid-flight model change.
- Hosted Harness `hosted-side-query`: skips `/model-config` when `modelResolution === 'catalog'`, rejects unknown `modelResolution`, resolves catalog/default API-key and cached-OAuth models cleanly, and keeps explicit `model-config` sessions unchanged.
- `managed-local` Spring profile and `managedLocalJavaEnvironment()` enable both flags; configuration reference docs pass `--check`.
