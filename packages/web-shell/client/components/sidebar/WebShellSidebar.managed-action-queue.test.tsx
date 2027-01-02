// @vitest-environment jsdom
/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DAEMON_APPROVAL_MODES,
  createSidebarMocks,
  installSidebarDomShims,
  makeSidebarSession,
  sidebarSessionPage,
  staticSidebarSessionCatalogQuery,
  useResolvedWebShellSessions,
} from '../../test/sidebarHarness';
import type {
  ManagedSidebarHostFilters,
  ManagedSidebarSnapshot,
} from '../managed/managed-sidebar-bridge';
import type { SessionActionQueueRow } from './SessionActionQueue';

const mocks = createSidebarMocks({
  workspaceBaseUrl: 'https://host.test',
  connectionCapabilities: {
    qwenCodeVersion: '1.2.3',
    features: ['workspace_qualified_rest_core', 'session_organization'],
  },
  workspaceCapabilities: {
    qwenCodeVersion: '1.2.3',
    features: [],
  },
});

vi.mock('@qwen-code/web-shell/daemon-react-sdk', () => ({
  DAEMON_APPROVAL_MODES,
  useConnection: () => mocks.connection,
  useActions: () => mocks.actions,
  useWorkspace: () => mocks.workspace,
  useWorkspaceActions: () => mocks.workspaceActions,
  useChannels: () => mocks.channels,
  useStreamingState: () => 'idle',
  useSessions: (options?: { archiveState?: string; group?: string }) =>
    sidebarSessionPage(mocks, options),
}));
vi.mock('../../session-catalog/session-catalog-hooks', () => ({
  useWebShellSessions: (
    options?: Parameters<typeof useResolvedWebShellSessions>[1],
  ) => useResolvedWebShellSessions(mocks, options),
  useSessionCatalogController: () => ({
    refreshQueries: mocks.refreshSessionCatalogQueries,
    invalidateWorkspace: vi.fn(),
    refreshWorkspace: vi.fn(),
    renamed: vi.fn(),
  }),
  useSessionCatalogPolling: () => undefined,
  useSessionCatalogQuery: () => staticSidebarSessionCatalogQuery(),
  useSessionCatalogQueries: mocks.useSessionCatalogQueries,
}));
vi.mock('../../live/live-presence', () => ({ useLivePresence: () => null }));

const { I18nProvider } = await import('../../i18n');
const { WebShellSidebar } = await import('./WebShellSidebar');
installSidebarDomShims();

const { workspaceByCwd } = mocks.workspace.client;
const list = vi.fn().mockResolvedValue({ sessions: [] });
const workspace = workspaceByCwd.getMockImplementation()!;
workspaceByCwd.mockImplementation((cwd: string) => ({
  ...workspace(cwd),
  listWorkspaceSessionsPage: list.bind(null, cwd),
}));

const localWorkspaces = [
  { cwd: '/tmp/project', id: 'a', primary: true, trusted: true },
];

let root: Root;
let host: HTMLDivElement;

async function mount(
  overrides: Partial<ComponentProps<typeof WebShellSidebar>> = {},
) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await render(overrides);
}

async function render(
  overrides: Partial<ComponentProps<typeof WebShellSidebar>>,
) {
  await act(async () => {
    root.render(
      <I18nProvider language="en">
        <WebShellSidebar
          layout="rail"
          activePage="home"
          collapsed={false}
          workspaces={localWorkspaces}
          hideProjectHeader
          onOpenHome={vi.fn()}
          onCollapsedChange={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenPlugins={vi.fn()}
          onOpenChannels={vi.fn()}
          onOpenDaemonStatus={vi.fn()}
          onOpenScheduledTasks={vi.fn()}
          onOpenWorkflows={vi.fn()}
          onOpenGoals={vi.fn()}
          onOpenSessions={vi.fn()}
          onOpenSplitView={vi.fn()}
          onNewSession={() => false}
          onLoadSession={mocks.loadSession}
          onError={vi.fn()}
          theme="dark"
          onThemeChange={vi.fn()}
          {...overrides}
        />
      </I18nProvider>,
    );
  });
}

function todoButton() {
  return host.querySelector<HTMLButtonElement>(
    '[data-web-shell-session-action-queue] button:nth-of-type(2)',
  )!;
}

function queue() {
  return host.querySelector('section[aria-label="Needs me"]');
}

function makeManagedRow(
  overrides: Partial<SessionActionQueueRow> = {},
): SessionActionQueueRow {
  return {
    sessionId: 'shared-id',
    workspaceCwd: 'managed:ws-cloud',
    workspaceLabel: 'Cloud Repo',
    title: 'Managed Approval Task',
    state: 'todo',
    primaryPriority: 0,
    reasons: ['manual'],
    manualReasons: ['permission'],
    ...overrides,
  };
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.localStorage.clear();
  list.mockReset().mockResolvedValue({ sessions: [] });
  mocks.loadSession.mockClear();
});

