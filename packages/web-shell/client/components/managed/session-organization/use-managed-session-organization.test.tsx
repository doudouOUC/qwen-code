/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushReact } from '../../../test/reactHarness';
import type {
  ManagedAgentProvider,
  ManagedAgentSessionSummary,
  ManagedAgentWorkspace,
  ManagedSessionGroup,
} from '../managed-agent-provider';
import {
  useManagedSessionOrganization,
  type ManagedSessionOrganizationHandle,
} from './use-managed-session-organization';

function makeSession(
  id: string,
  overrides: Partial<ManagedAgentSessionSummary> = {},
): ManagedAgentSessionSummary {
  return {
    sessionId: id,
    title: `Session ${id}`,
    workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
    createdAt: 1000,
    admittedAt: 1000,
    updatedAt: 1000,
    phase: 'completed',
    runtimeReady: false,
    runtimeState: 'unknown',
    capabilities: {
      canSend: true,
      canCancel: false,
      sessionOrganization: true,
    },
    ...overrides,
  };
}

function makeWorkspace(id: string): ManagedAgentWorkspace {
  return {
    workspaceId: id,
    displayName: `Workspace ${id}`,
    defaultCwdRelative: '.',
    state: 'active',
    canCreateSession: true,
  } as ManagedAgentWorkspace;
}

