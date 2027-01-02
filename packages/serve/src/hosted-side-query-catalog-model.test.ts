/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuthType,
  type ContentGeneratorConfig,
} from '@qwen-code/qwen-code-core/core/contentGenerator.js';

const { loadHostedSettingsMock, loadCliConfigMock } = vi.hoisted(() => ({
  loadHostedSettingsMock: vi.fn(),
  loadCliConfigMock: vi.fn(),
}));

vi.mock('./hosted-settings-cache.js', () => ({
  loadHostedSettings: loadHostedSettingsMock,
}));

vi.mock('./support/config/config.js', () => ({
  loadCliConfig: loadCliConfigMock,
}));

vi.mock('./support/config/hook-approvals.js', () => ({
  getSeparatedHookSettings: () => undefined,
}));

import { resolveHostedSideQueryCatalogModel } from './hosted-side-query-catalog-model.js';

function createMockConfig(options: {
  authType: AuthType;
  model: string;
  defaultWindow: number;
  apiKey?: string;
  baseUrl?: string;
  explicitSource?: { kind: string; detail?: string };
}) {
  const sources: Record<string, { kind: string; detail?: string }> =
    options.explicitSource ? { contextWindowSize: options.explicitSource } : {};
  let activeConfig: ContentGeneratorConfig | undefined = undefined;
  const generationConfig: ContentGeneratorConfig = {
    authType: options.authType,
    model: options.model,
    contextWindowSize: options.defaultWindow,
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
  };

  return {
    getAllConfiguredModels: () => [
      {
        id: options.model,
        authType: options.authType,
        name: options.model,
      },
    ],
    switchModel: vi.fn(async () => {}),
    getModelsConfig: () => ({
      getGenerationConfig: () => generationConfig,
      getCurrentAuthType: () => options.authType,
    }),
    getAuthType: () => options.authType,
    getModel: () => options.model,
    getContentGeneratorConfig: () => activeConfig,
    getContentGeneratorConfigSources: () => sources,
    initialize: vi.fn(async () => {}),
    refreshAuth: vi.fn(async () => {
      // Simulate real refreshAuth creating the active ContentGeneratorConfig with model defaults.
      activeConfig = {
        authType: options.authType,
        model: options.model,
        contextWindowSize: options.defaultWindow,
      };
    }),
    getContentGenerator: () => ({
      generateContentStream: vi.fn(),
    }),
    shutdown: vi.fn(async () => {}),
  };
}

describe('resolveHostedSideQueryCatalogModel contextWindowSize propagation', () => {
  beforeEach(() => {
    loadHostedSettingsMock.mockReset();
    loadCliConfigMock.mockReset();
  });

  it('applies selection.contextWindowSize smaller than model default on the API-key path', async () => {
    loadHostedSettingsMock.mockReturnValue({ merged: {} });
    const mockConfig = createMockConfig({
      authType: AuthType.USE_OPENAI,
      model: 'qwen3-coder-plus',
      defaultWindow: 131_072,
      apiKey: 'sk-local',
      baseUrl: 'https://api.example/v1',
    });
    loadCliConfigMock.mockResolvedValue(mockConfig);

    const resolved = await resolveHostedSideQueryCatalogModel({
      cwd: '/tmp/workspace',
      sessionId: 'session',
      queryId: 'query',
      rawModelSelection: {
        modelId: 'qwen3-coder-plus',
        revision: 1,
        contextWindowSize: 32_768,
      },
      timeoutMs: 10_000,
      signal: new AbortController().signal,
    });

    expect(resolved.model.contextWindowSize).toBe(32_768);
    expect(mockConfig.shutdown).toHaveBeenCalledTimes(1);
  });

  it('clamps selection.contextWindowSize to explicit settings contextWindowSize on the API-key path', async () => {
    loadHostedSettingsMock.mockReturnValue({
      merged: {
        model: {
          generationConfig: {
            contextWindowSize: 16_384,
          },
        },
      },
    });
    const mockConfig = createMockConfig({
      authType: AuthType.USE_OPENAI,
      model: 'qwen3-coder-plus',
      defaultWindow: 131_072,
      apiKey: 'sk-local',
      baseUrl: 'https://api.example/v1',
    });
    loadCliConfigMock.mockResolvedValue(mockConfig);

    const resolved = await resolveHostedSideQueryCatalogModel({
      cwd: '/tmp/workspace',
      sessionId: 'session',
      queryId: 'query',
      rawModelSelection: {
        modelId: 'qwen3-coder-plus',
        revision: 1,
        contextWindowSize: 65_536,
      },
      timeoutMs: 10_000,
      signal: new AbortController().signal,
    });

    expect(resolved.model.contextWindowSize).toBe(16_384);
  });

  it('re-applies selection.contextWindowSize and explicit settings clamp after refreshAuth on the account-auth path', async () => {
    loadHostedSettingsMock.mockReturnValue({
      merged: {
        model: {
          generationConfig: {
            contextWindowSize: 24_576,
          },
        },
      },
    });
    const mockConfig = createMockConfig({
      authType: AuthType.QWEN_OAUTH,
      model: 'qwen3-coder-plus',
      defaultWindow: 131_072,
    });
    loadCliConfigMock.mockResolvedValue(mockConfig);

    const resolved = await resolveHostedSideQueryCatalogModel({
      cwd: '/tmp/workspace',
      sessionId: 'session',
      queryId: 'query',
      rawModelSelection: {
        modelId: 'qwen3-coder-plus',
        revision: 1,
        contextWindowSize: 32_768,
      },
      timeoutMs: 10_000,
      signal: new AbortController().signal,
    });

    expect(mockConfig.refreshAuth).toHaveBeenCalledWith(
      AuthType.QWEN_OAUTH,
      true,
    );
    expect(mockConfig.getContentGeneratorConfig()?.contextWindowSize).toBe(
      24_576,
    );
    expect(resolved.model.contextWindowSize).toBe(24_576);
    await resolved.dispose?.();
    expect(mockConfig.shutdown).toHaveBeenCalledTimes(1);
  });
});
