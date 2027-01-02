/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import { createJavaManagedAgentProvider } from '../java-managed-agent-provider';
import {
  mergeManagedBackgroundSession,
  preserveNewerSessionOrganization,
  replaceManagedSessionCatalog,
  syncManagedSessionSummary,
} from '../managed-sidebar-bridge';
import type { ManagedAgentSessionSummary } from '../managed-agent-provider';

function sessionRow(
  overrides: Partial<ManagedAgentSessionSummary> = {},
): ManagedAgentSessionSummary {
  return {
    sessionId: 's-1',
    title: 'Alpha',
    workspace: { workspaceId: 'ws-1', cwdRelative: '.' },
    createdAt: 1000,
    admittedAt: 1000,
    updatedAt: 5000,
    lastSequence: 3,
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

describe('managed session organization merge reconciliation', () => {
  it('keeps newer organization state when updatedAt is unchanged during catalog and detail merges', () => {
    const locallyPinned = sessionRow({
      isPinned: true,
      pinnedAt: '2027-01-03T01:00:00.000Z',
      groupId: 'grp-1',
      color: null,
      organizationUpdatedAt: '2027-01-03T01:00:05.000Z',
    });
    const stalePoll = sessionRow({
      isPinned: false,
      groupId: null,
      color: null,
      organizationUpdatedAt: '2027-01-03T00:59:00.000Z',
    });

    const catalogMerged = replaceManagedSessionCatalog(
      [locallyPinned],
      [stalePoll],
    );
    expect(catalogMerged[0]?.isPinned).toBe(true);
    expect(catalogMerged[0]?.groupId).toBe('grp-1');

    const bgMerged = mergeManagedBackgroundSession(
      locallyPinned,
      stalePoll,
      stalePoll,
    );
    expect(bgMerged.isPinned).toBe(true);
    expect(bgMerged.groupId).toBe('grp-1');

    const detailSynced = syncManagedSessionSummary(
      [locallyPinned],
      stalePoll,
      false,
    );
    expect(detailSynced[0]?.isPinned).toBe(true);
    expect(detailSynced[0]?.groupId).toBe('grp-1');
  });

  it('adopts newer server organization updates even when session updatedAt did not advance', () => {
    const olderLocal = sessionRow({
      isPinned: false,
      groupId: null,
      color: null,
      organizationUpdatedAt: '2027-01-03T01:00:00.000Z',
    });
    const newerServer = sessionRow({
      isPinned: true,
      pinnedAt: '2027-01-03T01:05:00.000Z',
      color: 'purple',
      organizationUpdatedAt: '2027-01-03T01:05:00.000Z',
    });

    const merged = preserveNewerSessionOrganization(olderLocal, newerServer);
    expect(merged.isPinned).toBe(true);
    expect(merged.pinnedAt).toBe('2027-01-03T01:05:00.000Z');
    expect(merged.color).toBe('purple');
    expect(merged.organizationUpdatedAt).toBe('2027-01-03T01:05:00.000Z');
  });
});

describe('createJavaManagedAgentProvider organization API', () => {
  it('maps sessionOrganization capabilities, list filters, and group/org RPCs', async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url.endsWith('/workspaces/query')) {
          return new Response(
            JSON.stringify({
              data: [],
              hasMore: false,
              capabilities: { sessionOrganization: true },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/sessions/query')) {
          expect(body).toMatchObject({
            workspaceId: 'ws-1',
            view: 'organized',
            group: 'pinned',
          });
          return new Response(
            JSON.stringify({
              data: [
                {
                  sessionId: 's-1',
                  agentId: 'qwen-code',
                  status: 'closed',
                  createdAt: 1000,
                  updatedAt: 2000,
                  lastSequence: 1,
                  isPinned: true,
                  pinnedAt: '2027-01-03T00:00:00.000Z',
                  groupId: 'grp-1',
                  color: null,
                  organizationUpdatedAt: '2027-01-03T00:00:01.000Z',
                  capabilities: { sessionOrganization: true },
                },
              ],
              hasMore: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/sessions/organization/update')) {
          return new Response(
            JSON.stringify({
              sessionId: body.sessionId,
              isPinned: body.isPinned ?? false,
              pinnedAt: '2027-01-03T00:01:00.000Z',
              groupId: body.groupId ?? null,
              color: body.color ?? null,
              updatedAt: '2027-01-03T00:01:00.000Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/workspaces/session-groups/query')) {
          return new Response(
            JSON.stringify({
              groups: [],
              colorOptions: [
                'red',
                'orange',
                'yellow',
                'green',
                'blue',
                'purple',
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/workspaces/session-groups/create')) {
          return new Response(
            JSON.stringify({
              group: {
                id: 'grp-1',
                name: body.name,
                color: body.color,
                order: 0,
                createdAt: '2027-01-03T00:00:00.000Z',
                updatedAt: '2027-01-03T00:00:00.000Z',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/workspaces/session-groups/update')) {
          return new Response(
            JSON.stringify({
              group: {
                id: body.groupId,
                name: body.name ?? 'Renamed',
                color: body.color ?? 'blue',
                order: body.order ?? 1,
                createdAt: '2027-01-03T00:00:00.000Z',
                updatedAt: '2027-01-03T00:02:00.000Z',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/workspaces/session-groups/delete')) {
          return new Response(JSON.stringify({ deleted: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      },
    );

    const provider = createJavaManagedAgentProvider({
      baseUrl: 'http://localhost:8080',
      fetch: fetchMock as typeof fetch,
      enableWorkspaceBinding: true,
      productScope: 'test-scope',
    });

    const workspaces = await provider.workspaceBinding!.list({
      clientId: 'c1',
    });
    expect(workspaces.sessionOrganization).toBe(true);

    const page = await provider.listSessions({
      clientId: 'c1',
      workspaceId: 'ws-1',
      view: 'organized',
      group: 'pinned',
    });
    expect(page.sessions[0]?.isPinned).toBe(true);
    expect(page.sessions[0]?.groupId).toBe('grp-1');
    expect(page.sessions[0]?.capabilities.sessionOrganization).toBe(true);

    const created = await provider.organization!.createGroup(
      'ws-1',
      { name: 'Backend', color: 'blue' },
      { clientId: 'c1' },
    );
    expect(created.id).toBe('grp-1');

    const updated = await provider.organization!.updateGroup(
      'ws-1',
      'grp-1',
      { name: 'Backend API', order: 2 },
      { clientId: 'c1' },
    );
    expect(updated.name).toBe('Backend API');

    const org = await provider.organization!.updateSession(
      's-1',
      { isPinned: true, groupId: 'grp-1' },
      { clientId: 'c1' },
    );
    expect(org.isPinned).toBe(true);

    const deleted = await provider.organization!.deleteGroup('ws-1', 'grp-1', {
      clientId: 'c1',
    });
    expect(deleted).toBe(true);
  });
});
