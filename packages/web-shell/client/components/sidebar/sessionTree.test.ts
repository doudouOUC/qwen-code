// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonSessionSummary } from '@qwen-code/sdk/daemon';
import {
  buildSessionTree,
  countSessionTreeRoots,
  findSessionTreeRootIndex,
  isValidSessionTreeChildStatusCounts,
  resolveSessionAttention,
  readSessionTreeExpanded,
  resolveSessionTreePreview,
  resolveSessionTreeVisibleRootCount,
  sliceSessionTreeRows,
  summarizeSessionTreeChildStatus,
  writeSessionTreeExpanded,
} from './sessionTree';
import { deriveSessionStacks } from './session-stack';

function session(
  sessionId: string,
  parentSessionId?: string,
  patch: Partial<DaemonSessionSummary> = {},
): DaemonSessionSummary {
  return {
    sessionId,
    workspaceCwd: '/w',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    displayName: sessionId,
    ...(parentSessionId ? { parentSessionId } : {}),
    ...patch,
  };
}

const ids = (rows: ReturnType<typeof buildSessionTree>) =>
  rows.map((row) => `${row.session.sessionId}:${row.depth}`);

afterEach(() => {
  window.localStorage.clear();
});

describe('buildSessionTree', () => {
  it('keeps a page without lineage flat', () => {
    const rows = buildSessionTree([session('a'), session('b')]);

    expect(ids(rows)).toEqual(['a:0', 'b:0']);
    expect(rows.every((row) => row.childCount === 0)).toBe(true);
    expect(rows.every((row) => !row.expanded)).toBe(true);
  });

  it('hides children under a collapsed parent', () => {
    const rows = buildSessionTree([
      session('parent'),
      session('child-1', 'parent'),
      session('child-2', 'parent'),
      session('other'),
    ]);

    expect(ids(rows)).toEqual(['parent:0', 'other:0']);
    expect(rows[0]!.childCount).toBe(2);
    expect(rows[0]!.expanded).toBe(false);
  });

  it('emits children directly after their expanded parent', () => {
    const rows = buildSessionTree(
      [
        session('child-1', 'parent'),
        session('parent'),
        session('other'),
        session('child-2', 'parent'),
      ],
      { expandedParentIds: new Set(['parent']) },
    );

    expect(ids(rows)).toEqual([
      'parent:0',
      'child-1:1',
      'child-2:1',
      'other:0',
    ]);
    expect(rows[0]!.expanded).toBe(true);
    expect(rows[1]!.expanded).toBe(false);
    expect(rows[1]!.childCount).toBe(0);
  });

  it('lets a forced parent expand over the stored toggle', () => {
    const rows = buildSessionTree(
      [session('parent'), session('child', 'parent')],
      { forceExpandedParentIds: new Set(['parent']) },
    );

    expect(ids(rows)).toEqual(['parent:0', 'child:1']);
  });

  it('keeps a child flat when its parent is outside the page', () => {
    const rows = buildSessionTree([
      session('before'),
      session('orphan', 'missing'),
      session('a'),
    ]);

    // No sidebar list would show an unarchived child whose parent left the
    // active catalog, so a missing anchor must not hide the row.
    expect(ids(rows)).toEqual(['before:0', 'orphan:0', 'a:0']);
    expect(rows[1]!.childCount).toBe(0);
  });

  it('keeps a child flat when its parent was archived out of the page', () => {
    const rows = buildSessionTree([session('child', 'archived-parent')]);

    expect(ids(rows)).toEqual(['child:0']);
  });

  it('leaves a child of an unanchored parent ungrouped instead of nesting it', () => {
    const rows = buildSessionTree([
      session('middle', 'missing'),
      session('leaf', 'middle'),
    ]);

    expect(ids(rows)).toEqual(['middle:0', 'leaf:0']);
  });

  it('marks only the trailing child of each expanded parent with isLastChild', () => {
    const rows = buildSessionTree(
      [
        session('parent'),
        session('child-1', 'parent'),
        session('child-2', 'parent'),
        session('single-parent'),
        session('single-child', 'single-parent'),
      ],
      { expandedParentIds: new Set(['parent', 'single-parent']) },
    );

    expect(rows.map((row) => [row.session.sessionId, row.isLastChild])).toEqual(
      [
        ['parent', false],
        ['child-1', false],
        ['child-2', true],
        ['single-parent', false],
        ['single-child', true],
      ],
    );
  });

  it('reserves navigation and editing slots and summarizes only hidden work', () => {
    const rows = buildSessionTree(
      [
        session('p'),
        session('idle', 'p'),
        session('unread', 'p'),
        session('running', 'p', { hasActivePrompt: true }),
        session('bg', 'p', { hasRunningBackgroundTasks: true }),
        session('error', 'p', { hasTurnError: true }),
        session('question', 'p', { isWaitingForUserQuestion: true }),
        session('approval', 'p', { isWaitingForPermission: true }),
        session('editing', 'p'),
        session('active', 'p'),
        session('next'),
      ],
      {
        expandedParentIds: new Set(['p']),
        childLimit: 5,
        activeSessionId: 'active',
        editingSessionId: 'editing',
        isSessionUnread: (child) => child.sessionId === 'unread',
      },
    );
    expect(ids(rows)).toEqual([
      'p:0',
      'error:1',
      'question:1',
      'approval:1',
      'editing:1',
      'active:1',
      'next:0',
    ]);
    expect(rows[0]).toMatchObject({
      childCount: 9,
      childStatus: 'approval',
      childStatusCount: 1,
    });
    expect(rows[5]).toMatchObject({
      isLastChild: true,
      disclosure: { hidden: 4, status: 'running', count: 2 },
    });
  });

  it('reveals the rest of the active children before ordinary siblings', () => {
    const sessions = [
      session('p'),
      ...Array.from({ length: 95 }, (_, i) => session(`idle-${i}`, 'p')),
      ...Array.from({ length: 7 }, (_, i) =>
        session(`live-${i}`, 'p', {
          hasActivePrompt: true,
          needsContinuation: true,
        }),
      ),
      session('resume', 'p', { needsContinuation: true }),
    ];
    const preview = (count: number) =>
      buildSessionTree(sessions, {
        expandedParentIds: new Set(['p']),
        childLimit: 5,
        childVisibleCounts: new Map([['p', count]]),
      });
    const first = preview(5);
    expect(first[0]).toMatchObject({
      childCount: 103,
      childStatus: 'continuation',
      childStatusCount: 1,
    });
    expect(ids(first)).toEqual([
      'p:0',
      'live-0:1',
      'live-1:1',
      'live-2:1',
      'live-3:1',
      'resume:1',
    ]);
    expect(first.at(-1)?.disclosure).toMatchObject({
      hidden: 98,
      nextBatch: 3,
      status: 'running',
      count: 3,
    });
    const attention = preview(8);
    expect(
      attention
        .slice(1)
        .every(({ session }) => !session.sessionId.startsWith('idle-')),
    ).toBe(true);
    expect(attention.at(-1)?.disclosure).toMatchObject({
      hidden: 95,
      nextBatch: 10,
      status: null,
    });
    expect(preview(18)).toHaveLength(19);
  });

  it('uses incremental child counts without changing sibling order', () => {
    const sessions = [
      session('p'),
      ...Array.from({ length: 20 }, (_, i) => session(`c-${i}`, 'p')),
    ];
    const rows = buildSessionTree(sessions, {
      expandedParentIds: new Set(['p']),
      childLimit: 5,
      childVisibleCounts: new Map([['p', 15]]),
    });
    expect(ids(rows)).toEqual([
      'p:0',
      ...Array.from({ length: 15 }, (_, i) => `c-${i}:1`),
    ]);
    expect(rows.at(-1)?.disclosure).toMatchObject({
      hidden: 5,
      visibleCount: 15,
      nextBatch: 5,
      canCollapse: true,
    });
  });

  it('caps hidden attention batches at ten, clamps small counts, and short-circuits full families', () => {
    const unread = vi.fn(() => false);
    const sessions = [
      session('p'),
      ...Array.from({ length: 20 }, (_, i) =>
        session(`live-${i}`, 'p', { hasActivePrompt: true }),
      ),
      ...Array.from({ length: 12 }, (_, i) => session(`idle-${i}`, 'p')),
    ];
    const first = buildSessionTree(sessions, {
      expandedParentIds: new Set(['p']),
      childLimit: 5,
      childVisibleCounts: new Map([['p', 4]]),
      isSessionUnread: unread,
    });
    expect(first).toHaveLength(6);
    expect(first.at(-1)?.disclosure).toMatchObject({
      hidden: 27,
      nextBatch: 10,
      canCollapse: false,
      status: 'running',
      count: 15,
    });
    expect(unread.mock.calls.length).toBeLessThanOrEqual(64);
    const mid = buildSessionTree(sessions, {
      expandedParentIds: new Set(['p']),
      childLimit: 5,
      childVisibleCounts: new Map([['p', 15]]),
    });
    expect(mid.at(-1)?.disclosure).toMatchObject({
      hidden: 17,
      nextBatch: 5,
      canCollapse: true,
      status: 'running',
      count: 5,
    });
    unread.mockClear();
    const full = buildSessionTree(sessions, {
      expandedParentIds: new Set(['p']),
      childLimit: 5,
      childVisibleCounts: new Map([['p', 32]]),
      isSessionUnread: unread,
    });
    expect(full).toHaveLength(33);
    expect(full.at(-1)?.disclosure).toMatchObject({
      parentLabel: 'p',
      hidden: 0,
      nextBatch: 0,
      canCollapse: true,
      status: null,
      count: 0,
    });
    expect(unread.mock.calls.length).toBeLessThanOrEqual(32);
  });

  it('finishes hidden continuation rows before ordinary siblings', () => {
    const sessions = [
      session('p'),
      ...Array.from({ length: 5 }, (_, i) =>
        session(`approval-${i}`, 'p', { isWaitingForPermission: true }),
      ),
      ...Array.from({ length: 3 }, (_, i) =>
        session(`continuation-${i}`, 'p', { needsContinuation: true }),
      ),
      ...Array.from({ length: 12 }, (_, i) => session(`idle-${i}`, 'p')),
    ];
    const first = buildSessionTree(sessions, {
      expandedParentIds: new Set(['p']),
      childLimit: 5,
    });
    expect(first).toHaveLength(6);
    expect(first.at(-1)?.disclosure).toMatchObject({
      parentLabel: 'p',
      hidden: 15,
      visibleCount: 5,
      nextBatch: 3,
      canCollapse: false,
      status: 'continuation',
      count: 3,
    });
    const mid = buildSessionTree(sessions, {
      expandedParentIds: new Set(['p']),
      childLimit: 5,
      childVisibleCounts: new Map([['p', 8]]),
    });
    expect(mid).toHaveLength(9);
    expect(mid.at(-1)?.disclosure).toMatchObject({
      hidden: 12,
      visibleCount: 8,
      nextBatch: 10,
      canCollapse: true,
      status: null,
      count: 0,
    });
  });

  it('ranks unread children into the preview and summarizes unread overflow', () => {
    const isUnread = (child: DaemonSessionSummary) =>
      child.sessionId.startsWith('unread-');
    const promoted = buildSessionTree(
      [
        session('p'),
        ...Array.from({ length: 5 }, (_, i) => session(`idle-${i}`, 'p')),
        ...Array.from({ length: 3 }, (_, i) => session(`unread-${i}`, 'p')),
      ],
      {
        expandedParentIds: new Set(['p']),
        childLimit: 5,
        isSessionUnread: isUnread,
      },
    );
    expect(ids(promoted)).toEqual([
      'p:0',
      'idle-0:1',
      'idle-1:1',
      'unread-0:1',
      'unread-1:1',
      'unread-2:1',
    ]);
    const overflow = buildSessionTree(
      [
        session('p'),
        ...Array.from({ length: 8 }, (_, i) => session(`unread-${i}`, 'p')),
      ],
      {
        expandedParentIds: new Set(['p']),
        childLimit: 5,
        isSessionUnread: isUnread,
      },
    );
    expect(ids(overflow)).toEqual([
      'p:0',
      'unread-0:1',
      'unread-1:1',
      'unread-2:1',
      'unread-3:1',
      'unread-4:1',
    ]);
    expect(overflow.at(-1)?.disclosure).toMatchObject({
      hidden: 3,
      visibleCount: 5,
      nextBatch: 3,
      status: 'unread',
      count: 3,
    });
  });

  it('falls back to the session id prefix for untitled parents', () => {
    const rows = buildSessionTree(
      [
        session('untitled-parent', undefined, { displayName: '   ' }),
        ...Array.from({ length: 6 }, (_, i) =>
          session(`c-${i}`, 'untitled-parent'),
        ),
      ],
      { expandedParentIds: new Set(['untitled-parent']), childLimit: 5 },
    );
    expect(rows.at(-1)?.disclosure).toMatchObject({
      parentLabel: 'untitled',
      hidden: 1,
    });
  });

  it('keeps fully revealed families visible when new children arrive', () => {
    const rows = buildSessionTree(
      [
        session('p'),
        ...Array.from({ length: 54 }, (_, i) => session(`c-${i}`, 'p')),
        session('c-new', 'p', { hasActivePrompt: true }),
      ],
      {
        expandedParentIds: new Set(['p']),
        childLimit: 5,
        childVisibleCounts: new Map([['p', Number.POSITIVE_INFINITY]]),
      },
    );
    expect(rows).toHaveLength(56);
    expect(rows.filter((row) => row.depth === 1)).toHaveLength(55);
    expect(rows.at(-1)?.disclosure).toMatchObject({
      hidden: 0,
      visibleCount: 55,
      nextBatch: 0,
      canCollapse: true,
    });
  });

  it('keeps all reserved children when touch pins exceed the child limit', () => {
    const rows = buildSessionTree(
      [
        session('p'),
        ...Array.from({ length: 6 }, (_, i) => session(`c-${i}`, 'p')),
      ],
      {
        expandedParentIds: new Set(['p']),
        childLimit: 3,
        activeSessionId: 'c-3',
        editingSessionId: 'c-4',
        focusedChildSessionId: 'c-5',
        menuAnchorSessionId: 'c-2',
      },
    );
    expect(rows.filter((row) => row.depth === 1)).toHaveLength(4);
    expect(ids(rows)).toEqual(['p:0', 'c-2:1', 'c-3:1', 'c-4:1', 'c-5:1']);
    expect(rows.at(-1)?.disclosure).toMatchObject({ hidden: 2 });
  });

  it('omits the disclosure when all children stay visible under pinned rows', () => {
    const rows = buildSessionTree(
      [
        session('p'),
        ...Array.from({ length: 4 }, (_, i) => session(`c-${i}`, 'p')),
      ],
      {
        expandedParentIds: new Set(['p']),
        childLimit: 3,
        activeSessionId: 'c-0',
        editingSessionId: 'c-1',
        focusedChildSessionId: 'c-2',
        menuAnchorSessionId: 'c-3',
      },
    );
    expect(rows.filter((row) => row.depth === 1)).toHaveLength(4);
    expect(rows.some((row) => row.disclosure)).toBe(false);
  });

  it('pins an open-menu anchor child inside the preview', () => {
    const rows = buildSessionTree(
      [
        session('p'),
        ...Array.from({ length: 6 }, (_, i) => session(`c-${i}`, 'p')),
        session('r'),
      ],
      {
        expandedParentIds: new Set(['p']),
        childLimit: 5,
        menuAnchorSessionId: 'c-5',
      },
    );
    expect(ids(rows)).toContain('c-5:1');
    expect(rows.filter((row) => row.depth === 1)).toHaveLength(5);
  });

  it('summarizes child status with precedence approval > input > continuation > error > running > unread > null', () => {
    const unread = (s: DaemonSessionSummary) => s.sessionId === 'unread-child';
    const idleChild = session('idle', 'p');
    const bgContinuationChild = session('bg-cont', 'p', {
      needsContinuation: true,
      backgroundTurn: {
        turnId: 'bg-turn',
        taskId: 'bg-task',
        kind: 'agent',
        startedAt: 0,
      },
    });
    const unreadChild = session('unread-child', 'p');
    const runningChild = session('running', 'p', { hasActivePrompt: true });
    const bgRunningChild = session('bg', 'p', {
      hasRunningBackgroundTasks: true,
    });
    const errorChild = session('err', 'p', { hasTurnError: true });
    const continuationChild = session('cont', 'p', {
      needsContinuation: true,
      hasTurnError: true,
    });
    const inputChild = session('input', 'p', {
      isWaitingForUserQuestion: true,
    });
    const approvalChild = session('approval', 'p', {
      isWaitingForPermission: true,
    });

    expect(
      summarizeSessionTreeChildStatus([idleChild, bgContinuationChild], unread)
        .status,
    ).toBeNull();
    expect(
      summarizeSessionTreeChildStatus([idleChild, unreadChild], unread).status,
    ).toBe('unread');
    expect(
      summarizeSessionTreeChildStatus([unreadChild, bgRunningChild], unread)
        .status,
    ).toBe('running');
    expect(
      summarizeSessionTreeChildStatus([unreadChild, runningChild], unread)
        .status,
    ).toBe('running');
    expect(
      summarizeSessionTreeChildStatus([runningChild, errorChild], unread)
        .status,
    ).toBe('error');
    expect(
      summarizeSessionTreeChildStatus([errorChild, continuationChild], unread)
        .status,
    ).toBe('continuation');
    expect(
      summarizeSessionTreeChildStatus([continuationChild, inputChild], unread)
        .status,
    ).toBe('input');
    expect(
      summarizeSessionTreeChildStatus([inputChild, approvalChild], unread)
        .status,
    ).toBe('approval');

    const rows = buildSessionTree([session('p'), unreadChild, inputChild], {
      isSessionUnread: unread,
    });
    expect(rows[0]!.childStatus).toBe('input');
    expect(rows[0]!.childStatusCounts).toEqual({
      total: 2,
      running: 0,
      approval: 0,
      input: 1,
      continuation: 0,
      error: 0,
      unread: 1,
      idle: 0,
    });
  });

  it('computes mutually exclusive childStatusCounts summing to total and attaches them only to parents', () => {
    const unreadIds = new Set(['u-1', 'u-2']);
    const children = [
      session('r-1', 'p', { hasActivePrompt: true }),
      session('r-2', 'p', { hasRunningBackgroundTasks: true }),
      session('a-1', 'p', {
        isWaitingForPermission: true,
        hasActivePrompt: true,
      }),
      session('q-1', 'p', { isWaitingForUserQuestion: true }),
      session('e-1', 'p', { hasTurnError: true }),
      session('u-1', 'p'),
      session('u-2', 'p'),
      session('i-1', 'p'),
      session('i-2', 'p'),
      session('i-3', 'p'),
    ];
    const summary = summarizeSessionTreeChildStatus(children, (s) =>
      unreadIds.has(s.sessionId),
    );
    expect(summary).toEqual({
      status: 'approval',
      count: 1,
      counts: {
        total: 10,
        running: 2,
        approval: 1,
        input: 1,
        continuation: 0,
        error: 1,
        unread: 2,
        idle: 3,
      },
    });
    const { total, ...buckets } = summary.counts;
    expect(Object.values(buckets).reduce((sum, n) => sum + n, 0)).toBe(total);

    const rows = buildSessionTree(
      [session('solo'), session('p'), ...children],
      {
        isSessionUnread: (s) => unreadIds.has(s.sessionId),
      },
    );
    expect(rows[0]!.childStatusCounts).toBeUndefined();
    expect(rows[1]!.childStatusCounts).toEqual(summary.counts);
  });

  it('rejects invalid childStatusCounts shapes and bucket sums', () => {
    const valid = {
      total: 3,
      running: 1,
      approval: 0,
      input: 0,
      continuation: 0,
      error: 1,
      unread: 0,
      idle: 1,
    };
    expect(isValidSessionTreeChildStatusCounts(valid, 3)).toBe(true);
    expect(isValidSessionTreeChildStatusCounts(valid, 4)).toBe(false);
    expect(isValidSessionTreeChildStatusCounts(undefined, 3)).toBe(false);
    expect(
      isValidSessionTreeChildStatusCounts({ ...valid, running: -1 }, 3),
    ).toBe(false);
    expect(
      isValidSessionTreeChildStatusCounts({ ...valid, running: Number.NaN }, 3),
    ).toBe(false);
    expect(
      isValidSessionTreeChildStatusCounts({ ...valid, running: 1.5 }, 3),
    ).toBe(false);
    // Buckets sum to 4 while total claims 3.
    expect(isValidSessionTreeChildStatusCounts({ ...valid, idle: 2 }, 3)).toBe(
      false,
    );
  });

  it('rolls up generic needsContinuation children without a scheduled-task id set', () => {
    const goal = {
      status: 'complete',
      objective: 'done',
      updatedAt: '2026-01-01',
    } as const;
    const rows = buildSessionTree([
      session('parent'),
      session('continuation-child', 'parent', {
        needsContinuation: true,
        goal,
      }),
      session('idle-child', 'parent', { goal }),
    ]);
    expect(rows[0]!.childStatus).toBe('continuation');
    expect(rows[0]!.childStatusCount).toBe(1);
    expect(rows[0]!.completedChildGoals).toBeUndefined();
    expect(rows[0]!.childStatusCounts).toEqual({
      total: 2,
      running: 0,
      approval: 0,
      input: 0,
      continuation: 1,
      error: 0,
      unread: 0,
      idle: 1,
    });

    const guarded = buildSessionTree([
      session('parent-running'),
      session('running-continuation', 'parent-running', {
        needsContinuation: true,
        hasActivePrompt: true,
      }),
      session('background-continuation', 'parent-running', {
        needsContinuation: true,
        backgroundTurn: true,
      }),
    ]);
    expect(guarded[0]!.childStatusCounts).toMatchObject({
      total: 2,
      running: 1,
      continuation: 0,
      idle: 1,
    });

    const errored = buildSessionTree([
      session('parent-error'),
      session('failed-continuation', 'parent-error', {
        needsContinuation: true,
        hasTurnError: true,
      }),
    ]);
    expect(errored[0]!.childStatus).toBe('continuation');
    expect(errored[0]!.childStatusCounts).toMatchObject({
      total: 1,
      continuation: 1,
      error: 0,
    });

    const explicitContinuation = summarizeSessionTreeChildStatus(
      [
        session('explicit-error', 'run', {
          needsContinuation: true,
          hasTurnError: true,
        }),
      ],
      undefined,
      new Set(['explicit-error']),
    );
    expect(explicitContinuation.counts).toMatchObject({
      total: 1,
      continuation: 1,
      error: 0,
    });

    const explicitGuarded = summarizeSessionTreeChildStatus(
      [
        session('explicit-running', 'run', {
          hasActivePrompt: true,
        }),
        session('explicit-background', 'run', {
          backgroundTurn: true,
        }),
      ],
      undefined,
      new Set(['explicit-running', 'explicit-background']),
    );
    expect(explicitGuarded.counts).toMatchObject({
      total: 2,
      running: 1,
      continuation: 0,
      idle: 1,
    });
  });

  it('keeps activeWorkState unknown and unsupported children out of idle and hides goal completion', () => {
    const goal = {
      status: 'complete',
      objective: 'done',
      updatedAt: '2026-01-01',
    } as const;
    const rows = buildSessionTree([
      session('parent-unknown'),
      session('unknown-child', 'parent-unknown', {
        activeWorkState: 'unknown',
        goal,
      }),
      session('unsupported-child', 'parent-unknown', {
        activeWorkState: 'unsupported',
        goal,
      }),
      session('idle-goal-child', 'parent-unknown', { goal }),
    ]);
    expect(rows[0]!.childStatus).toBeNull();
    expect(rows[0]!.completedChildGoals).toBeUndefined();
    expect(rows[0]!.childStatusCounts).toEqual({
      total: 3,
      running: 0,
      approval: 0,
      input: 0,
      continuation: 0,
      error: 0,
      unread: 0,
      idle: 1,
      unknown: 2,
    });
    expect(
      isValidSessionTreeChildStatusCounts(rows[0]!.childStatusCounts, 3),
    ).toBe(true);
    expect(
      isValidSessionTreeChildStatusCounts(
        { ...rows[0]!.childStatusCounts!, unknown: 3 },
        3,
      ),
    ).toBe(false);
  });

  it('uses pendingInteractions fallback only while attention flags are undefined', () => {
    expect(
      resolveSessionAttention(
        session('permission', undefined, {
          pendingInteractions: [
            {
              kind: 'permission',
              requestId: 'req',
              createdAt: '2026-01-01T00:00:00Z',
              action: { title: 'run_shell_command' },
              options: [],
            },
          ],
        }),
      ),
    ).toBe('approval');
    expect(
      resolveSessionAttention(
        session('question', undefined, { pendingInteractionCount: 1 }),
      ),
    ).toBe('input');
    expect(
      resolveSessionAttention(
        session('resolved', undefined, {
          isWaitingForPermission: false,
          isWaitingForUserQuestion: false,
          pendingInteractionCount: 1,
        }),
      ),
    ).toBeNull();
  });

  it('classifies exact continuationSessionIds in one pass without stealing unrelated idle children', () => {
    const errorAndCont = session('c-1', 'run-1', {
      hasTurnError: true,
      needsContinuation: true,
    });
    const pureIdle = session('c-2', 'run-1');
    const summary = summarizeSessionTreeChildStatus(
      [errorAndCont, pureIdle],
      undefined,
      new Set(['c-1']),
    );
    expect(summary).toEqual({
      status: 'continuation',
      count: 1,
      counts: {
        total: 2,
        running: 0,
        approval: 0,
        input: 0,
        continuation: 1,
        error: 0,
        unread: 0,
        idle: 1,
      },
    });
  });

  it('counts, slices, and indexes expanded trees by top-level root budget', () => {
    const rows = buildSessionTree(
      [
        session('r0'),
        session('r1'),
        session('r2'),
        session('r3'),
        session('r4'),
        session('c4-1', 'r4'),
        session('c4-2', 'r4'),
        session('r5'),
      ],
      { expandedParentIds: new Set(['r4']) },
    );

    expect(countSessionTreeRoots(rows)).toBe(6);
    expect(ids(sliceSessionTreeRows(rows, 5))).toEqual([
      'r0:0',
      'r1:0',
      'r2:0',
      'r3:0',
      'r4:0',
      'c4-1:1',
      'c4-2:1',
    ]);
    expect(sliceSessionTreeRows(rows, 0)).toEqual([]);
    expect(findSessionTreeRootIndex(rows, (s) => s.sessionId === 'c4-2')).toBe(
      4,
    );
    expect(findSessionTreeRootIndex(rows, (s) => s.sessionId === 'r5')).toBe(5);
    expect(
      findSessionTreeRootIndex(rows, (s) => s.sessionId === 'missing'),
    ).toBe(-1);
  });

  it('widens effective preview root budget to reveal an active child beyond the base limit without dropping Show more', () => {
    const rows = buildSessionTree(
      [
        session('r0'),
        session('r1'),
        session('r2'),
        session('r3'),
        session('r4'),
        session('r5'),
        session('c5-active', 'r5'),
        session('r6'),
      ],
      { forceExpandedParentIds: new Set(['r5']) },
    );

    expect(resolveSessionTreeVisibleRootCount(rows, 5, 'c5-active')).toBe(6);
    expect(resolveSessionTreeVisibleRootCount(rows, 5, 'r1')).toBe(5);
    expect(resolveSessionTreeVisibleRootCount(rows, 5, 'missing')).toBe(5);
    expect(resolveSessionTreeVisibleRootCount(rows, 5, undefined)).toBe(5);
    expect(
      resolveSessionTreeVisibleRootCount(rows, 5, undefined, 'c5-active'),
    ).toBe(6);
    expect(
      resolveSessionTreeVisibleRootCount(
        rows,
        5,
        undefined,
        undefined,
        'c5-active',
      ),
    ).toBe(6);

    const preview = resolveSessionTreePreview({
      rows,
      baseRootLimit: 5,
      activeSessionId: 'c5-active',
      canLimit: true,
    });
    expect(preview.rootCount).toBe(7);
    expect(preview.visibleCount).toBe(6);
    expect(preview.previewLimited).toBe(true);
    expect(ids(preview.displayedRows)).toEqual([
      'r0:0',
      'r1:0',
      'r2:0',
      'r3:0',
      'r4:0',
      'r5:0',
      'c5-active:1',
    ]);

    const focusedPreview = resolveSessionTreePreview({
      rows,
      baseRootLimit: 5,
      activeSessionId: undefined,
      focusedSessionId: 'c5-active',
      canLimit: true,
    });
    expect(focusedPreview.visibleCount).toBe(6);
    expect(ids(focusedPreview.displayedRows)).toEqual(
      ids(preview.displayedRows),
    );

    const menuPreview = resolveSessionTreePreview({
      rows,
      baseRootLimit: 5,
      activeSessionId: undefined,
      menuAnchorSessionId: 'c5-active',
      canLimit: true,
    });
    expect(menuPreview.visibleCount).toBe(6);
    expect(ids(menuPreview.displayedRows)).toEqual(ids(preview.displayedRows));
  });
});

