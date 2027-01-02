/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import type { GenerateContentParameters } from '@google/genai';
import {
  AuthType,
  type ContentGeneratorConfig,
} from '@qwen-code/qwen-code-core/core/contentGenerator.js';
import { ManagedSideQueryError } from '@qwen-code/qwen-code-core/managed-runtime/managed-side-query.js';
import {
  collectManagedSideQueryStream,
  type ManagedSideQueryResult,
} from '@qwen-code/qwen-code-core/managed-runtime/managed-side-query-model.js';
import { loadCliConfig, type CliArgs } from './support/config/config.js';
import { getSeparatedHookSettings } from './support/config/hook-approvals.js';
import { loadHostedSettings } from './hosted-settings-cache.js';
import {
  applyHostedCatalogContextWindow,
  applyHostedModelPin,
  prepareHostedCatalogContextWindow,
  readExplicitSettingsContextWindow,
  resolveHostedCatalogModelConfiguration,
} from './hosted-harness-model.js';
import {
  parseHostedModelSelection,
  type HostedModelSelection,
} from './hosted-model-selection.js';

const DEFAULT_BASE_URLS: Partial<Record<AuthType, string>> = {
  [AuthType.USE_GEMINI]: 'https://generativelanguage.googleapis.com',
  [AuthType.USE_ANTHROPIC]: 'https://api.anthropic.com',
  [AuthType.USE_OPENAI]: 'https://api.openai.com/v1',
  [AuthType.USE_OPENAI_RESPONSES]: 'https://api.openai.com/v1',
};

const ACCOUNT_AUTH_TYPES = new Set<AuthType>([
  AuthType.QWEN_OAUTH,
  AuthType.QWEN_SUBSCRIPTION,
]);

export interface ResolvedSideQueryCatalogModel {
  model: ContentGeneratorConfig;
  generate?: (
    request: GenerateContentParameters,
    signal: AbortSignal,
    onProgress?: (text: string) => void,
  ) => Promise<ManagedSideQueryResult>;
  dispose?: () => Promise<void>;
}

async function shutdownConfig(
  config: Awaited<ReturnType<typeof loadCliConfig>>,
): Promise<void> {
  try {
    await config.shutdown({
      shutdownTelemetry: false,
      strictResourceCleanup: true,
    });
  } catch {
    // Best-effort cleanup for a short-lived side-query config.
  }
}

function finalizeDirectModelConfig(
  raw: ContentGeneratorConfig,
  fallbackModel: string | undefined,
  timeout: number,
): ContentGeneratorConfig {
  const authType = raw.authType;
  const model = raw.model?.trim() || fallbackModel?.trim() || '';
  const baseUrl =
    raw.baseUrl?.trim() || (authType ? DEFAULT_BASE_URLS[authType] : undefined);
  if (!authType || !model || !raw.apiKey?.trim() || !baseUrl) {
    throw new ManagedSideQueryError('model_config_unavailable');
  }
  return {
    ...raw,
    authType,
    model,
    apiKey: raw.apiKey,
    baseUrl,
    timeout,
  };
}

/**
 * Resolves a catalog or host-default model for a side-query when the Session
 * has no immutable explicit `model_config`. Mirrors main Hosted Harness model
 * selection (host settings, gateway catalog, `qwen-route:m1:` disambiguation,
 * and cached-credentials-only account auth) without running tools or retries.
 */
