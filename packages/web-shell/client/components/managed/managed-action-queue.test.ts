/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import type { DaemonSessionPrInfo } from '@qwen-code/sdk/daemon';
import { sessionErrorInboxKey } from '../event-inbox/event-inbox-model';
import type {
  ManagedAgentPendingAction,
  ManagedAgentProvider,
  ManagedAgentSessionSummary,
} from './managed-agent-provider';
import {
  buildManagedActionQueueRows,
  overlayManagedActiveSessionAttention,
  scanManagedActionSessions,
  toManagedActionWorkspaceKey,
} from './managed-action-queue';

function makeSession(
  id: string,
  overrides: Partial<ManagedAgentSessionSummary> = {},
): ManagedAgentSessionSummary {
  return {
    sessionId: id,
    title: `Task ${id}`,
    phase: 'idle',
    runtimeReady: true,
    runtimeState: 'running',
    createdAt: 1_000,
    admittedAt: 1_000,
    updatedAt: 2_000,
    workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
    capabilities: { canSend: true, canCancel: false },
    ...overrides,
  };
}

function makeAction(
  sessionId: string,
  kind: 'approval' | 'question' = 'approval',
): ManagedAgentPendingAction {
  return {
    actionId: `${sessionId}-${kind}`,
    sessionId,
    turnId: 'turn-1',
    toolName: kind === 'question' ? 'ask_user_question' : 'run_shell_command',
    kind,
    inputRevision: 1,
    policyRevision: 1,
    expiresAt: Date.now() + 60_000,
  } as ManagedAgentPendingAction;
}