describe('session tree stack ordering', () => {
  const pr = (number: number, head: string, base?: string) => ({
    number,
    url: `https://github.com/o/r/pull/${number}`,
    headRefName: head,
    ...(base ? { baseRefName: base } : {}),
  });
  const page = [
    session('parent'),
    session('c', 'parent', { prs: [pr(103, 'feat/c', 'feat/b')] }),
    session('plain', 'parent'),
    session('b', 'parent', { prs: [pr(102, 'feat/b', 'feat/a')] }),
    session('a', 'parent', { prs: [pr(101, 'feat/a')] }),
  ];

  it('orders stacked children bottom to top and pins unrelated children to their own slot', () => {
    const stacks = deriveSessionStacks(page);
    const rows = buildSessionTree(page, {
      expandedParentIds: new Set(['parent']),
      stacks,
    });

    expect(ids(rows)).toEqual(['parent:0', 'a:1', 'plain:1', 'b:1', 'c:1']);
    expect(rows.map((row) => row.stack?.stackPosition ?? null)).toEqual([
      null,
      1,
      null,
      2,
      3,
    ]);
    expect(rows[rows.length - 1]!.isLastChild).toBe(true);
    expect(rows.slice(1).every((row) => row.depth === 1)).toBe(true);
  });

  it('keeps the page order when no stack map is supplied', () => {
    const rows = buildSessionTree(page, {
      expandedParentIds: new Set(['parent']),
    });

    expect(ids(rows)).toEqual(['parent:0', 'c:1', 'plain:1', 'b:1', 'a:1']);
    expect(rows.every((row) => row.stack === undefined)).toBe(true);
  });

  it('carries stack info on a top-level row without changing its depth', () => {
    const topLevel = [
      session('a', undefined, { prs: [pr(101, 'feat/a')] }),
      session('b', undefined, { prs: [pr(102, 'feat/b', 'feat/a')] }),
    ];
    const rows = buildSessionTree(topLevel, {
      stacks: deriveSessionStacks(topLevel),
    });

    expect(ids(rows)).toEqual(['a:0', 'b:0']);
    expect(rows.map((row) => row.stack?.stackSize)).toEqual([2, 2]);
  });
});

describe('session tree expansion storage', () => {
  it('round-trips expanded parent ids per storage id', () => {
    writeSessionTreeExpanded('ws-a', new Set(['p1', 'p2']));

    expect([...readSessionTreeExpanded('ws-a')].sort()).toEqual(['p1', 'p2']);
    expect([...readSessionTreeExpanded('ws-b')]).toEqual([]);
  });

  it('ignores malformed stored values', () => {
    window.localStorage.setItem(
      'qwen.web-shell.sidebar.session-tree-expanded:ws-a',
      '{"not":"an array"}',
    );

    expect([...readSessionTreeExpanded('ws-a')]).toEqual([]);
  });
});
