/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { randomUUID } from 'node:crypto';
import type { Part } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import { type ManagedSession } from '@qwen-code/qwen-code-core/managed-runtime/managed-session-assembly.js';
import { HTTP_MANAGED_SESSION_STORE_CONTRACT } from '@qwen-code/qwen-code-core/managed-runtime/http-managed-session-store.js';
import type { HttpToolPublicationOwner } from '@qwen-code/qwen-code-core/managed-runtime/http-managed-session-store.js';
import {
  HostedWorkspaceToolTurn,
  truncateHostedGlobResponse,
} from './hosted-workspace-tool-turn.js';
import { hostedSearchTruncationHint } from './hosted-workspace-tool-turn-parallel.js';
import {
  HOSTED_WORKSPACE_EXTERNAL_FILES_PROFILE,
  HOSTED_WORKSPACE_EXTERNAL_SHELL_PROFILE,
} from './hosted-workspace-profiles.js';
import * as hostedPlan from './hosted-plan-mode.js';
import {
  resolveHostedAction,
  type HostedApprovalWaiters,
} from './hosted-tool-approval.js';
import {
  answer,
  calls,
  setupHostedWorkspaceToolTurnFixture,
  type HostedBrokerMock,
  type HostedCommit,
  type HostedHarness,
  type HostedMessageFitsInline,
} from './__tests__/hosted-workspace-tool-turn-fixture.js';

const broker = vi.hoisted(() => {
  const fns: Record<string, unknown> = {
    capabilityDigest: '',
    runtimeSessionId: undefined,
    grepSupported: undefined,
  };
  return new Proxy(fns, {
    get: (t, k: string) => (k in t ? t[k] : (t[k] = vi.fn())),
  }) as unknown as HostedBrokerMock;
});
const enablement = vi.hoisted(() => ({ childRun: true, monitorRun: true }));
vi.mock('./hosted-workspace-broker.js', async (importOriginal) =>
  (
    await import('./__tests__/hosted-workspace-tool-turn-mocks.js')
  ).mockHostedWorkspaceBroker(importOriginal, broker),
);
vi.mock(
  '@qwen-code/qwen-code-core/managed-runtime/managed-session-records.js',
  async (importOriginal) =>
    (
      await import('./__tests__/hosted-workspace-tool-turn-mocks.js')
    ).mockManagedSessionRecords(importOriginal, enablement),
);

let root: string;
let session: ManagedSession;
let harness: HostedHarness;
let turn: HostedWorkspaceToolTurn;
let commit: HostedCommit;
let waiters: HostedApprovalWaiters;
let expectWritesStopped: boolean;
const messageFitsInline = vi.fn<HostedMessageFitsInline>(() => true);
const { actionIds, requested } = setupHostedWorkspaceToolTurnFixture(
  broker,
  enablement,
  () => ({
    root,
    session,
    harness,
    turn,
    commit,
    waiters,
    expectWritesStopped,
  }),
  (s) =>
    ({ root, session, harness, turn, commit, waiters, expectWritesStopped } =
      s),
  messageFitsInline,
);

const EXTERNAL_PROFILES = [
  HOSTED_WORKSPACE_EXTERNAL_FILES_PROFILE,
  HOSTED_WORKSPACE_EXTERNAL_SHELL_PROFILE,
] as const;

function createExternalTurn(
  profile: (typeof EXTERNAL_PROFILES)[number],
  promptId = 'prompt',
  approvalMode?: 'default' | 'auto-edit' | 'yolo',
) {
  return new HostedWorkspaceToolTurn(
    { baseUrl: 'http://127.0.0.1:1', token: 'test' },
    session,
    harness,
    promptId,
    commit,
    messageFitsInline,
    profile === HOSTED_WORKSPACE_EXTERNAL_SHELL_PROFILE
      ? { owner: {} as HttpToolPublicationOwner, captureBytes: 4096 }
      : undefined,
    undefined,
    approvalMode
      ? {
          settings: { mode: approvalMode, timeoutMs: 10_000 },
          waiters,
        }
      : undefined,
    { profile },
  );
}

