/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedExtensionRuntimeControl } from '@qwen-code/qwen-code-core/managed-runtime/managed-extension-package.js';
import { openManagedSession } from '@qwen-code/qwen-code-core/managed-runtime/managed-session-assembly.js';
import { LocalManagedSessionResourceStore } from '@qwen-code/qwen-code-core/managed-runtime/managed-session-resources.js';
import { HostedExtensionSession } from './hosted-extension-session.js';
import { HostedPreparedExtensions } from './hosted-prepared-extensions.js';
import {
  HostedExtensionLoadError,
  HostedWorkspaceBroker,
  HostedWorkspaceBrokerRejection,
} from './hosted-workspace-broker.js';
import {
  extensionHookCatalogId,
  MANAGED_EXTENSION_DEVELOPER_CAPABILITY_DIGEST,
} from './managed-extension-profile.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});

/** One external Worker and the Harness process that talks to it. */
function fixture(answers = new HostedPreparedExtensions()) {
  const worker = {
    bindingId: 'binding',
    generation: '1',
    provisionerKind: 'external-workspace',
    terminated: false,
    hookDigest: 'c'.repeat(64) as string | undefined,
    hookType: 'command',
    skill: 'Review changes.',
    mcpServers: [] as unknown[],
    sessions: new Map<string, { state: string; revision: number }>(),
    /** Runs before each request; throw to fail it, or wait to hold it. */
    before: async (_kind: string): Promise<void> => undefined,
  };
  const requests: string[] = [];
  const runtime = () => ({
    bindingId: worker.bindingId,
    generation: worker.generation,
    workspaceGeneration: '1',
  });
  vi.spyOn(HostedWorkspaceBroker.prototype, 'warm').mockImplementation(
    async function (this: HostedWorkspaceBroker) {
      this.runtime = runtime();
      this.provisionerKind = worker.provisionerKind;
    },
  );
  vi.spyOn(
    HostedWorkspaceBroker.prototype,
    'capabilityDigest',
    'get',
  ).mockReturnValue(MANAGED_EXTENSION_DEVELOPER_CAPABILITY_DIGEST);
  vi.spyOn(
    HostedWorkspaceBroker.prototype,
    'extensionControl',
  ).mockImplementation(async function (
    this: HostedWorkspaceBroker,
    operation: ManagedExtensionRuntimeControl,
  ) {
    requests.push(operation.kind);
    await worker.before(operation.kind);
    if (this['extensionBinding']?.runtimeBindingId !== worker.bindingId)
      throw new HostedWorkspaceBrokerRejection(
        503,
        'runtime_broker_runtime_lost',
        { terminated: true },
      );
    this.runtime = runtime();
    this.provisionerKind = worker.provisionerKind;
    const { operationId } = operation;
    const common = { operationId, executionMode: 'developer-process-group' };
    if (operation.kind === 'extension-prepare') {
      const revision = operation.expectedRevision + 1;
      if (worker.sessions.get(operationId)?.state !== 'active')
        worker.sessions.set(operationId, { state: 'prepared', revision });
      const pin = worker.hookDigest && {
        catalogId: extensionHookCatalogId(this['key'].sessionId),
        catalogRevision: revision,
        definitionDigest: worker.hookDigest,
      };
      return {
        ...common,
        state: 'prepared',
        expectedRevision: operation.expectedRevision,
        revision,
        packages: operation.extensions.map((entry) => ({
          pin: entry,
          assetRoot: `/worker/${operationId}`,
          contributions: {
            skills: [{ name: 'review', body: worker.skill }],
            commands: [],
            agents: [],
            context: [],
            mcpServers: {},
            hooks: worker.hookDigest
              ? {
                  SessionStart: [
                    { hooks: [{ type: worker.hookType, command: 'start.sh' }] },
                  ],
                }
              : {},
            settings: [],
          },
        })),
        mcpServers: worker.mcpServers,
        hookCatalog: pin ?? null,
        ...(pin ? { hookCatalogSnapshot: { ...pin, hooks: [] } } : {}),
      };
    }
    if (operation.kind === 'extension-activate')
      worker.sessions.set(operationId, {
        state: 'active',
        revision: operation.revision,
      });
    return {
      ...common,
      ...(worker.sessions.get(operationId) ?? {
        state: 'outcome_unknown',
        revision: 0,
      }),
    };
  });
  const command = (extensionId = 'sample') => ({
    operationId: randomUUID(),
    actorKey: 'a'.repeat(64),
    expectedRevision: 0,
    extensions: [
      { extensionId, packageRevision: 1, packageDigest: 'b'.repeat(64) },
    ],
  });
  const create = async (
    options: { workspaceId?: string; toolProfile?: string } = {},
  ) => {
    const root = await mkdtemp(path.join(tmpdir(), 'extension-deferred-'));
    const sessionKey = {
      tenantId: 'tenant',
      workspaceId: options.workspaceId ?? 'workspace',
      sessionId: randomUUID(),
    };
    const resources = LocalManagedSessionResourceStore.create({
      runtimeBaseDir: root,
      sessionKey,
    });
    const publish = (kind: string) =>
      resources.publish(kind, Buffer.from('{}'));
    const session = await openManagedSession({
      runtimeBaseDir: root,
      cwd: root,
      transcriptPath: path.join(root, 'transcript.jsonl'),
      sessionId: sessionKey.sessionId,
      sessionKey,
      version: 'test',
      workerId: 'test',
      activationLeaseDurationMs: 60_000,
      create: {
        definitionRef: await publish('managed-definition'),
        rootSnapshotRef: await publish('managed-root'),
        createdBy: 'test',
      },
    });
    cleanups.push(async () => {
      await session.close();
      await rm(root, { recursive: true, force: true });
    });
    const callbacks = {
      validate: vi.fn(),
      drain: vi.fn(async () => undefined),
      enable: vi.fn(async (..._args: unknown[]) => undefined),
      restarted: vi.fn(),
      move: vi.fn((_bundle: unknown, commit: () => Promise<void>) => commit()),
    };
    const open = async (reuse = true) => {
      const manager = new HostedExtensionSession(
        session,
        { baseUrl: 'http://127.0.0.1:1', token: 'fixture-no-traffic' },
        { mcpRevision: 0, mcpServers: [], hookCatalog: null },
        callbacks,
        reuse
          ? { answers, toolProfile: options.toolProfile ?? 'profile' }
          : undefined,
      );
      await manager.open();
      return manager;
    };
    return { session, callbacks, open, manager: await open() };
  };
  /** Requests since the last call. */
  const sent = () => requests.splice(0);
  /** Holds every request of the next loads until `release` is called. */
  const hold = () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    worker.before = () => held;
    return () => {
      worker.before = async () => undefined;
      release();
    };
  };
  return { worker, answers, command, create, sent, hold };
}

