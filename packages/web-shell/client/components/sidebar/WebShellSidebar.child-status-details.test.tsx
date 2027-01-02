// @vitest-environment jsdom
/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent } from '@testing-library/react';
import type { DaemonSessionSummary } from '@qwen-code/sdk/daemon';
import {
  clickSidebarElement as click,
  createSidebarMocks,
  DAEMON_APPROVAL_MODES,
  flushSidebar,
  installSidebarDomShims,
  makeSidebarSession as makeSession,
  sidebarSessionPage,
  useResolvedWebShellSessions,
  useSidebarSessionCatalogQuery,
} from '../../test/sidebarHarness';
import { WebShellPortalRootContext } from '../../portalRoot';

const mocks = createSidebarMocks({
  colorOptions: ['red', 'orange', 'yellow', 'green', 'blue', 'purple'],
  searchWorkspaceSessions: true,
  connection: { capabilities: undefined },
});
const {
  connection,
  workspace,
  workspaceActions,
  active,
  pinned,
  archived,
  refreshSessionCatalogQueries,
  useSessionCatalogQueries,
  loadSession,
} = mocks;

const sessionCatalogController = {
  refreshQueries: refreshSessionCatalogQueries,
  invalidateWorkspace: vi.fn(),
  refreshWorkspace: vi.fn(),
  renamed: vi.fn(),
  toggleSessionPinned: vi.fn(),
};

vi.mock('@qwen-code/web-shell/daemon-react-sdk', () => ({
  DAEMON_APPROVAL_MODES,
  useConnection: () => mocks.connection,
  useActions: () => mocks.actions,
  useWorkspace: () => mocks.workspace,
  useWorkspaceActions: () => mocks.workspaceActions,
  useChannels: () => mocks.channels,
  useSessions: (options?: { archiveState?: string; group?: string }) =>
    sidebarSessionPage(mocks, options),
}));

vi.mock('../../session-catalog/session-catalog-hooks', () => ({
  useWebShellSessions: (options?: {
    enabled?: boolean;
    archiveState?: string;
    group?: string;
  }) => useResolvedWebShellSessions(mocks, options),
  useSessionCatalogController: () => sessionCatalogController,
  useSessionCatalogPolling: () => undefined,
  useSessionCatalogQuery: (
    client: typeof mocks.workspace.client,
    query: { workspaceCwd: string; options?: Record<string, unknown> },
    options: { autoLoad?: boolean; enabled?: boolean },
  ) => useSidebarSessionCatalogQuery(client, query, options),
  useSessionCatalogQueries,
}));

const { I18nProvider } = await import('../../i18n');
const { WebShellSidebar } = await import('./WebShellSidebar');

installSidebarDomShims();

const flatCapabilities = {
  qwenCodeVersion: '1.2.3',
  features: [] as string[],
};

let root: Root;
let container: HTMLDivElement;
let portalRoot: HTMLDivElement;

function renderSidebar(): void {
  act(() => {
    root.render(
      <WebShellPortalRootContext.Provider value={portalRoot}>
        <I18nProvider language="en">
          <WebShellSidebar
            collapsed={false}
            onCollapsedChange={() => {}}
            onOpenSettings={() => {}}
            onOpenDaemonStatus={() => {}}
            onOpenScheduledTasks={() => {}}
            onOpenGoals={() => {}}
            onOpenSessions={() => {}}
            onOpenSplitView={() => {}}
            onNewSession={() => false}
            onLoadSession={loadSession}
            onError={() => {}}
          />
        </I18nProvider>
      </WebShellPortalRootContext.Provider>,
    );
  });
}

function rowOf(label: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('[role="button"]')].find(
    (candidate) => candidate.textContent?.includes(label),
  );
}