export async function resolveHostedSideQueryCatalogModel(options: {
  cwd: string;
  sessionId: string;
  queryId: string;
  rawModelSelection: unknown;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<ResolvedSideQueryCatalogModel> {
  let selection: HostedModelSelection | undefined;
  if (
    options.rawModelSelection !== undefined &&
    options.rawModelSelection !== null
  ) {
    try {
      selection = parseHostedModelSelection(options.rawModelSelection);
    } catch {
      throw new ManagedSideQueryError('invalid_frozen_input');
    }
  }

  const settings = loadHostedSettings(options.cwd);
  let gatewayConfig:
    | (ContentGeneratorConfig & { authType: AuthType })
    | undefined;
  try {
    gatewayConfig = resolveHostedCatalogModelConfiguration(
      settings.merged,
      selection,
    );
  } catch {
    throw new ManagedSideQueryError('model_config_unavailable');
  }
  if (gatewayConfig) {
    return {
      model: finalizeDirectModelConfig(
        gatewayConfig,
        selection?.modelId,
        options.timeoutMs,
      ),
    };
  }

  const argv = {
    acp: true,
    safeMode: true,
    chatRecording: false,
    sessionId: options.sessionId,
    sessionIdGenerated: true,
  } as CliArgs;
  const config = await loadCliConfig(
    {
      ...settings.merged,
      model: { ...settings.merged.model, skipStartupContext: true },
    },
    argv,
    options.cwd,
    undefined,
    getSeparatedHookSettings(settings),
    undefined,
    undefined,
    undefined,
    true,
    {
      toolInvocationGuard: () => ({ allowed: false }),
      lspDisabled: true,
      localToolsDisabled: true,
      cacheSafeParamsCaptureDisabled: true,
    },
  );

  try {
    if (selection) {
      await applyHostedModelPin(
        config,
        { id: selection.modelId },
        {
          excludeAccountAuthTypes: Boolean(selection.hostCatalog),
        },
      );
    }
    const effectiveCatalogWindow = prepareHostedCatalogContextWindow(
      config,
      selection?.contextWindowSize,
      readExplicitSettingsContextWindow(settings.merged),
    );
    const generation = config.getModelsConfig().getGenerationConfig();
    const authType =
      config.getModelsConfig().getCurrentAuthType() ??
      config.getAuthType() ??
      generation.authType;
    const modelName =
      config.getModel()?.trim() || generation.model?.trim() || '';
    if (!authType || !modelName) {
      throw new ManagedSideQueryError('model_config_unavailable');
    }

    const baseConfig: ContentGeneratorConfig = {
      ...generation,
      authType,
      model: modelName,
      timeout: options.timeoutMs,
      ...(effectiveCatalogWindow !== undefined
        ? { contextWindowSize: effectiveCatalogWindow }
        : {}),
    };

    if (ACCOUNT_AUTH_TYPES.has(authType)) {
      await config.initialize({
        signal: options.signal,
        skipHooks: true,
        skipMcpDiscovery: true,
        skipSkillManager: true,
        skipFileCheckpointing: true,
        lenientToolWarmup: true,
        skipBuiltinTools: true,
      });
      await config.refreshAuth(authType, true);
      applyHostedCatalogContextWindow(config, effectiveCatalogWindow);
      const generator = config.getContentGenerator();
      const resolvedConfig = config.getContentGeneratorConfig() ?? baseConfig;
      return {
        model: {
          ...resolvedConfig,
          authType,
          model: resolvedConfig.model?.trim() || modelName,
          timeout: options.timeoutMs,
          ...(effectiveCatalogWindow !== undefined
            ? { contextWindowSize: effectiveCatalogWindow }
            : {}),
        },
        generate: async (request, signal, onProgress) => {
          signal.throwIfAborted();
          const stream = await generator.generateContentStream(
            {
              ...request,
              config: {
                ...request.config,
                abortSignal: signal,
              },
            },
            options.queryId,
          );
          return collectManagedSideQueryStream(stream, onProgress);
        },
        dispose: () => shutdownConfig(config),
      };
    }

    const directModel = finalizeDirectModelConfig(
      baseConfig,
      modelName,
      options.timeoutMs,
    );
    await shutdownConfig(config);
    return { model: directModel };
  } catch (error) {
    await shutdownConfig(config);
    if (error instanceof ManagedSideQueryError) throw error;
    throw new ManagedSideQueryError('model_config_unavailable');
  }
}
