/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../i18n';
import { WebShellPortalRootContext } from '../../../portalRoot';
import { flushReact } from '../../../test/reactHarness';
import { TooltipProvider } from '../../ui/tooltip';
import { ManagedSheetContext } from '../ManagedStandaloneSidebar';
import { ManagedSessionActions } from '../ManagedSessionActions';
import {
  ManagedSessionGroupDeleteDialog,
  ManagedSessionGroupEditorDialog,
} from './ManagedSessionGroupDialogs';
import { ManagedWorkspaceNavigation } from '../ManagedWorkspaceNavigation';
import type {
  ManagedAgentProvider,
  ManagedAgentSessionSummary,
  ManagedSessionGroup,
} from '../managed-agent-provider';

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

describe('Managed session organization UI', () => {
  let container: HTMLDivElement;
  let portal: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    portal = document.createElement('div');
    document.body.appendChild(container);
    document.body.appendChild(portal);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    portal.remove();
  });

  function renderInShell(node: React.ReactNode) {
    act(() =>
      root.render(
        <I18nProvider language="en">
          <WebShellPortalRootContext.Provider value={portal}>
            <TooltipProvider>{node}</TooltipProvider>
          </WebShellPortalRootContext.Provider>
        </I18nProvider>,
      ),
    );
  }

  it('renders Pinned section, color groups, custom groups, and ungrouped sessions in ManagedWorkspaceNavigation', async () => {
    const customGroup: ManagedSessionGroup = {
      id: 'grp-1',
      name: 'Backend',
      color: '#416ef5',
      order: 0,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };
    const pinnedOld = makeSession('s-old-pin', {
      title: 'Old Pinned Task',
      isPinned: true,
      pinnedAt: '2027-01-01T00:00:00.000Z',
    });
    const pinnedGrouped = makeSession('s-pin-grouped', {
      title: 'Pinned Backend Task',
      isPinned: true,
      pinnedAt: '2027-01-02T00:00:00.000Z',
      groupId: 'grp-1',
    });
    const pinnedColored = makeSession('s-pin-red', {
      title: 'Pinned Red Task',
      isPinned: true,
      pinnedAt: '2027-01-03T00:00:00.000Z',
      color: 'red',
    });
    const colored = makeSession('s-red', {
      title: 'Urgent Red Task',
      color: 'red',
    });
    const grouped = makeSession('s-grouped', {
      title: 'Backend Task',
      groupId: 'grp-1',
    });
    const plain = makeSession('s-plain', { title: 'Plain Task' });

    const provider = {
      storageKey: 'managed:test',
      organization: {},
      workspaceBinding: {
        list: vi.fn().mockResolvedValue({
          supported: true,
          sessionOrganization: true,
          data: [
            {
              workspaceId: 'ws-1',
              displayName: 'Alpha Workspace',
              defaultCwdRelative: '.',
              state: 'active',
              canCreateSession: true,
            },
          ],
        }),
      },
    } as unknown as ManagedAgentProvider;

    const onRenameGroup = vi.fn();
    const onDeleteGroup = vi.fn();
    const onSessionOrganizationChange = vi.fn();

    renderInShell(
      <ManagedWorkspaceNavigation
        provider={provider}
        clientId="client-1"
        sessions={[pinnedGrouped, pinnedColored, colored, grouped, plain]}
        active
        search=""
        revision={0}
        onSelectSession={vi.fn()}
        onSessionOrganizationChange={onSessionOrganizationChange}
        sessionOrganization={{
          supported: true,
          pinnedSessions: [pinnedOld, pinnedGrouped, pinnedColored],
          groupsByWorkspace: new Map([['ws-1', [customGroup]]]),
          onCreateGroup: vi.fn(),
          onRenameGroup,
          onDeleteGroup,
        }}
      />,
    );
    await flushReact();

    expect(onSessionOrganizationChange).toHaveBeenCalledWith(true);
    const pinnedSection = container.querySelector(
      '[data-managed-pinned-sessions]',
    );
    const workspaceSection = container.querySelector(
      '[data-managed-workspace="ws-1"]',
    );
    expect(pinnedSection?.textContent).toContain('Old Pinned Task');
    expect(pinnedSection?.textContent).toContain('Pinned Backend Task');
    expect(pinnedSection?.textContent).toContain('Pinned Red Task');
    // Pinned sessions must have a single owner and must NOT render a second
    // time inside their workspace color/custom/ungrouped sections.
    expect(workspaceSection?.textContent).not.toContain('Pinned Backend Task');
    expect(workspaceSection?.textContent).not.toContain('Pinned Red Task');
    expect(workspaceSection?.textContent).toContain('Red');
    expect(workspaceSection?.textContent).toContain('Urgent Red Task');
    expect(workspaceSection?.textContent).toContain('Backend');
    expect(workspaceSection?.textContent).toContain('Backend Task');
    expect(workspaceSection?.textContent).toContain('Ungrouped');
    expect(workspaceSection?.textContent).toContain('Plain Task');

    const renameBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Rename group"]',
    );
    const deleteBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete group"]',
    );
    expect(renameBtn).not.toBeNull();
    expect(deleteBtn).not.toBeNull();
    act(() => renameBtn!.click());
    expect(onRenameGroup).toHaveBeenCalledWith('ws-1', customGroup);
    act(() => deleteBtn!.click());
    expect(onDeleteGroup).toHaveBeenCalledWith('ws-1', customGroup);
  });

  it('exposes touch-accessible pin and group/color actions in SidebarActionSheet', async () => {
    const onTogglePin = vi.fn();
    const onSelectGroup = vi.fn();
    const onSelectColor = vi.fn();
    const session = makeSession('s-touch');
    const groups: ManagedSessionGroup[] = [
      {
        id: 'grp-1',
        name: 'Triage',
        color: 'blue',
        order: 0,
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    ];

    renderInShell(
      <ManagedSheetContext.Provider value={true}>
        <ManagedSessionActions
          session={session}
          sidebar
          lifecycle={false}
          organization={{
            groups,
            onTogglePin,
            onSelectGroup,
            onSelectColor,
          }}
          onAction={vi.fn()}
          onConfirm={vi.fn()}
        />
      </ManagedSheetContext.Provider>,
    );
    await flushReact();

    const trigger = container.querySelector<HTMLButtonElement>('button');
    expect(trigger).not.toBeNull();
    act(() => trigger!.click());
    await flushReact();

    const pinBtn = Array.from(portal.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Pin'),
    );
    expect(pinBtn).toBeDefined();
    act(() => pinBtn!.click());
    await flushReact();
    expect(onTogglePin).toHaveBeenCalled();
  });

  it('submits create/edit and delete group dialogs with validation', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    renderInShell(
      <ManagedSessionGroupEditorDialog
        target={{ mode: 'create', workspaceId: 'ws-1' }}
        busy={false}
        onSave={onSave}
        onClose={onClose}
      />,
    );
    await flushReact();

    const input = portal.querySelector<HTMLInputElement>(
      '#managed-session-group-name',
    );
    const saveBtn = Array.from(portal.querySelectorAll('button')).find(
      (b) => b.type === 'submit',
    );
    expect(input).not.toBeNull();
    expect(saveBtn?.disabled).toBe(true);

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!;
      setter.call(input, 'Incidents');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flushReact();
    expect(saveBtn?.disabled).toBe(false);

    await act(async () => {
      saveBtn!.click();
    });
    expect(onSave).toHaveBeenCalledWith('Incidents', 'blue');

    const onConfirm = vi.fn().mockResolvedValue(true);
    renderInShell(
      <ManagedSessionGroupDeleteDialog
        target={{
          workspaceId: 'ws-1',
          group: {
            id: 'grp-1',
            name: 'Incidents',
            color: 'red',
            order: 0,
            createdAt: '2027-01-01T00:00:00.000Z',
            updatedAt: '2027-01-01T00:00:00.000Z',
          },
        }}
        busy={false}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );
    await flushReact();

    expect(portal.textContent).toContain('Incidents');
    const confirmBtn = Array.from(portal.querySelectorAll('button')).find(
      (b) => b.textContent === 'Delete group',
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn!.click();
    });
    expect(onConfirm).toHaveBeenCalled();
  });
});