describe('HostedWorkspaceToolTurn external grep_search capability and execution', () => {
  it.each(EXTERNAL_PROFILES)(
    'declares grep_search iff grepSupported is true and refreshes across turns without recreating the Session (%s)',
    async (profile) => {
      const signal = new AbortController().signal;

      // Turn 1: worker without files/grep/1.
      broker.grepSupported = false;
      const turn1 = createExternalTurn(profile, 'prompt-1');
      const names1 = (await turn1.declarations(signal)).map((t) => t.name);
      expect(names1).toContain('glob');
      expect(names1).not.toContain('grep_search');
      // Repeated declaration lookups inside the same turn reuse the cached result.
      await turn1.declarations(signal);
      expect(broker.resolveCapabilities).toHaveBeenCalledTimes(1);

      // Turn 2: worker upgrades and advertises files/grep/1.
      broker.grepSupported = true;
      const turn2 = createExternalTurn(profile, 'prompt-2');
      const names2 = (await turn2.declarations(signal)).map((t) => t.name);
      expect(names2).toContain('glob');
      expect(names2).toContain('grep_search');
      expect(broker.resolveCapabilities).toHaveBeenCalledTimes(2);
      expect(broker.resolveCapabilities).toHaveBeenLastCalledWith({
        refresh: true,
        signal,
      });

      broker.prepare.mockResolvedValue('exec-grep-1');
      broker.execute.mockResolvedValue({
        executionStatus: 'success',
        responseParts: [{ text: 'src/index.ts:1:export const needle = 1;' }],
      });
      const call = {
        ...calls[0],
        callId: 'grep-1',
        name: 'grep_search',
        args: { pattern: 'needle', path: 'src', glob: '*.ts', limit: 20 },
      };
      const responses = await turn2.execute(
        [call],
        [
          {
            functionCall: { id: call.callId, name: call.name, args: call.args },
          },
        ],
        'model',
        signal,
      );
      expect(responses[0].functionResponse?.response).toMatchObject({
        executionStatus: 'success',
        output: 'src/index.ts:1:export const needle = 1;',
      });
      await turn2.consumeResults();
      await turn2.finish();

      // Turn 3: worker downgrades and drops files/grep/1.
      broker.grepSupported = false;
      const turn3 = createExternalTurn(profile, 'prompt-3');
      const names3 = (await turn3.declarations(signal)).map((t) => t.name);
      expect(names3).toContain('glob');
      expect(names3).not.toContain('grep_search');
      const refusedCall = {
        ...calls[0],
        callId: 'grep-refused',
        name: 'grep_search',
        args: { pattern: 'needle' },
      };
      await expect(
        turn3.execute(
          [refusedCall],
          [
            {
              functionCall: {
                id: refusedCall.callId,
                name: refusedCall.name,
                args: refusedCall.args,
              },
            },
          ],
          'model',
          signal,
        ),
      ).rejects.toThrow('Hosted Workspace profile refused a tool call.');
    },
  );

  it('rejects malformed grep_search arguments before acquiring or dispatching to Broker', async () => {
    broker.grepSupported = true;
    const signal = new AbortController().signal;
    turn = createExternalTurn(HOSTED_WORKSPACE_EXTERNAL_FILES_PROFILE);
    await turn.declarations(signal);

    for (const [index, args] of [
      { pattern: 'needle', path: '../outside' },
      { pattern: 'needle', path: '/etc/passwd' },
      { pattern: 'needle', path: '~/secret' },
      { pattern: 'needle', glob: '../**' },
      { pattern: 'needle', glob: '{a,b' },
      { pattern: 'needle', glob: '*.ts\n' },
      { pattern: 'needle', limit: 501 },
      { pattern: '' },
    ].entries()) {
      const call = {
        ...calls[0],
        callId: `bad-${index}`,
        name: 'grep_search',
        args,
      };
      const responses = await turn.execute(
        [call],
        [{ functionCall: { id: call.callId, name: call.name, args } }],
        'model',
        signal,
      );
      expect(
        String(responses[0].functionResponse?.response?.['error']),
      ).toContain('retry');
    }
    expect(broker.acquire).not.toHaveBeenCalled();
    expect(broker.prepare).not.toHaveBeenCalled();
    expect(broker.execute).not.toHaveBeenCalled();
  });

  it.each(EXTERNAL_PROFILES)(
    'executes 6 concurrent read-only grep_search/read_file/glob calls in default mode without approval (%s)',
    async (profile) => {
      broker.grepSupported = true;
      const signal = new AbortController().signal;
      turn = createExternalTurn(profile, 'prompt-concurrent', 'default');
      await turn.declarations(signal);

      let inFlight = 0;
      let maxInFlight = 0;
      const releaseGates: Array<() => void> = [];
      broker.prepare.mockImplementation(async () => `exec-${randomUUID()}`);
      broker.execute.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => releaseGates.push(resolve));
        inFlight -= 1;
        return {
          executionStatus: 'success',
          responseParts: [{ text: 'ok' }],
        };
      });

      const batchCalls = [
        {
          ...calls[0],
          callId: 'c1',
          name: 'grep_search',
          args: { pattern: 'a' },
        },
        {
          ...calls[0],
          callId: 'c2',
          name: 'grep_search',
          args: { pattern: 'b' },
        },
        {
          ...calls[0],
          callId: 'c3',
          name: 'read_file',
          args: { file_path: 'a.ts' },
        },
        { ...calls[0], callId: 'c4', name: 'glob', args: { pattern: '*.ts' } },
        {
          ...calls[0],
          callId: 'c5',
          name: 'grep_search',
          args: { pattern: 'c' },
        },
        {
          ...calls[0],
          callId: 'c6',
          name: 'grep_search',
          args: { pattern: 'd' },
        },
      ];
      const batchParts: Part[] = batchCalls.map((c) => ({
        functionCall: { id: c.callId, name: c.name, args: c.args },
      }));

      const running = turn.execute(batchCalls, batchParts, 'model', signal);
      await vi.waitFor(() => expect(releaseGates.length).toBe(6));
      expect(maxInFlight).toBe(6);
      expect(actionIds()).toEqual([]);
      for (const release of releaseGates) release();

      const responses = await running;
      expect(responses).toHaveLength(6);
      await turn.consumeResults();
      await turn.finish();
    },
  );

  it('truncates oversized CJK grep_search results on whole-line boundaries within 64 KiB instead of omitting', async () => {
    broker.grepSupported = true;
    const signal = new AbortController().signal;
    turn = createExternalTurn(HOSTED_WORKSPACE_EXTERNAL_FILES_PROFILE);
    messageFitsInline.mockImplementation(
      (type, messageParts) =>
        Buffer.byteLength(
          JSON.stringify({
            uuid: randomUUID(),
            parentUuid: null,
            sessionId: session.authority.sessionHeader.sessionKey.sessionId,
            timestamp: new Date().toISOString(),
            type,
            cwd: root,
            version: 'test',
            daemonPromptId: 'prompt',
            message: {
              role: type === 'assistant' ? 'model' : 'user',
              parts: messageParts,
            },
          }),
        ) <= HTTP_MANAGED_SESSION_STORE_CONTRACT.maxInlineResourceBytes,
    );
    await turn.declarations(signal);

    const lines = Array.from(
      { length: 400 },
      (_, i) =>
        `src/dir-${String(i).padStart(3, '0')}/file.ts:${i + 1}:const label = "${'中'.repeat(60)}";`,
    );
    broker.prepare.mockResolvedValue('exec-large-grep');
    broker.execute.mockResolvedValue({
      executionStatus: 'success',
      responseParts: [{ text: lines.join('\n') }],
    });

    const publish = vi.spyOn(session.resources, 'publish');
    const call = {
      ...calls[0],
      callId: 'grep-large',
      name: 'grep_search',
      args: { pattern: 'label' },
    };
    const responses = await turn.execute(
      [call],
      [{ functionCall: { id: call.callId, name: call.name, args: call.args } }],
      'model',
      signal,
    );
    const response = responses[0].functionResponse?.response;
    expect(response?.['executionStatus']).toBe('success');
    expect(response?.['outputTruncated']).toBe(true);
    expect(response).not.toHaveProperty('outputOmitted');
    const output = String(response?.['output']);
    expect(output).toContain('dir-000');
    expect(output).not.toContain('dir-399');
    expect(output).toContain('Narrow the pattern, path, glob or limit.');

    const limit = HTTP_MANAGED_SESSION_STORE_CONTRACT.maxInlineResourceBytes;
    const outcome = publish.mock.calls.find(
      ([kind]) => kind === 'managed-tool-outcome',
    )?.[1];
    expect(outcome?.byteLength).toBeLessThanOrEqual(limit);
    const receipt = (await session.sink.project()).at(-1);
    expect(Buffer.byteLength(JSON.stringify(receipt))).toBeLessThanOrEqual(
      limit,
    );

    await turn.consumeResults();
    await turn.finish();
  });

  it('captures and resumes a mixed grep_search + write_file approval batch cleanly in default mode', async () => {
    broker.grepSupported = true;
    const signal = new AbortController().signal;
    turn = createExternalTurn(
      HOSTED_WORKSPACE_EXTERNAL_FILES_PROFILE,
      'prompt-mixed',
      'default',
    );
    await turn.declarations(signal);
    broker.prepare.mockImplementation(async () => `exec-${randomUUID()}`);
    broker.execute.mockResolvedValue({
      executionStatus: 'success',
      responseParts: [{ text: 'ok' }],
    });

    const batchCalls = [
      {
        ...calls[0],
        callId: 'grep-mix',
        name: 'grep_search',
        args: { pattern: 'foo' },
      },
      {
        ...calls[0],
        callId: 'write-mix',
        name: 'write_file',
        args: { file_path: 'out.txt', content: 'hello' },
      },
    ];
    const batchParts: Part[] = batchCalls.map((c) => ({
      functionCall: { id: c.callId, name: c.name, args: c.args },
    }));

    const pending = turn.execute(batchCalls, batchParts, 'model', signal);
    const actionId = await requested();
    await resolveHostedAction(session, waiters, actionId, answer('allow'));
    const responses = await pending;
    expect(responses).toHaveLength(2);
    expect(responses[0].functionResponse?.response).toMatchObject({
      executionStatus: 'success',
    });
    expect(responses[1].functionResponse?.response).toMatchObject({
      executionStatus: 'success',
    });
    await turn.consumeResults();
    await turn.finish();
  });

  it('uses grep narrowing hint in truncateHostedGlobResponse for recovery paths', () => {
    const parts: Part[] = [
      {
        functionResponse: {
          id: 'call-1',
          name: 'grep_search',
          response: {
            output: Array.from(
              { length: 20 },
              (_, i) => `src/file-${i}.ts:1:match-${i}`,
            ).join('\n'),
          },
        },
      },
    ];
    const truncated = truncateHostedGlobResponse(
      parts,
      (candidate) => Buffer.byteLength(JSON.stringify(candidate)) <= 320,
      hostedSearchTruncationHint('grep_search'),
    );
    expect(truncated).toBeDefined();
    const response = truncated?.[0]?.functionResponse?.response;
    expect(response?.['outputTruncated']).toBe(true);
    expect(String(response?.['output'])).toContain('src/file-0.ts:1:match-0');
    expect(String(response?.['output'])).not.toContain('src/file-19.ts');
    expect(String(response?.['output'])).toContain(
      'Narrow the pattern, path, glob or limit.',
    );
  });

  it('declares and executes grep_search in Public Plan Mode on hosted-workspace-shell/1 without approval prompts', async () => {
    vi.spyOn(hostedPlan, 'hostedPublicPlanActive').mockResolvedValue(true);
    const signal = new AbortController().signal;
    turn = new HostedWorkspaceToolTurn(
      { baseUrl: 'http://127.0.0.1:1', token: 'test' },
      session,
      harness,
      'prompt-plan-grep',
      commit,
      messageFitsInline,
      { resources: session.resources, assertWritable: async () => {} },
      undefined,
      {
        settings: { mode: 'default', timeoutMs: 10_000 },
        waiters,
      },
      { profile: 'hosted-workspace-shell/1', publicPlanMode: true },
    );
    const names = (await turn.declarations(signal)).map((tool) => tool.name);
    expect(names).toEqual([
      'read_file',
      'glob',
      'grep_search',
      'ask_user_question',
      'exit_plan_mode',
    ]);

    broker.prepare.mockResolvedValue('exec-plan-grep');
    broker.execute.mockResolvedValue({
      executionStatus: 'success',
      responseParts: [{ text: 'src/app.ts:4:const plan = true;' }],
    });
    const call = {
      ...calls[0],
      callId: 'plan-grep-1',
      name: 'grep_search',
      args: { pattern: 'plan', path: 'src' },
    };
    const responses = await turn.execute(
      [call],
      [{ functionCall: { id: call.callId, name: call.name, args: call.args } }],
      'model',
      signal,
    );
    expect(actionIds()).toEqual([]);
    expect(responses[0].functionResponse?.response).toMatchObject({
      executionStatus: 'success',
      output: 'src/app.ts:4:const plan = true;',
    });

    const writeCall = {
      ...calls[0],
      callId: 'plan-write-denied',
      name: 'write_file',
      args: { file_path: 'blocked.txt', content: 'no' },
    };
    const denied = await turn.execute(
      [writeCall],
      [
        {
          functionCall: {
            id: writeCall.callId,
            name: writeCall.name,
            args: writeCall.args,
          },
        },
      ],
      'model',
      signal,
    );
    expect(JSON.stringify(denied)).toContain(
      'only read_file, glob, grep_search',
    );
    await turn.consumeResults();
    await turn.finish();
  });
});