describe('WebShellSidebar dual-source Managed action queue', () => {
  it('merges Local and Managed rows without key collisions, routes Managed selection, and syncs host filter flags', async () => {
    list.mockResolvedValue({
      sessions: [
        makeSidebarSession('shared-id', {
          workspaceCwd: '/tmp/project',
          displayName: 'Local Question Task',
          isWaitingForUserQuestion: true,
        }),
      ],
    });
    const managedRow = makeManagedRow();
    const onSelectManaged = vi.fn();
    const onRetryManaged = vi.fn();
    const hostFilters: ManagedSidebarHostFilters[] = [];
    const snapshot = (
      active: boolean,
      coverage: 'loading' | 'partial' | 'complete' | 'error',
    ): ManagedSidebarSnapshot => ({
      workspaces: [{ workspaceId: 'ws-cloud', label: 'Cloud Repo' }],
      searchCandidates: [],
      actionQueue: {
        active,
        rows: [managedRow],
        coverage,
        onSelect: onSelectManaged,
        onRetry: onRetryManaged,
      },
    });

    await mount({
      managedWorkspaces: <div data-managed-tree />,
      managedSidebarSnapshot: snapshot(false, 'partial'),
      onManagedHostFiltersChange: (f) => hostFilters.push(f),
    });

    expect(todoButton()).not.toBeNull();
    expect(todoButton().getAttribute('aria-description')).toBe('1+');
    expect(hostFilters.at(-1)?.actionQueueEnabled).toBe(false);
    expect(hostFilters.at(-1)?.actionQueueFiltered).toBe(false);

    // Click Needs me → propagates enabled+filtered to Managed host and merges rows.
    await act(async () => todoButton().click());
    expect(hostFilters.at(-1)?.actionQueueEnabled).toBe(true);
    expect(hostFilters.at(-1)?.actionQueueFiltered).toBe(true);
    // Before Managed snapshot flips active:true, combined coverage stays loading (no false empty/complete).
    expect(queue()?.textContent).toContain('Loading sessions');

    await render({
      managedWorkspaces: <div data-managed-tree />,
      managedSidebarSnapshot: snapshot(true, 'complete'),
      onManagedHostFiltersChange: (f) => hostFilters.push(f),
    });
    expect(queue()?.querySelectorAll('li')).toHaveLength(2);
    expect(todoButton().getAttribute('aria-description')).toBe('2');
    expect(queue()?.textContent).toContain('Local Question Task');
    expect(queue()?.textContent).toContain('Managed Approval Task');
    expect(queue()?.textContent).toContain('Cloud Repo');

    // Selecting Managed row calls Managed onSelect and NOT Local onLoadSession.
    const managedBtn = [...queue()!.querySelectorAll('li button')].find((b) =>
      b.textContent?.includes('Managed Approval Task'),
    )!;
    await act(async () => managedBtn.click());
    expect(onSelectManaged).toHaveBeenCalledWith(managedRow);
    expect(mocks.loadSession).not.toHaveBeenCalled();

    // Partial Managed error shows Retry and invokes both Local and Managed retries.
    await render({
      managedWorkspaces: <div data-managed-tree />,
      managedSidebarSnapshot: snapshot(true, 'partial'),
      onManagedHostFiltersChange: (f) => hostFilters.push(f),
    });
    expect(queue()?.textContent).toContain('Only loaded');
    const retryBtn = [...queue()!.querySelectorAll('button')].find(
      (b) => b.textContent === 'Retry',
    )!;
    const localCallsBefore = list.mock.calls.length;
    await act(async () => retryBtn.click());
    expect(onRetryManaged).toHaveBeenCalledOnce();
    expect(list.mock.calls.length).toBeGreaterThan(localCallsBefore);
  });

  it('works with zero local workspaces and excludes Managed rows when lockedWorkspaceCwd is set', async () => {
    const managedRow = makeManagedRow();
    const snapshot: ManagedSidebarSnapshot = {
      workspaces: [{ workspaceId: 'ws-cloud', label: 'Cloud Repo' }],
      searchCandidates: [],
      actionQueue: {
        active: true,
        rows: [managedRow],
        coverage: 'complete',
        onSelect: vi.fn(),
        onRetry: vi.fn(),
      },
    };
    localStorage.setItem('qwen.sidebar.actionQueue:https://host.test', 'todo');

    await mount({
      workspaces: [],
      managedWorkspaces: <div data-managed-tree />,
      managedSidebarSnapshot: snapshot,
    });
    expect(queue()?.textContent).toContain('Managed Approval Task');
    expect(todoButton().getAttribute('aria-description')).toBe('1');

    // When locked to a local workspace, Managed rows are excluded from the action queue.
    await render({
      workspaces: localWorkspaces,
      lockedWorkspaceCwd: '/tmp/project',
      managedWorkspaces: <div data-managed-tree />,
      managedSidebarSnapshot: snapshot,
    });
    expect(queue()?.textContent).not.toContain('Managed Approval Task');
  });
});
