/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import supertest from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthType } from '@qwen-code/qwen-code-core/core/contentGenerator.js';
import type { ContentGeneratorConfig } from '@qwen-code/qwen-code-core/core/contentGenerator.js';
import type { GenerateContentParameters } from '@google/genai';
import type { ManagedSideQueryError } from '@qwen-code/qwen-code-core/managed-runtime/managed-side-query.js';
import {
  createHostedHarnessContract,
  installHostedHarnessContractMiddleware,
} from './hosted-harness-contract.js';
import { registerHostedSideQueryRoutes } from './hosted-side-query.js';
import { resolveHostedSideQueryCatalogModel } from './hosted-side-query-catalog-model.js';

const BOOT = '22222222-2222-4222-8222-222222222222';
const DIGEST = `sha256:${'b'.repeat(64)}`;

afterEach(() => {
  vi.restoreAllMocks();
});

function createCatalogHarnessFixture(options: {
  modelResolution?: string;
  modelSelection?: unknown;
  useCustomCatalogGenerate?: boolean;
}) {
  const app = express();
  app.use(express.json());
  const contract = createHostedHarnessContract(DIGEST, BOOT, [], 'instance');
  installHostedHarnessContractMiddleware(app, contract);
  let operations = 0;
  const calls: string[] = [];
  const updates: Array<Record<string, unknown>> = [];
  const claim = {
    instanceId: 'instance',
    bootId: BOOT,
    generation: 1,
    token: 'private-claim-token',
  };
  const deadlineAt = Date.now() + 300_000;
  const dispose = vi.fn(async () => {});
  const catalogGenerate = vi.fn(
    async (
      _request: GenerateContentParameters,
      _signal: AbortSignal,
      onProgress?: (text: string) => void,
    ) => {
      onProgress?.('oauth partial');
      return { outcome: 'success', text: 'oauth final answer' };
    },
  );
  const resolveCatalogModel = vi.fn(async () => ({
    model: {
      authType: options.useCustomCatalogGenerate
        ? AuthType.QWEN_OAUTH
        : AuthType.USE_OPENAI,
      model: 'qwen3-coder-plus',
      apiKey: options.useCustomCatalogGenerate ? undefined : 'sk-local',
      baseUrl: options.useCustomCatalogGenerate
        ? undefined
        : 'https://local.example/v1',
    } as ContentGeneratorConfig,
    ...(options.useCustomCatalogGenerate ? { generate: catalogGenerate } : {}),
    dispose,
  }));
  const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname.split('/').at(-1)!;
    calls.push(path);
    const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
    let result: unknown = {};
    if (path === 'input') {
      result = {
        queryId: 'q-catalog',
        tenantId: 'tenant',
        sessionId: 'session',
        workspaceId: 'workspace',
        kind: 'btw',
        question: 'what changed?',
        privateHistory: [],
        processingVersion: 'side-query/1',
        modelConfigDigest: DIGEST,
        modelResolution: options.modelResolution ?? 'catalog',
        modelSelection: options.modelSelection ?? null,
        deadlineAt,
        source: {
          journalRevision: 0,
          committedSequence: 0,
          lastCommitDigest: null,
          completedTurnSequence: 0,
        },
      };
    } else if (path === 'running') {
      result = { started: true };
    } else if (path === 'heartbeat') {
      result = { active: true };
    } else if (path === 'result') {
      updates.push(parsed['update'] as Record<string, unknown>);
    }
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const generate = options.useCustomCatalogGenerate
    ? undefined
    : vi.fn(async () => ({ outcome: 'success', text: 'catalog answer' }));

  registerHostedSideQueryRoutes(
    app,
    contract,
    {
      accepting: () => true,
      beginOperation: () => {
        operations++;
        return () => {
          operations--;
        };
      },
    },
    {
      cwd: '/tmp/workspace',
      fetchFn,
      resolveCatalogModel,
      ...(generate ? { generate } : {}),
    },
  );

  const submit = () =>
    supertest(app)
      .post('/side-queries')
      .set('X-Qwen-Harness-Protocol-Version', '1')
      .set('X-Qwen-Harness-Boot-Id', BOOT)
      .send({
        queryId: 'q-catalog',
        sessionId: 'session',
        claim,
        modelConfigDigest: DIGEST,
        deadlineAt,
        store: {
          baseUrl:
            'http://127.0.0.1:8080/internal/managed-session-store/v1/sessions/session/side-queries/q-catalog',
          token: 'harness-token',
          tenantId: 'tenant',
        },
      });

  return {
    submit,
    calls,
    updates,
    resolveCatalogModel,
    catalogGenerate,
    dispose,
    generate,
    waitDone: () => vi.waitFor(() => expect(operations).toBe(0)),
  };
}

describe('Hosted side-queries catalog/default model resolution', () => {
  it('skips /model-config, resolves catalog model with selection, and disposes resources', async () => {
    const selection = { modelId: 'qwen3-coder-plus', revision: 2 };
    const f = createCatalogHarnessFixture({ modelSelection: selection });
    expect((await f.submit()).status).toBe(202);
    await f.waitDone();

    expect(f.calls).not.toContain('model-config');
    expect(f.calls).toContain('input');
    expect(f.calls).toContain('running');
    expect(f.resolveCatalogModel).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/tmp/workspace',
        sessionId: 'session',
        queryId: 'q-catalog',
        rawModelSelection: selection,
      }),
    );
    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.updates.at(-1)).toMatchObject({
      status: 'completed',
      outcome: 'success',
      text: 'catalog answer',
    });
  });

  it('uses catalogGenerate for cached account auth types and disposes on completion', async () => {
    const f = createCatalogHarnessFixture({ useCustomCatalogGenerate: true });
    expect((await f.submit()).status).toBe(202);
    await f.waitDone();

    expect(f.calls).not.toContain('model-config');
    expect(f.catalogGenerate).toHaveBeenCalledTimes(1);
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.updates.at(-1)).toMatchObject({
      status: 'completed',
      outcome: 'success',
      text: 'oauth final answer',
    });
  });

  it('rejects unknown modelResolution values fail-closed', async () => {
    const f = createCatalogHarnessFixture({ modelResolution: 'ambient' });
    expect((await f.submit()).status).toBe(202);
    await f.waitDone();

    expect(f.calls).not.toContain('model-config');
    expect(f.resolveCatalogModel).not.toHaveBeenCalled();
    expect(f.updates.at(-1)).toMatchObject({
      status: 'failed',
      outcome: 'invalid_frozen_input',
      errorCode: 'invalid_frozen_input',
    });
  });

  it('rejects malformed modelSelection in resolveHostedSideQueryCatalogModel', async () => {
    await expect(
      resolveHostedSideQueryCatalogModel({
        cwd: process.cwd(),
        sessionId: 'session',
        queryId: 'query',
        rawModelSelection: { modelId: '', revision: 0 },
        timeoutMs: 10_000,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      name: 'ManagedSideQueryError',
      code: 'invalid_frozen_input',
    } satisfies Partial<ManagedSideQueryError>);
  });
});