describe('managed-action-queue', () => {
  it('overlays live active-session actions authoritatively once loaded and adds missing active session', () => {
    const staleApproval = makeSession('s-active', { pendingApproval: true });
    const other = makeSession('s-other', { pendingQuestion: true });
    const archived = makeSession('s-archived', {
      lifecycleStatus: 'archived',
      pendingApproval: true,
    });

    // Loaded with no pending actions clears stale pendingApproval on active session.
    const cleared = overlayManagedActiveSessionAttention(
      [staleApproval, other, archived],
      {
        activeSessionId: 's-active',
        activeActions: [],
        activeActionsLoaded: true,
      },
    );
    expect(cleared.map((s) => s.sessionId)).toEqual(['s-active', 's-other']);
    expect(cleared[0]?.pendingApproval).toBeUndefined();
    expect(cleared[1]?.pendingQuestion).toBe(true);

    // Before load finishes or on load error, retain existing summary flag and union any live action.
    const errored = overlayManagedActiveSessionAttention([staleApproval], {
      activeSessionId: 's-active',
      activeActions: [makeAction('s-active', 'question')],
      activeActionsLoaded: true,
      activeActionsError: new Error('network'),
    });
    expect(errored[0]?.pendingApproval).toBe(true);
    expect(errored[0]?.pendingQuestion).toBe(true);

    // Active session missing from paged list is appended and overlaid.
    const missingActive = makeSession('s-new');
    const appended = overlayManagedActiveSessionAttention([other], {
      activeSessionId: 's-new',
      activeSummary: missingActive,
      activeActions: [makeAction('s-new', 'approval')],
      activeActionsLoaded: true,
    });
    expect(appended.map((s) => s.sessionId)).toEqual(['s-other', 's-new']);
    expect(appended[1]?.pendingApproval).toBe(true);
  });

  it('classifies approvals, questions, turn errors (honoring inbox acks), PR signals, and workspace labels', () => {
    const failingPr: DaemonSessionPrInfo = {
      number: 42,
      url: 'https://github.com/org/repo/pull/42',
      state: 'open',
      activity: {
        headSha: 'a'.repeat(40),
        observedAt: '2026-10-01T00:00:00.000Z',
        checks: 'failing',
      },
    };
    const pendingPr: DaemonSessionPrInfo = {
      number: 43,
      url: 'https://github.com/org/repo/pull/43',
      state: 'open',
      activity: {
        headSha: 'b'.repeat(40),
        observedAt: '2026-10-01T00:00:00.000Z',
        checks: 'pending',
      },
    };
    const failedSession = makeSession('s-failed', {
      phase: 'failed',
      updatedAt: Date.parse('2026-10-02T00:00:00.000Z'),
      workspace: undefined,
    });
    const sessions = [
      makeSession('s-idle'),
      makeSession('s-approval', { pendingApproval: true, prs: [failingPr] }),
      failedSession,
      makeSession('s-waiting', { prs: [pendingPr] }),
      makeSession('s-closed', {
        lifecycleStatus: 'closed',
        phase: 'failed',
        pendingApproval: true,
      }),
    ];
    const workspaceLabelMap = new Map([['ws-1', 'Alpha Repo']]);

    const { rows, targets } = buildManagedActionQueueRows({
      sessions,
      workspaceLabelMap,
      noWorkspaceLabel: 'No-workspace sessions',
      untitledLabel: 'Untitled',
      activeSessionId: 's-approval',
      activeNavigation: true,
    });

    expect(rows).toHaveLength(3);
    const approvalRow = rows.find((r) => r.sessionId === 's-approval')!;
    expect(approvalRow).toMatchObject({
      workspaceCwd: toManagedActionWorkspaceKey('ws-1'),
      workspaceLabel: 'Alpha Repo',
      state: 'todo',
      reasons: ['manual', 'ci'],
      manualReasons: ['permission'],
      pullRequests: ['org/repo#42'],
      current: true,
    });
    expect(targets.get(approvalRow)).toEqual({
      sessionId: 's-approval',
      workspaceId: 'ws-1',
    });

    const failedRow = rows.find((r) => r.sessionId === 's-failed')!;
    expect(failedRow).toMatchObject({
      workspaceCwd: toManagedActionWorkspaceKey(undefined),
      workspaceLabel: 'No-workspace sessions',
      state: 'todo',
      reasons: ['turn'],
      current: false,
    });

    const waitingRow = rows.find((r) => r.sessionId === 's-waiting')!;
    expect(waitingRow).toMatchObject({
      state: 'waiting',
      reasons: ['pendingCi'],
      pullRequests: ['org/repo#43'],
    });

    // Acknowledging the turn error in Event Inbox removes it from Needs me.
    const ackKey = sessionErrorInboxKey(
      `${toManagedActionWorkspaceKey(undefined)}\0s-failed`,
      undefined,
      '2026-10-02T00:00:00.000Z',
    );
    const afterAck = buildManagedActionQueueRows({
      sessions,
      workspaceLabelMap,
      noWorkspaceLabel: 'No-workspace sessions',
      untitledLabel: 'Untitled',
      inboxAcks: {
        [ackKey.id]: { fingerprint: ackKey.fingerprint, ackedAt: Date.now() },
      },
    });
    expect(afterAck.rows.map((r) => r.sessionId)).toEqual([
      's-approval',
      's-waiting',
    ]);
  });

  it('walks nextCursor pages completely, guards cursor cycles, and retains partial rows on error', async () => {
    const listSessions = vi
      .fn()
      .mockResolvedValueOnce({
        sessions: [makeSession('p1')],
        nextCursor: 'c2',
      })
      .mockResolvedValueOnce({
        sessions: [makeSession('p2', { pendingApproval: true })],
      });
    const provider = {
      lifecycle: true,
      listSessions,
    } as unknown as ManagedAgentProvider;

    const controller = new AbortController();
    const complete = await scanManagedActionSessions(provider, {
      clientId: 'client-1',
      signal: controller.signal,
    });
    expect(complete.complete).toBe(true);
    expect(complete.sessions.map((s) => s.sessionId)).toEqual(['p1', 'p2']);
    expect(listSessions).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        clientId: 'client-1',
        archiveState: 'unarchived',
        limit: 50,
      }),
    );
    expect(listSessions).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: 'c2' }),
    );

    // Cycle detection stops and marks incomplete.
    listSessions
      .mockReset()
      .mockResolvedValueOnce({
        sessions: [makeSession('p1')],
        nextCursor: 'c1',
      })
      .mockResolvedValueOnce({
        sessions: [makeSession('p2')],
        nextCursor: 'c1',
      });
    const cyclic = await scanManagedActionSessions(provider, {
      clientId: 'client-1',
      signal: controller.signal,
    });
    expect(cyclic.complete).toBe(false);
    expect(cyclic.sessions.map((s) => s.sessionId)).toEqual(['p1', 'p2']);

    // Error on page 2 retains page 1 and marks incomplete.
    listSessions
      .mockReset()
      .mockResolvedValueOnce({
        sessions: [makeSession('p1')],
        nextCursor: 'c2',
      })
      .mockRejectedValueOnce(new Error('timeout'));
    const partial = await scanManagedActionSessions(provider, {
      clientId: 'client-1',
      signal: controller.signal,
    });
    expect(partial.complete).toBe(false);
    expect(partial.sessions.map((s) => s.sessionId)).toEqual(['p1']);
  });
});