const LOAD = ['extension-prepare', 'extension-activate'];

describe('Hosted extension packages that load in the background', () => {
  it('creates the next Session without waiting for the Worker', async () => {
    const context = fixture();
    const first = await context.create();
    await first.manager.bootstrap(context.command());
    expect(context.sent()).toEqual(LOAD);

    const release = context.hold();
    const next = await context.create();
    await next.manager.bootstrap(context.command());
    await vi.waitFor(() =>
      expect(context.sent()).toEqual(['extension-prepare']),
    );
    expect(context.worker.sessions.size).toBe(1);
    const active = await next.manager.active();
    expect(active).toMatchObject({
      configRevision: 1,
      hookCatalog: {
        catalogId: extensionHookCatalogId(
          next.session.authority.sessionHeader.sessionKey.sessionId,
        ),
        definitionDigest: 'c'.repeat(64),
      },
    });
    expect(next.callbacks.enable.mock.calls[0]![3]).toMatchObject(
      active!.hookCatalog!,
    );
    // The first prompt does not wait, but a step that needs the Worker does.
    await next.manager.restoreRuntime(true);
    let loaded = false;
    const gate = next.manager.loaded().then(() => (loaded = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(loaded).toBe(false);
    release();
    await gate;
    expect(context.sent()).toEqual(['extension-activate']);
    expect([...context.worker.sessions.values()]).toEqual([
      { state: 'active', revision: 1 },
      { state: 'active', revision: 1 },
    ]);
  });

  it('marks the saved Worker acknowledgements of a reused answer', async () => {
    const context = fixture();
    const first = await context.create();
    await first.manager.bootstrap(context.command());
    const next = await context.create();
    await next.manager.bootstrap(context.command());
    const acknowledgements = async (session: typeof next.session) => {
      const head = session.authority.domainRecord('config_install')!;
      const record = JSON.parse(
        (await session.resources.read(head.recordRef)).toString('utf8'),
      );
      return Promise.all(
        [...record.stageAckRefs, ...record.enableAckRefs].map(async (ref) => {
          const body = JSON.parse(
            (await session.resources.read(ref)).toString('utf8'),
          );
          return [body.side, body.deferred];
        }),
      );
    };
    expect(await acknowledgements(first.session)).toEqual([
      ['runtime', undefined],
      ['harness', undefined],
      ['runtime', undefined],
      ['harness', undefined],
    ]);
    expect(await acknowledgements(next.session)).toEqual([
      ['runtime', true],
      ['harness', undefined],
      ['runtime', true],
      ['harness', undefined],
    ]);
  });

  it.each<
    [
      string,
      (context: ReturnType<typeof fixture>) => void,
      { workspaceId?: string; toolProfile?: string }?,
    ]
  >([
    ['another Workspace', () => undefined, { workspaceId: 'other' }],
    ['another tool profile', () => undefined, { toolProfile: 'other' }],
    ['a new generation', ({ worker }) => (worker.generation = '2')],
    ['a new Runtime', ({ worker }) => (worker.bindingId = 'replacement')],
  ])('asks the Worker first for %s', async (_name, change, options) => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    context.sent();
    change(context);
    const release = context.hold();
    const next = await context.create(options);
    const created = next.manager.bootstrap(context.command());
    await vi.waitFor(() =>
      expect(context.sent()).toEqual(['extension-prepare']),
    );
    expect(next.manager.activeBundleRef).toBeUndefined();
    release();
    await created;
    expect(context.sent()).toEqual(['extension-activate']);
  });

  it('asks the Worker first for another package selection', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    context.sent();
    await (await context.create()).manager.bootstrap(context.command('other'));
    expect(context.sent()).toEqual(LOAD);
  });

  it.each<[string, (context: ReturnType<typeof fixture>) => void]>([
    [
      'an MCP server',
      ({ worker }) =>
        (worker.mcpServers = [
          {
            serverId: 'sample:docs',
            serverRevision: 1,
            definitionDigest: 'd'.repeat(64),
          },
        ]),
    ],
    ['a prompt Hook', ({ worker }) => (worker.hookType = 'prompt')],
    [
      'a local Runtime',
      ({ worker }) => (worker.provisionerKind = 'local-process'),
    ],
  ])('never reuses an answer with %s', async (_name, change) => {
    const context = fixture();
    change(context);
    for (let session = 0; session < 2; session += 1) {
      await (await context.create()).manager.bootstrap(context.command());
      expect(context.sent()).toEqual(LOAD);
    }
  });

  it('fails only the step that needs the Worker, then loads on the next use', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    context.worker.before = async () => {
      throw new Error('connection refused');
    };
    const next = await context.create();
    await next.manager.bootstrap(context.command());
    await next.manager.settleLoading();
    await expect(next.manager.loaded()).rejects.toThrow(
      HostedExtensionLoadError,
    );
    expect(next.manager.pending).toBe(false);
    context.worker.before = async () => undefined;
    context.sent();
    await next.manager.loaded();
    await next.manager.loaded();
    expect(context.sent()).toEqual(LOAD);
  });

  it('refuses a Worker whose Hooks are not those the Session was created with', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    context.worker.hookDigest = 'd'.repeat(64);
    const stale = await context.create();
    await stale.manager.bootstrap(context.command());
    await expect(stale.manager.loaded()).rejects.toThrow('other Hooks');
    await expect(stale.manager.loaded()).rejects.toThrow('other Hooks');
    context.sent();
    // The next Session starts from the new answer.
    const next = await context.create();
    await next.manager.bootstrap(context.command());
    await next.manager.loaded();
    expect((await next.manager.active())!.hookCatalog).toMatchObject({
      definitionDigest: 'd'.repeat(64),
    });
    expect(context.sent()).toEqual(LOAD);
  });

  it('moves the Session when its Runtime ended before the packages loaded', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    const release = context.hold();
    const next = await context.create();
    await next.manager.bootstrap(context.command());
    context.worker.bindingId = 'replacement';
    release();
    await next.manager.settleLoading();
    context.sent();
    await next.manager.restoreRuntime(true);
    expect(next.callbacks.move).toHaveBeenCalledOnce();
    expect(context.sent()).toEqual([
      'extension-status',
      'extension-status',
      ...LOAD,
    ]);
    await next.manager.loaded();
    expect(context.sent()).toEqual([]);
  });

  it('still moves the Session when a prompt had already repeated a failed load', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    context.worker.before = async (kind) => {
      if (kind === 'extension-prepare') throw new Error('connection refused');
    };
    const next = await context.create();
    await next.manager.bootstrap(context.command());
    await next.manager.settleLoading();
    await next.manager.restoreRuntime(true);
    expect(next.callbacks.move).not.toHaveBeenCalled();
    context.worker.before = async () => undefined;
    context.worker.bindingId = 'replacement';
    await next.manager.restoreRuntime(true);
    expect(next.callbacks.move).toHaveBeenCalledOnce();
  });

  it('loads the packages of a Session whose Harness stopped before the load', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    const release = context.hold();
    const next = await context.create();
    await next.manager.bootstrap(context.command());
    context.worker.before = async () => undefined;
    context.sent();
    const reopened = await next.open();
    await reopened.restoreRuntime(true);
    expect(context.sent()).toEqual(['extension-status', ...LOAD]);
    expect(next.callbacks.restarted).toHaveBeenCalledOnce();
    release();
    await next.manager.settleLoading();
  });

  it('finishes an initial configuration the Worker never heard of', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    const next = await context.create();
    const command = context.command();
    next.callbacks.enable.mockRejectedValueOnce(new Error('Harness stopped'));
    await expect(next.manager.bootstrap(command)).rejects.toThrow(
      'Harness stopped',
    );
    context.sent();
    const reopened = await next.open();
    expect(reopened.pending).toBe(true);
    await reopened.continue(command.operationId);
    expect(reopened.pending).toBe(false);
    expect(await reopened.active()).toMatchObject({ configRevision: 1 });
    expect(context.sent()).toEqual(['extension-status', ...LOAD]);
  });

  it('checks the Worker again on the second prompt and after signs of a restart', async () => {
    const context = fixture();
    const first = await context.create();
    await first.manager.bootstrap(context.command());
    context.sent();
    await first.manager.restoreRuntime(true);
    expect(context.sent()).toEqual([]);
    await first.manager.restoreRuntime(true);
    expect(context.sent()).toEqual(['extension-status']);

    const other = await context.create();
    await other.manager.bootstrap(context.command());
    await other.manager.loaded();
    context.sent();
    await other.manager.restoreRuntime();
    expect(context.sent()).toEqual(['extension-status']);
  });

  it('checks the Worker when the first prompt comes late', async () => {
    const context = fixture();
    const first = await context.create();
    await first.manager.bootstrap(context.command());
    context.sent();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 5_000);
    await first.manager.restoreRuntime(true);
    expect(context.sent()).toEqual(['extension-status']);
  });

  it('waits for the load before it changes the packages again', async () => {
    const context = fixture();
    await (await context.create()).manager.bootstrap(context.command());
    const next = await context.create();
    const release = context.hold();
    await next.manager.bootstrap(context.command());
    const changed = next.manager.submit({
      ...context.command('other'),
      expectedRevision: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.sent()).toEqual([...LOAD, 'extension-prepare']);
    release();
    await changed;
    expect(context.sent()).toEqual(['extension-activate', ...LOAD]);
    expect(await next.manager.active()).toMatchObject({ configRevision: 2 });
  });
});

