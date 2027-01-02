// @vitest-environment jsdom
/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type {
  ManagedAgentPendingAction,
  ManagedAgentProvider,
  ManagedAgentSessionSummary,
} from './managed-agent-provider';
import { ManagedSessionsPage } from './ManagedSessionsPage';
import { ManagedGatewayContext } from './ManagedStandaloneSidebar';
import { stubMatchMedia } from './managed-right-panel.test-helpers';
import {
  emptyManagedEventStream,
  makeManagedSessionSummary as summary,
  makeManagedSessionTranscript as transcript,
} from './managed-sessions-page.test-helpers';

vi.mock('@qwen-code/web-shell/daemon-react-sdk', () => ({
  useWorkspace: () => ({ capabilities: { features: [] } }),
  isAgentTool: () => false,
}));
vi.mock('../MessageList', () => ({ MessageList: () => null }));
vi.mock('../ChatEditor', async () => {
  const React = await import('react');
  return {
    ChatEditor: React.forwardRef(function MockChatEditor(_props, ref) {
      React.useImperativeHandle(
        ref,
        () =>
          ({
            focus: () => {},
            getInlineTagPlacements: () => [],
            getInlineTags: () => [],
            getReplyQuotes: () => [],
            getTags: () => [],
            getText: () => '',
            hasAttachments: () => false,
            hasInput: () => false,
            setText: () => {},
          }) as never,
      );
      return <textarea />;
    }),
  };
});

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  stubMatchMedia(true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function actionQueueBar() {
  return container.querySelector('[data-web-shell-session-action-queue]');
}

function todoButton() {
  return container.querySelector<HTMLButtonElement>(
    '[data-web-shell-session-action-queue] button:nth-of-type(2)',
  )!;
}

function allButton() {
  return container.querySelector<HTMLButtonElement>(
    '[data-web-shell-session-action-queue] button:nth-of-type(1)',
  )!;
}

function needsMeSection() {
  return container.querySelector('section[aria-label="Needs me"]');
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function createProvider(options: {
  listSessions: ManagedAgentProvider['listSessions'];
  getSession?: ManagedAgentProvider['getSession'];
  listActions?: () => Promise<ManagedAgentPendingAction[]>;
  lifecycle?: boolean;
}): ManagedAgentProvider {
  return {
    storageKey: 'test-managed',
    workspaceBinding: {
      agentId: 'agent-1',
      list: vi.fn().mockResolvedValue({
        supported: true,
        data: [{ workspaceId: 'ws-1', displayName: 'Workspace One' }],
      }),
      get: vi.fn(),
      createEmpty: vi.fn(),
    },
    lifecycle: options.lifecycle ?? true,
    listSessions: options.listSessions,
    getSession:
      options.getSession ??
      vi.fn(async (id: string) =>
        summary(id, { workspace: { workspaceId: 'ws-1', cwdRelative: '.' } }),
      ),
    createSession: vi.fn(),
    getTranscript: vi.fn(async () => transcript([])),
    openEventStream: vi.fn(() => emptyManagedEventStream()),
    sendMessage: vi.fn(),
    cancelTurn: vi.fn(),
    ...(options.listActions
      ? {
          actions: {
            listPending: vi.fn(options.listActions),
            respond: vi.fn(),
          },
        }
      : {}),
  } as unknown as ManagedAgentProvider;
}

async function renderStandalone(
  provider: ManagedAgentProvider,
  overrides: Partial<React.ComponentProps<typeof ManagedSessionsPage>> = {},
) {
  await act(async () => {
    root.render(
      <I18nProvider language="en">
        <ManagedGatewayContext.Provider value={true}>
          <ManagedSessionsPage
            managedAgentProvider={provider}
            onSelectSession={vi.fn()}
            {...overrides}
          />
        </ManagedGatewayContext.Provider>
      </I18nProvider>,
    );
  });
  await flush();
}

describe('ManagedSessionsPage standalone action queue filters', () => {
  it('avoids extra scans on All, paginates across cursors on Needs me, retries partial errors, and hides in Archived', async () => {
    let failPage2 = true;
    const page1 = [
      summary('s-1', {
        title: 'First Needs Approval',
        pendingApproval: true,
        workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
      }),
      summary('s-idle', {
        title: 'Quiet Session',
        workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
      }),
    ];
    const page2 = [
      summary('s-51', {
        title: 'Page Two Failure',
        phase: 'failed',
        workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
      }),
    ];
    const listSessions = vi.fn(
      async (req?: { cursor?: string; archiveState?: string }) => {
        if (req?.archiveState === 'archived') {
          return { sessions: [] };
        }
        if (req?.cursor === 'cursor-2') {
          if (failPage2) throw new Error('page2 down');
          return { sessions: page2 };
        }
        return { sessions: page1, nextCursor: 'cursor-2' };
      },
    );
    const onSelectSession = vi.fn();
    const provider = createProvider({ listSessions });

    await renderStandalone(provider, { onSelectSession });

    // Initial page load happened once; no action-queue pagination on All.
    expect(actionQueueBar()).not.toBeNull();
    expect(listSessions).toHaveBeenCalledTimes(1);
    expect(todoButton().getAttribute('aria-description')).toBe('1+');

    // Switch to Needs me: walks page 1 + page 2 (which fails → partial + Retry).
    await act(async () => todoButton().click());
    await flush();
    expect(needsMeSection()?.textContent).toContain('Only loaded');
    expect(needsMeSection()?.textContent).toContain('First Needs Approval');
    expect(needsMeSection()?.textContent).not.toContain('Quiet Session');
    expect(todoButton().getAttribute('aria-description')).toBe('1+');

    // Retry succeeds across both pages and surfaces session from page 2.
    failPage2 = false;
    const retryBtn = [...needsMeSection()!.querySelectorAll('button')].find(
      (b) => b.textContent === 'Retry',
    )!;
    expect(retryBtn).toBeDefined();
    await act(async () => retryBtn.click());
    await flush();
    expect(needsMeSection()?.textContent).not.toContain('Only loaded');
    expect(todoButton().getAttribute('aria-description')).toBe('2');
    expect(needsMeSection()?.textContent).toContain('Page Two Failure');

    // Clicking a filtered row navigates to the session with workspaceId.
    const page2Btn = [...needsMeSection()!.querySelectorAll('li button')].find(
      (b) => b.textContent?.includes('Page Two Failure'),
    )!;
    await act(async () => page2Btn.click());
    expect(onSelectSession).toHaveBeenCalledWith('s-51', 'ws-1');

    // Switching back to All restores the normal workspace session tree.
    await act(async () => allButton().click());
    expect(needsMeSection()).toBeNull();

    // Switching to Archived hides the action-queue filter bar.
    const archivedBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Archived',
    )!;
    await act(async () => archivedBtn.click());
    await flush();
    expect(actionQueueBar()).toBeNull();
  });

  it('overlays active-session live actions when list/get omit pendingApproval and refreshes idle→attention on poll', async () => {
    let sessions: ManagedAgentSessionSummary[] = [
      summary('s-active', {
        title: 'Active Task',
        workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
        capabilities: { canSend: true, canCancel: false, actions: true },
      }),
      summary('s-bg', {
        title: 'Background Task',
        workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
      }),
    ];
    let liveActions: ManagedAgentPendingAction[] = [
      {
        actionId: 'act-1',
        sessionId: 's-active',
        turnId: 't-1',
        toolName: 'run_shell_command',
        kind: 'approval',
        inputRevision: 1,
        policyRevision: 1,
        expiresAt: Date.now() + 120_000,
        options: [{ id: 'approve', label: 'Allow', kind: 'allow_once' }],
      } as ManagedAgentPendingAction,
    ];
    const listSessions = vi.fn(async () => ({ sessions }));
    const provider = createProvider({
      listSessions,
      getSession: vi.fn(async () => sessions[0]!),
      listActions: async () => liveActions,
    });

    await renderStandalone(provider, { sessionId: 's-active' });

    // Even though listSessions & getSession both omitted pendingApproval, live
    // approvals overlay keeps the active session in Needs me.
    await act(async () => todoButton().click());
    await flush();
    expect(needsMeSection()?.textContent).toContain('Active Task');
    expect(needsMeSection()?.textContent).toContain('Approval');
    expect(needsMeSection()?.textContent).not.toContain('Background Task');

    // Background session transitions from idle → pendingQuestion while filtered.
    sessions = [
      sessions[0]!,
      summary('s-bg', {
        title: 'Background Task',
        pendingQuestion: true,
        workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
      }),
    ];
    liveActions = [];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await flush();
    expect(needsMeSection()?.textContent).toContain('Background Task');
    expect(needsMeSection()?.textContent).toContain('Input');

    // Pausing when document.hidden stops background polls; returning visible refreshes immediately.
    const callsBeforeHidden = listSessions.mock.calls.length;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => true,
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(listSessions.mock.calls.length).toBe(callsBeforeHidden);

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => false,
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    expect(listSessions.mock.calls.length).toBeGreaterThan(callsBeforeHidden);
  });
});
