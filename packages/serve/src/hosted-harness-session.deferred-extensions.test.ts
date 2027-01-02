/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  app,
  headers,
  state,
  store,
} from './hosted-harness-session.test-helper.js';
import {
  useToolApprovals,
  waitFor,
} from './hosted-harness-session-approvals.test-helper.js';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import supertest from 'supertest';
import { create as createTar } from 'tar';
import { describe, expect, it, vi } from 'vitest';
import { compileManagedExtensionPackage } from '@qwen-code/qwen-code-core/extension/managed-package.js';
import { prepareManagedPackageImport } from '@qwen-code/qwen-code-core/extension/managed-package-import.js';
import {
  HostedWorkspaceBroker,
  HostedWorkspaceBrokerRejection,
} from './hosted-workspace-broker.js';
import { MANAGED_EXTENSION_DEVELOPER_CAPABILITY_DIGEST } from './managed-extension-profile.js';
import { ManagedExtensionRuntime } from './managed-extension-runtime.js';

// The fixture replaces this method, and the test needs the real one.
const { acquire } = HostedWorkspaceBroker.prototype;

/** A Worker with the real package runtime, and one Skill package on it. */
async function worker() {
  const source = path.join(state.root, 'package');
  await mkdir(path.join(source, 'skills', 'review'), { recursive: true });
  await writeFile(
    path.join(source, 'qwen-extension.json'),
    JSON.stringify({ name: 'review', version: '1.0.0' }),
  );
  await writeFile(
    path.join(source, 'skills', 'review', 'SKILL.md'),
    '---\nname: review\ndescription: Review changes\n---\nReview them.',
  );
  const archive = path.join(state.root, 'package.tar.gz');
  await createTar({ cwd: source, file: archive, gzip: true }, [
    'qwen-extension.json',
    'skills',
  ]);
  const target = { platform: 'linux', arch: 'any' } as const;
  const prepared = await prepareManagedPackageImport(
    archive,
    {
      sourceKind: 'extension',
      sourceDigest: createHash('sha256')
        .update(await readFile(archive))
        .digest('hex'),
      target,
      compilerVersion: 1,
    },
    { destination: path.join(state.root, 'compiled') },
  );
  const runtime = new ManagedExtensionRuntime({
    executionMode: 'developer-process-group',
    directory: path.join(state.root, 'runtime'),
    admitted: async () => true,
    idle: () => true,
    compile: async (root) =>
      (await compileManagedExtensionPackage(root, { target })).contributions,
    drain: async () => undefined,
    install: async () => undefined,
  });
  await runtime.cache.upload(
    prepared.packageDigest,
    createReadStream(prepared.archivePath),
  );
  vi.mocked(HostedWorkspaceBroker.prototype.acquire).mockImplementation(
    acquire,
  );
  const requests: string[] = [];
  const control = { before: async (): Promise<void> => undefined };
  vi.spyOn(
    HostedWorkspaceBroker.prototype,
    'capabilityDigest',
    'get',
  ).mockReturnValue(MANAGED_EXTENSION_DEVELOPER_CAPABILITY_DIGEST);
  vi.spyOn(HostedWorkspaceBroker.prototype, 'warm').mockImplementation(
    async function (this: HostedWorkspaceBroker) {
      this.runtime = {
        bindingId: 'binding',
        generation: '1',
        workspaceGeneration: '1',
      };
      this.provisionerKind = 'external-workspace';
    },
  );
  vi.spyOn(
    HostedWorkspaceBroker.prototype,
    'extensionControl',
  ).mockImplementation(async function (this: HostedWorkspaceBroker, operation) {
    const { sessionId } = this['key'];
    requests.push(operation.kind);
    await control.before();
    this.provisionerKind = 'external-workspace';
    switch (operation.kind) {
      case 'extension-status':
        return {
          ...(await runtime.operationStatus(sessionId, operation.operationId)),
        };
      case 'extension-prepare':
        return {
          ...(await runtime.prepare(sessionId, operation.command, operation)),
        };
      case 'extension-activate':
        return {
          ...(await runtime.activate(sessionId, operation.operationId)),
        };
      default:
        throw new Error(`Unexpected extension operation: ${operation.kind}`);
    }
  });
  vi.spyOn(
    HostedWorkspaceBroker.prototype as unknown as {
      request(path: string): Promise<Record<string, unknown>>;
    },
    'request',
  ).mockImplementation(async (route) => {
    requests.push(route);
    throw new HostedWorkspaceBrokerRejection(409, 'workspace_unavailable');
  });
  return { requests, control, packageDigest: prepared.packageDigest };
}