async function openDetailsDialog(label: string): Promise<HTMLElement> {
  const trigger = rowOf(label)?.querySelector<HTMLButtonElement>(
    'button[aria-label="More actions"]',
  );
  expect(trigger).toBeDefined();
  await act(async () => {
    trigger!.focus();
    fireEvent.pointerDown(trigger!, { button: 0, pointerType: 'mouse' });
    fireEvent.click(trigger!);
    await flushSidebar();
  });
  const menu = portalRoot.querySelector<HTMLElement>('[role="menu"]');
  expect(menu).not.toBeNull();
  const detailsItem = Array.from(
    menu!.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((el) => el.textContent?.trim() === 'Session details');
  expect(detailsItem).toBeDefined();
  await act(async () => {
    click(detailsItem!);
    await flushSidebar();
  });
  const dialog = portalRoot.querySelector<HTMLElement>(
    '[data-web-shell-session-details-dialog]',
  );
  expect(dialog).not.toBeNull();
  return dialog!;
}

function breakdownRows(scope: ParentNode) {
  return Array.from(
    scope.querySelectorAll<HTMLElement>('[data-web-shell-child-status-row]'),
  ).map((row) => ({
    kind: row.getAttribute('data-web-shell-child-status-row'),
    count: row
      .querySelector('[data-web-shell-child-status-count]')
      ?.getAttribute('data-web-shell-child-status-count'),
  }));
}

beforeEach(() => {
  window.localStorage.clear();
  container = document.createElement('div');
  portalRoot = document.createElement('div');
  document.body.append(container, portalRoot);
  root = createRoot(container);
  connection.sessionId = 'other';
  connection.workspaceCwd = '/tmp/project';
  connection.capabilities = flatCapabilities;
  workspace.capabilities = flatCapabilities;
  active.sessions = [];
  active.data = [];
  pinned.sessions = [];
  pinned.data = [];
  archived.sessions = [];
  archived.data = [];
  workspaceActions.listSessionGroups.mockResolvedValue({
    groups: [],
    colorOptions: ['red', 'orange', 'yellow', 'green', 'blue', 'purple'],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  portalRoot.remove();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('WebShellSidebar details child summary scope', () => {
  it('keeps the open details dialog aligned with the row tree when a sub-session is pinned', async () => {
    const parent = makeSession('parent', { displayName: 'Parent session' });
    const runningChild = makeSession('child-running', {
      displayName: 'Running child',
      parentSessionId: 'parent',
      hasActivePrompt: true,
    });
    const pinnedChild = makeSession('child-pinned', {
      displayName: 'Pinned child',
      parentSessionId: 'parent',
      isPinned: true,
    });
    active.sessions = [parent, runningChild, pinnedChild];
    active.data = active.sessions;
    pinned.sessions = [pinnedChild];
    pinned.data = pinned.sessions;

    renderSidebar();
    await flushSidebar();

    const toggle = rowOf('Parent session')?.querySelector<HTMLElement>(
      '[data-web-shell-session-tree-count]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle!.textContent).toBe('1');
    expect(toggle!.getAttribute('aria-label')).toBe('1 sub-session · Running');

    const dialog = await openDetailsDialog('Parent session');
    expect(dialog.textContent).toContain('1 sub-session');
    expect(dialog.textContent).not.toContain('2 sub-sessions');
    expect(
      dialog.querySelector('[data-web-shell-session-details-children]'),
    ).not.toBeNull();
    expect(breakdownRows(dialog)).toEqual([{ kind: 'running', count: '1' }]);
  });

  it('updates an open details dialog when the first child appears and clears when the last child disappears', async () => {
    const parent = makeSession('parent', { displayName: 'Parent session' });
    active.sessions = [parent];
    active.data = active.sessions;

    renderSidebar();
    await flushSidebar();
    expect(rowOf('Parent session')?.querySelector('[data-child-total]')).toBe(
      null,
    );

    const dialog = await openDetailsDialog('Parent session');
    expect(
      dialog.querySelector('[data-web-shell-session-details-children]'),
    ).toBeNull();

    const child: DaemonSessionSummary = makeSession('child-running', {
      displayName: 'Running child',
      parentSessionId: 'parent',
      hasActivePrompt: true,
    });
    active.sessions = [parent, child];
    active.data = active.sessions;
    renderSidebar();
    await flushSidebar();

    const updatedDialog = portalRoot.querySelector<HTMLElement>(
      '[data-web-shell-session-details-dialog]',
    )!;
    expect(updatedDialog.textContent).toContain('1 sub-session');
    expect(breakdownRows(updatedDialog)).toEqual([
      { kind: 'running', count: '1' },
    ]);

    active.sessions = [parent];
    active.data = active.sessions;
    renderSidebar();
    await flushSidebar();

    const clearedDialog = portalRoot.querySelector<HTMLElement>(
      '[data-web-shell-session-details-dialog]',
    )!;
    expect(
      clearedDialog.querySelector('[data-web-shell-session-details-children]'),
    ).toBeNull();
  });
});
