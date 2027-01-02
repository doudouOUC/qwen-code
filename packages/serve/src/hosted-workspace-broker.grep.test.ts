/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { createServer, type Server } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import {
  HostedWorkspaceBroker,
  HostedWorkspaceBrokerRejection,
} from './hosted-workspace-broker.js';
import { WORKSPACE_CAPABILITY_DIGEST } from './managed-workspace-activation.js';

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
  }
});

async function fixture(
  handler: (
    path: string,
    body: Record<string, unknown>,
  ) => { status?: number; body: Record<string, unknown> },
) {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const parsed = JSON.parse(
        Buffer.concat(chunks).toString('utf8') || '{}',
      ) as Record<string, unknown>;
      const reply = handler(req.url ?? '', parsed);
      res.writeHead(reply.status ?? 200, {
        'content-type': 'application/json',
      });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  return new HostedWorkspaceBroker(
    { baseUrl: `http://127.0.0.1:${address.port}`, token: 'test' },
    { tenantId: 'tenant', workspaceId: 'workspace', sessionId: 'session' },
    'turn',
  );
}

const capabilityScope = {
  tenantId: 'tenant',
  workspaceId: 'workspace',
  workspaceGeneration: '1',
  capabilityDigest: WORKSPACE_CAPABILITY_DIGEST,
  isolationClass: 'session',
};

it('refreshes grepSupported per external turn, ignores non-booleans, and preserves it across acquire', async () => {
  const replies: Array<Record<string, unknown>> = [
    { protocolVersion: 1, harnessSessionId: 'session', scope: capabilityScope },
    {
      protocolVersion: 1,
      harnessSessionId: 'session',
      scope: capabilityScope,
      grepSupported: 'true',
    },
    {
      protocolVersion: 1,
      harnessSessionId: 'session',
      scope: capabilityScope,
      grepSupported: true,
    },
    {
      protocolVersion: 1,
      harnessSessionId: 'session',
      scope: capabilityScope,
      grepSupported: false,
    },
  ];
  let capabilityCalls = 0;
  const broker = await fixture((url) => {
    if (url === '/internal/runtime-broker/v1/runtimes:capabilities') {
      const body = replies[capabilityCalls++]!;
      return { body };
    }
    if (url === '/internal/runtime-broker/v1/tool-sessions:acquire') {
      return {
        body: {
          protocolVersion: 1,
          harnessSessionId: 'session',
          runtimeSessionId: 'turn',
          acquired: true,
          scope: capabilityScope,
          runtime: { bindingId: 'binding-1', generation: '1' },
        },
      };
    }
    throw new Error(`Unexpected path: ${url}`);
  });

  expect(broker.grepSupported).toBe(false);
  expect(await broker.resolveExternalGrepSupported()).toBe(false);
  expect(await broker.resolveExternalGrepSupported()).toBe(false);
  expect(await broker.resolveExternalGrepSupported()).toBe(true);
  expect(broker.grepSupported).toBe(true);

  await broker.acquire();
  expect(broker.grepSupported).toBe(true);

  expect(await broker.resolveExternalGrepSupported()).toBe(false);
  expect(broker.grepSupported).toBe(false);
  expect(capabilityCalls).toBe(4);
});

it('degrades to grepSupported=false on HTTP 404 and rethrows non-404 broker errors', async () => {
  let step = 0;
  const broker = await fixture(() => {
    step += 1;
    if (step === 1) {
      return {
        body: {
          protocolVersion: 1,
          harnessSessionId: 'session',
          scope: capabilityScope,
          grepSupported: true,
        },
      };
    }
    if (step === 2) {
      return {
        status: 404,
        body: { code: 'not_found', error: 'capabilities route missing' },
      };
    }
    return {
      status: 500,
      body: { code: 'internal_error', error: 'broker failed' },
    };
  });

  expect(await broker.resolveExternalGrepSupported()).toBe(true);
  expect(await broker.resolveExternalGrepSupported()).toBe(false);
  expect(broker.grepSupported).toBe(false);
  await expect(broker.resolveExternalGrepSupported()).rejects.toBeInstanceOf(
    HostedWorkspaceBrokerRejection,
  );
});