describe('Hosted Session whose packages load in the background', () => {
  useToolApprovals();

  it('answers the first prompt before the Worker does, and holds back its tools', async () => {
    const { requests, control, packageDigest } = await worker();
    const server = await app(true);
    const create = async () => {
      const sessionId = randomUUID();
      const created = await headers(supertest(server).post('/session'))
        .send({
          sessionId,
          sessionScope: 'thread',
          managedSessionStore: store(),
          toolProfile: 'hosted-workspace-shell/1',
          initialSelection: {
            operationId: randomUUID(),
            actorKey: 'a'.repeat(64),
            expectedRevision: 0,
            extensions: [
              { extensionId: 'sample', packageRevision: 1, packageDigest },
            ],
          },
        })
        .expect(200);
      const authorize = (request: supertest.Test) =>
        headers(request).set('X-Qwen-Client-Id', created.body.clientId);
      const send = (text: string) => {
        const prompt = [{ type: 'text', text }];
        return authorize(supertest(server).post(`/session/${sessionId}/prompt`))
          .send({
            promptId: randomUUID(),
            prompt,
            payloadDigest: `sha256:${createHash('sha256').update(JSON.stringify(prompt)).digest('hex')}`,
          })
          .expect(202);
      };
      const settled = () =>
        waitFor(async () => {
          const status = await authorize(
            supertest(server).get(`/session/${sessionId}/status`),
          ).expect(200);
          expect(status.body).toMatchObject({
            hasActivePrompt: false,
            recoveryBlocked: false,
          });
        });
      return { send, settled };
    };
    await create();
    expect(requests.splice(0)).toEqual([
      'extension-prepare',
      'extension-activate',
    ]);

    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    control.before = () => held;
    const session = await create();
    state.model.mockImplementationOnce(async ({ skills }) => {
      expect(skills?.invocations('/review:review')).toEqual(['review:review']);
      return { text: 'Hello', model: 'test-model' };
    });
    await session.send('Hello');
    await session.settled();
    await expect(state.model.mock.results[0]!.value).resolves.toMatchObject({
      text: 'Hello',
    });
    expect(requests.splice(0)).toEqual(['extension-prepare']);

    state.model.mockImplementationOnce(async ({ signal, toolTurn }) => {
      const args = { command: 'pwd', is_background: false };
      const call = {
        name: 'run_shell_command',
        args,
        callId: 'call',
        prompt_id: 'prompt',
        isClientInitiated: false,
      };
      await toolTurn!.execute(
        [call],
        [{ functionCall: { name: call.name, id: call.callId, args } }],
        'test-model',
        signal,
      );
      return { text: 'unreachable', model: 'test-model' };
    });
    await session.send('Run a command');
    await waitFor(async () => expect(state.model).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toEqual([]);
    answer();
    // This Worker then refuses the command itself. The Turn fails, and the
    // Session takes the next prompt.
    await session.settled();
    await expect(state.model.mock.results[1]!.value).rejects.toMatchObject({
      code: 'workspace_unavailable',
    });
    expect(requests.slice(0, 2)).toEqual([
      'extension-activate',
      '/tool-sessions:acquire',
    ]);
  });
});
