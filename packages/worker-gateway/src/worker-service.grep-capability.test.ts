/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HttpJavaWorkspaceClient,
  type JavaWorkspaceRegistrationClient,
  type UpdateExternalStorageCapabilitiesInput,
} from './java-workspace-client.js';
import type { RelayCoordinator } from './relay-coordinator.js';
import { SqliteGatewayStore } from './store.js';
import { WorkerService } from './worker-service.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
    string,
    unknown
  >;
}

describe('worker-gateway grepSupported capability sync', () => {
  it('forwards grepSupported on storage:update-capabilities only when defined and omits it from registration', async () => {
    const received: Array<{
      url: string;
      body: Record<string, unknown>;
    }> = [];
    const server = createServer(async (req, res) => {
      received.push({
        url: req.url ?? '',
        body: await readJsonBody(req),
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ updated: true }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    );
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('missing port');

    const client = new HttpJavaWorkspaceClient({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      operatorAuth: { token: 'op-token' },
    });

    await client.registerExternalStorage({
      tenantId: 'tenant-1',
      providerId: 'worker-gateway',
      physicalKey: 'pk-1',
      registrationRevision: 1,
      tenantWorkspaceId: 'ws-1',
      aliasPath: '/aliases/ws-1',
      mountRoot: '/Users/alice/repo',
      isolationClass: 'session',
      privateOwnerActorId: 'actor-alice',
      ownerSelfRecovery: true,
      idempotencyKey: 'idem-1',
      requestId: 'req-1',
    });

    await client.updateExternalStorageCapabilities({
      tenantId: 'tenant-1',
      providerId: 'worker-gateway',
      tenantWorkspaceId: 'ws-1',
      foregroundShellSupported: false,
      requestId: 'req-2',
    });

    await client.updateExternalStorageCapabilities({
      tenantId: 'tenant-1',
      providerId: 'worker-gateway',
      tenantWorkspaceId: 'ws-1',
      foregroundShellSupported: true,
      grepSupported: true,
      requestId: 'req-3',
    });

    await client.updateExternalStorageCapabilities({
      tenantId: 'tenant-1',
      providerId: 'worker-gateway',
      tenantWorkspaceId: 'ws-1',
      foregroundShellSupported: false,
      grepSupported: false,
      requestId: 'req-4',
    });

    expect(received).toHaveLength(4);
    const registerAlias = received[0]!.body['alias'] as Record<string, unknown>;
    expect('grepSupported' in registerAlias).toBe(false);
    expect('grepSupported' in received[1]!.body).toBe(false);
    expect(received[2]!.body).toMatchObject({
      foregroundShellSupported: true,
      grepSupported: true,
    });
    expect(received[3]!.body).toMatchObject({
      foregroundShellSupported: false,
      grepSupported: false,
    });
  });

  it('reconciles grepSupported across initial bind, upgrade, and downgrade even when fg-shell/1 is unchanged', async () => {
    const store = new SqliteGatewayStore(':memory:');
    cleanups.push(() => store.close());
    const relay = {
      send: async (
        _tenantId: string,
        _nodeId: string,
        req: { body: string },
      ) => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          allowed: true,
          canonicalRoot: String(JSON.parse(req.body)['path']),
          markerId: 'marker-1',
        }),
      }),
    } as unknown as RelayCoordinator;

    const updates: UpdateExternalStorageCapabilitiesInput[] = [];
    const javaClient: JavaWorkspaceRegistrationClient = {
      registerExternalStorage: async () => ({}),
      materializeExternalWorkspace: async () => ({}),
      updateExternalStorageCapabilities: async (input) => {
        updates.push(input);
        return { updated: true };
      },
    };

    const service = new WorkerService({
      store,
      relay,
      hasActiveStream: () => true,
      javaClient,
      providerId: 'worker-gateway',
    });

    const token = service.createEnrollmentToken(
      'tenant-1',
      'actor-alice',
      'Dev Mac',
    );
    const enrolled = service.enrollWithToken({
      enrollmentToken: token.enrollmentToken,
      platform: 'darwin',
    });
    const auth = service.authenticateBearerToken(enrolled.deviceToken)!;

    // 1. Old worker without files/grep/1 (files-only mode).
    service.recordHeartbeat(auth, {
      connectionId: 'c1',
      capabilities: ['files/1', 'files/list-dir/1', 'workspace/git/1'],
      allowedRoots: ['/Users/alice/repo'],
    });
    await service.registerWorkspace({
      tenantId: 'tenant-1',
      actorId: 'actor-alice',
      nodeId: enrolled.nodeId,
      path: '/Users/alice/repo',
      displayName: 'Repo',
      isolationClass: 'session',
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      foregroundShellSupported: false,
      grepSupported: false,
    });

    // 2. Unchanged heartbeat does not re-sync.
    service.recordHeartbeat(auth, {
      connectionId: 'c1',
      capabilities: ['files/1', 'files/list-dir/1', 'workspace/git/1'],
      allowedRoots: ['/Users/alice/repo'],
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(updates).toHaveLength(1);

    // 3. Worker upgrades and advertises files/grep/1 while fg-shell/1 stays false.
    service.recordHeartbeat(auth, {
      connectionId: 'c2',
      capabilities: [
        'files/1',
        'files/list-dir/1',
        'workspace/git/1',
        'files/grep/1',
      ],
      allowedRoots: ['/Users/alice/repo'],
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({
      foregroundShellSupported: false,
      grepSupported: true,
    });

    // 4. Worker downgrades and drops files/grep/1 while fg-shell/1 stays false.
    service.recordHeartbeat(auth, {
      connectionId: 'c3',
      capabilities: ['files/1', 'files/list-dir/1', 'workspace/git/1'],
      allowedRoots: ['/Users/alice/repo'],
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(updates).toHaveLength(3);
    expect(updates[2]).toMatchObject({
      foregroundShellSupported: false,
      grepSupported: false,
    });
  });

  it('projects grepSupported in standalone mode when Serve does not own Java capability sync', async () => {
    const store = new SqliteGatewayStore(':memory:');
    cleanups.push(() => store.close());
    const relay = {
      send: async (
        _tenantId: string,
        _nodeId: string,
        req: { body: string },
      ) => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          allowed: true,
          canonicalRoot: String(JSON.parse(req.body)['path']),
          markerId: 'marker-1',
        }),
      }),
    } as unknown as RelayCoordinator;

    const standalone = new WorkerService({
      store,
      relay,
      hasActiveStream: () => true,
      providerId: 'worker-gateway',
    });
    const token = standalone.createEnrollmentToken(
      'tenant-1',
      'actor-alice',
      'Standalone Mac',
    );
    const enrolled = standalone.enrollWithToken({
      enrollmentToken: token.enrollmentToken,
      platform: 'darwin',
    });
    const auth = standalone.authenticateBearerToken(enrolled.deviceToken)!;

    standalone.recordHeartbeat(auth, {
      connectionId: 'c1',
      capabilities: ['files/1'],
      allowedRoots: ['/demo'],
    });
    const bound = await standalone.registerWorkspace({
      tenantId: 'tenant-1',
      actorId: 'actor-alice',
      nodeId: enrolled.nodeId,
      path: '/demo',
      isolationClass: 'session',
    });
    expect(bound.grepSupported).toBe(false);

    standalone.recordHeartbeat(auth, {
      connectionId: 'c2',
      capabilities: ['files/1', 'files/grep/1'],
      allowedRoots: ['/demo'],
    });
    expect(
      standalone.listWorkspaces('tenant-1', 'actor-alice')[0]?.grepSupported,
    ).toBe(true);
  });
});