describe('The saved Worker answers', () => {
  const answer = (sessionId: string, body = 'x') => ({
    operationId: randomUUID(),
    state: 'prepared' as const,
    expectedRevision: 0,
    revision: 1,
    executionMode: 'linux-cgroup' as const,
    packages: [
      {
        pin: {
          extensionId: 'sample',
          packageRevision: 1,
          packageDigest: 'b'.repeat(64),
        },
        assetRoot: '/worker',
        contributions: { hooks: {}, context: [body] } as never,
      },
    ],
    mcpServers: [],
    hookCatalog: {
      catalogId: extensionHookCatalogId(sessionId),
      catalogRevision: 1,
      definitionDigest: 'c'.repeat(64),
    },
    hookCatalogSnapshot: {
      catalogId: extensionHookCatalogId(sessionId),
      catalogRevision: 1,
      definitionDigest: 'c'.repeat(64),
      hooks: [],
    },
  });

  it('gives each Session its own copy and its own Hook catalog', () => {
    const answers = new HostedPreparedExtensions();
    answers.set('key', 'one', answer('one'));
    const two = answers.get('key', 'two')!;
    expect(two.hookCatalog!.catalogId).toBe(extensionHookCatalogId('two'));
    expect(two.hookCatalogSnapshot!.catalogId).toBe(
      extensionHookCatalogId('two'),
    );
    (two.packages as unknown[]).length = 0;
    expect(answers.get('key', 'three')!.packages).toHaveLength(1);
  });

  it('keeps no answer whose Hooks it cannot give to another Session', () => {
    const answers = new HostedPreparedExtensions();
    answers.set('key', 'one', answer('one'));
    answers.set('key', 'other', answer('one'));
    expect(answers.get('key', 'two')).toBeUndefined();
    const { hookCatalogSnapshot: _snapshot, ...bare } = answer('one');
    answers.set('key', 'one', bare);
    expect(answers.get('key', 'two')).toBeUndefined();
    const placed = answer('one');
    placed.packages[0]!.contributions = {
      hooks: {
        PreToolUse: [{ matcher: '${CLAUDE_PLUGIN_ROOT}', hooks: [] }],
      },
    } as never;
    answers.set('key', 'one', placed);
    expect(answers.get('key', 'two')).toBeUndefined();
  });

  it('drops the answers that were not used for longest when it is full', () => {
    const size = JSON.stringify(answer('one')).length;
    const answers = new HostedPreparedExtensions(size * 2);
    answers.set('a', 'one', answer('one'));
    answers.set('b', 'one', answer('one'));
    answers.get('a', 'one');
    answers.set('c', 'one', answer('one'));
    expect(answers.get('b', 'one')).toBeUndefined();
    expect(answers.get('a', 'one')).toBeDefined();
    answers.set('a', 'one', answer('one', 'x'.repeat(size * 2)));
    expect(answers.get('a', 'one')).toBeUndefined();
    expect(answers.get('c', 'one')).toBeDefined();
  });
});