describe('useManagedSessionOrganization', () => {
  let container: HTMLDivElement;
  let root: Root;
  let current: ManagedSessionOrganizationHandle;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderHarness(props: {
    provider: ManagedAgentProvider;
    serverSupported: boolean;
    workspaces: ManagedAgentWorkspace[];
    sessions: ManagedAgentSessionSummary[];
    onPatchSession: (
      id: string,
      apply: (s: ManagedAgentSessionSummary) => ManagedAgentSessionSummary,
    ) => void;
    onClearGroupFromSessions: (wsId: string, grpId: string) => void;
    onError: (kind: string, error: unknown) => void;
  }) {
    function Harness() {
      current = useManagedSessionOrganization({
        provider: props.provider,
        clientId: 'client-1',
        archiveState: 'unarchived',
        serverSupported: props.serverSupported,
        workspaces: props.workspaces,
        sessions: props.sessions,
        revision: 0,
        onPatchSession: props.onPatchSession,
        onClearGroupFromSessions: props.onClearGroupFromSessions,
        onError: props.onError,
      });
      return null;
    }
    act(() => root.render(<Harness />));
  }

  it('makes no network calls when server capability is absent', async () => {
    const listSessions = vi.fn();
    const listGroups = vi.fn();
    const provider = {
      storageKey: 'test',
      listSessions,
      organization: { listGroups },
    } as unknown as ManagedAgentProvider;

    renderHarness({
      provider,
      serverSupported: false,
      workspaces: [makeWorkspace('ws-1')],
      sessions: [makeSession('s-1')],
      onPatchSession: vi.fn(),
      onClearGroupFromSessions: vi.fn(),
      onError: vi.fn(),
    });
    await flushReact();

    expect(current.supported).toBe(false);
    expect(current.pinnedSessions).toEqual([]);
    expect(current.groupsByWorkspace.size).toBe(0);
    expect(listSessions).not.toHaveBeenCalled();
    expect(listGroups).not.toHaveBeenCalled();
  });

  it('loads pinned sessions older than page 1 and workspace groups in order', async () => {
    const oldPinned = makeSession('s-old-pin', {
      isPinned: true,
      pinnedAt: '2027-01-01T00:00:00.000Z',
    });
    const newPinned = makeSession('s-new-pin', {
      isPinned: true,
      pinnedAt: '2027-01-02T00:00:00.000Z',
    });
    const groups: ManagedSessionGroup[] = [
      {
        id: 'g-2',
        name: 'Beta',
        color: 'green',
        order: 2,
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
      {
        id: 'g-1',
        name: 'Alpha',
        color: 'blue',
        order: 1,
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    ];
    const listSessions = vi.fn().mockResolvedValue({
      sessions: [oldPinned],
    });
    const listGroups = vi.fn().mockResolvedValue({
      groups,
      colorOptions: ['red', 'orange', 'yellow', 'green', 'blue', 'purple'],
    });
    const provider = {
      storageKey: 'test',
      lifecycle: {},
      listSessions,
      organization: { listGroups },
    } as unknown as ManagedAgentProvider;

    renderHarness({
      provider,
      serverSupported: true,
      workspaces: [makeWorkspace('ws-1')],
      sessions: [newPinned, makeSession('s-unpinned')],
      onPatchSession: vi.fn(),
      onClearGroupFromSessions: vi.fn(),
      onError: vi.fn(),
    });
    await flushReact();

    expect(listSessions).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'organized',
        group: 'pinned',
        archiveState: 'unarchived',
      }),
    );
    expect(current.pinnedSessions.map((s) => s.sessionId)).toEqual([
      's-old-pin',
      's-new-pin',
    ]);
    expect(current.groupsByWorkspace.get('ws-1')?.map((g) => g.id)).toEqual([
      'g-1',
      'g-2',
    ]);
  });

  it('mutates pin, group, color, and workspace groups while reconciling sessions', async () => {
    const target = makeSession('s-1');
    const createdGroup: ManagedSessionGroup = {
      id: 'g-new',
      name: 'Release',
      color: '#3366ff',
      order: 0,
      createdAt: '2027-01-02T00:00:00.000Z',
      updatedAt: '2027-01-02T00:00:00.000Z',
    };
    const updateSession = vi.fn().mockResolvedValue({
      sessionId: 's-1',
      isPinned: true,
      pinnedAt: '2027-01-03T00:00:00.000Z',
      groupId: 'g-new',
      color: null,
      updatedAt: '2027-01-03T00:00:00.000Z',
    });
    const createGroup = vi.fn().mockResolvedValue(createdGroup);
    const updateGroup = vi.fn().mockResolvedValue({
      ...createdGroup,
      name: 'Release v2',
    });
    const deleteGroup = vi.fn().mockResolvedValue(true);
    const onPatchSession = vi.fn();
    const onClearGroupFromSessions = vi.fn();
    const onError = vi.fn();

    const provider = {
      storageKey: 'test',
      listSessions: vi.fn().mockResolvedValue({ sessions: [] }),
      organization: {
        listGroups: vi.fn().mockResolvedValue({ groups: [], colorOptions: [] }),
        updateSession,
        createGroup,
        updateGroup,
        deleteGroup,
      },
    } as unknown as ManagedAgentProvider;

    renderHarness({
      provider,
      serverSupported: true,
      workspaces: [makeWorkspace('ws-1')],
      sessions: [target],
      onPatchSession,
      onClearGroupFromSessions,
      onError,
    });
    await flushReact();

    await act(async () => {
      await current.createGroup('ws-1', 'Release', '#3366ff', target);
    });
    expect(createGroup).toHaveBeenCalledWith(
      'ws-1',
      { name: 'Release', color: '#3366ff' },
      { clientId: 'client-1' },
    );
    expect(updateSession).toHaveBeenCalledWith(
      's-1',
      { groupId: 'g-new', color: null },
      { clientId: 'client-1' },
    );
    expect(onPatchSession).toHaveBeenCalled();

    await act(async () => {
      await current.updateGroup('ws-1', 'g-new', { name: 'Release v2' });
    });
    expect(current.groupsByWorkspace.get('ws-1')?.[0]?.name).toBe('Release v2');

    await act(async () => {
      await current.deleteGroup('ws-1', 'g-new');
    });
    expect(current.groupsByWorkspace.get('ws-1')).toEqual([]);
    expect(onClearGroupFromSessions).toHaveBeenCalledWith('ws-1', 'g-new');
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not leak an archived session into unarchived pinnedSessions when pinned from archived panel', async () => {
    const archived = makeSession('s-arch', {
      lifecycleStatus: 'archived',
      isPinned: false,
    });
    const updateSession = vi.fn().mockResolvedValue({
      sessionId: 's-arch',
      isPinned: true,
      pinnedAt: '2027-01-03T00:00:00.000Z',
      groupId: null,
      color: null,
      updatedAt: '2027-01-03T00:00:00.000Z',
    });
    const onPatchSession = vi.fn();
    const provider = {
      storageKey: 'test',
      lifecycle: {},
      listSessions: vi.fn().mockResolvedValue({ sessions: [] }),
      organization: {
        listGroups: vi.fn().mockResolvedValue({ groups: [], colorOptions: [] }),
        updateSession,
      },
    } as unknown as ManagedAgentProvider;

    renderHarness({
      provider,
      serverSupported: true,
      workspaces: [makeWorkspace('ws-1')],
      sessions: [],
      onPatchSession,
      onClearGroupFromSessions: vi.fn(),
      onError: vi.fn(),
    });
    await flushReact();

    await act(async () => {
      await current.togglePin(archived);
    });
    expect(onPatchSession).toHaveBeenCalledWith('s-arch', expect.any(Function));
    expect(current.pinnedSessions).toEqual([]);
  });

  it('follows nextCursor continuation when loading more than one page of pinned sessions', async () => {
    const page1Pinned = makeSession('s-pin-1', {
      isPinned: true,
      pinnedAt: '2027-01-01T00:00:00.000Z',
    });
    const page2Pinned = makeSession('s-pin-2', {
      isPinned: true,
      pinnedAt: '2027-01-02T00:00:00.000Z',
    });
    const listSessions = vi
      .fn()
      .mockResolvedValueOnce({
        sessions: [page1Pinned],
        nextCursor: 'cursor-page-2',
      })
      .mockResolvedValueOnce({
        sessions: [page2Pinned],
      });
    const provider = {
      storageKey: 'test',
      lifecycle: {},
      listSessions,
      organization: {
        listGroups: vi.fn().mockResolvedValue({ groups: [], colorOptions: [] }),
      },
    } as unknown as ManagedAgentProvider;

    renderHarness({
      provider,
      serverSupported: true,
      workspaces: [makeWorkspace('ws-1')],
      sessions: [],
      onPatchSession: vi.fn(),
      onClearGroupFromSessions: vi.fn(),
      onError: vi.fn(),
    });
    await flushReact();

    expect(listSessions).toHaveBeenCalledTimes(2);
    expect(listSessions).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        view: 'organized',
        group: 'pinned',
        cursor: 'cursor-page-2',
      }),
    );
    expect(current.pinnedSessions.map((s) => s.sessionId)).toEqual([
      's-pin-1',
      's-pin-2',
    ]);
  });
});
