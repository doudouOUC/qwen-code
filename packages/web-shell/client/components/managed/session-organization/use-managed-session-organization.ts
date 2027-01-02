/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ManagedAgentProvider,
  ManagedAgentSessionSummary,
  ManagedAgentWorkspace,
  ManagedSessionGroup,
  ManagedSessionGroupPresetColor,
  ManagedSessionOrganization,
} from '../managed-agent-provider';

const PINNED_QUERY_LIMIT = 50;
const MAX_PINNED_PAGES = 10;

export const MANAGED_SESSION_GROUP_COLORS: readonly ManagedSessionGroupPresetColor[] =
  ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];

function pinnedOrderTime(session: ManagedAgentSessionSummary): number {
  const parsed = session.pinnedAt ? Date.parse(session.pinnedAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

export function compareManagedPinnedSessions(
  a: ManagedAgentSessionSummary,
  b: ManagedAgentSessionSummary,
): number {
  const byTime = pinnedOrderTime(a) - pinnedOrderTime(b);
  if (byTime !== 0) return byTime;
  return a.sessionId.localeCompare(b.sessionId);
}

export function sortManagedSessionGroups(
  groups: readonly ManagedSessionGroup[],
): ManagedSessionGroup[] {
  return [...groups].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    return a.id.localeCompare(b.id);
  });
}

export function applyManagedOrganizationUpdate(
  session: ManagedAgentSessionSummary,
  updated: ManagedSessionOrganization,
): ManagedAgentSessionSummary {
  const next: ManagedAgentSessionSummary = {
    ...session,
    isPinned: updated.isPinned,
    groupId: updated.groupId,
    color: updated.color,
    organizationUpdatedAt: updated.updatedAt,
  };
  if (updated.pinnedAt) next.pinnedAt = updated.pinnedAt;
  else delete next.pinnedAt;
  return next;
}

export interface ManagedSessionOrganizationHandle {
  readonly supported: boolean;
  readonly pinnedSessions: readonly ManagedAgentSessionSummary[];
  readonly groupsByWorkspace: ReadonlyMap<
    string,
    readonly ManagedSessionGroup[]
  >;
  readonly busy: boolean;
  readonly togglePin: (session: ManagedAgentSessionSummary) => Promise<boolean>;
  readonly assignGroup: (
    session: ManagedAgentSessionSummary,
    groupId: string | null,
  ) => Promise<boolean>;
  readonly assignColor: (
    session: ManagedAgentSessionSummary,
    color: ManagedSessionGroupPresetColor | null,
  ) => Promise<boolean>;
  readonly createGroup: (
    workspaceId: string,
    name: string,
    color: string,
    assignToSession?: ManagedAgentSessionSummary,
  ) => Promise<ManagedSessionGroup | undefined>;
  readonly updateGroup: (
    workspaceId: string,
    groupId: string,
    patch: { name?: string; color?: string; order?: number },
  ) => Promise<ManagedSessionGroup | undefined>;
  readonly deleteGroup: (
    workspaceId: string,
    groupId: string,
  ) => Promise<boolean>;
}

export function useManagedSessionOrganization({
  provider,
  clientId,
  archiveState,
  serverSupported,
  workspaces,
  sessions,
  revision,
  onPatchSession,
  onClearGroupFromSessions,
  onError,
}: {
  provider: ManagedAgentProvider;
  clientId: string;
  archiveState: 'unarchived' | 'archived';
  serverSupported: boolean;
  workspaces: readonly ManagedAgentWorkspace[];
  sessions: readonly ManagedAgentSessionSummary[];
  revision: number;
  onPatchSession: (
    sessionId: string,
    apply: (session: ManagedAgentSessionSummary) => ManagedAgentSessionSummary,
  ) => void;
  onClearGroupFromSessions: (workspaceId: string, groupId: string) => void;
  onError?: (
    kind: 'organization' | 'create' | 'update' | 'delete',
    error: unknown,
  ) => void;
}): ManagedSessionOrganizationHandle {
  const organizationApi = provider.organization;
  const supported = serverSupported && Boolean(organizationApi);
  const [fetchedPinned, setFetchedPinned] = useState<
    ManagedAgentSessionSummary[]
  >([]);
  const [groupsByWorkspace, setGroupsByWorkspace] = useState<
    Map<string, readonly ManagedSessionGroup[]>
  >(() => new Map());
  const [busyCount, setBusyCount] = useState(0);
  const scopeRef = useRef({ provider, clientId, archiveState });
  scopeRef.current = { provider, clientId, archiveState };
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const activeWorkspaceIdsKey = useMemo(
    () =>
      workspaces
        .filter((ws) => ws.state === 'active')
        .map((ws) => ws.workspaceId)
        .sort()
        .join('\u0000'),
    [workspaces],
  );

  useEffect(() => {
    setFetchedPinned([]);
    setGroupsByWorkspace(new Map());
  }, [provider, clientId]);

  // Dedicated server-side pinned query (following cursor continuation) so
  // pinned sessions older than page 1 stay visible in the Pinned section
  // without perturbing the default list.
  useEffect(() => {
    if (!supported) {
      setFetchedPinned([]);
      return;
    }
    let cancelled = false;
    const abort = new AbortController();
    void (async () => {
      try {
        const collected: ManagedAgentSessionSummary[] = [];
        const seen = new Set<string>();
        let cursor: string | undefined;
        for (let pageIndex = 0; pageIndex < MAX_PINNED_PAGES; pageIndex += 1) {
          const page = await provider.listSessions({
            clientId,
            ...(provider.lifecycle ? { archiveState } : {}),
            view: 'organized',
            group: 'pinned',
            limit: PINNED_QUERY_LIMIT,
            ...(cursor ? { cursor } : {}),
            signal: abort.signal,
          });
          if (cancelled || abort.signal.aborted) return;
          for (const session of page.sessions) {
            if (session.isPinned === true && !seen.has(session.sessionId)) {
              seen.add(session.sessionId);
              collected.push(session);
            }
          }
          if (!page.nextCursor || page.nextCursor === cursor) break;
          cursor = page.nextCursor;
        }
        if (!cancelled && !abort.signal.aborted) {
          setFetchedPinned(collected);
        }
      } catch {
        // Keep prior pinned catalog on transient read failures.
      }
    })();
    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [provider, clientId, archiveState, supported, revision]);

  // Load workspace custom groups for all discovered active workspaces.
  useEffect(() => {
    if (!supported || !organizationApi || !activeWorkspaceIdsKey) {
      setGroupsByWorkspace(new Map());
      return;
    }
    const workspaceIds = activeWorkspaceIdsKey.split('\u0000');
    const abort = new AbortController();
    void Promise.all(
      workspaceIds.map(async (workspaceId) => {
        try {
          const catalog = await organizationApi.listGroups(workspaceId, {
            clientId,
            signal: abort.signal,
          });
          return [
            workspaceId,
            sortManagedSessionGroups(catalog.groups),
          ] as const;
        } catch {
          return undefined;
        }
      }),
    ).then((entries) => {
      if (abort.signal.aborted) return;
      setGroupsByWorkspace((current) => {
        const next = new Map<string, readonly ManagedSessionGroup[]>();
        for (const workspaceId of workspaceIds) {
          const previous = current.get(workspaceId);
          if (previous) next.set(workspaceId, previous);
        }
        for (const entry of entries) {
          if (entry) next.set(entry[0], entry[1]);
        }
        return next;
      });
    });
    return () => abort.abort();
  }, [supported, organizationApi, clientId, activeWorkspaceIdsKey, revision]);

  const pinnedSessions = useMemo(() => {
    if (!supported) return [];
    const matchesArchiveState = (row: ManagedAgentSessionSummary) =>
      !provider.lifecycle ||
      (row.lifecycleStatus === 'archived') === (archiveState === 'archived');
    const byId = new Map<string, ManagedAgentSessionSummary>();
    for (const row of fetchedPinned) {
      if (row.isPinned === true && matchesArchiveState(row)) {
        byId.set(row.sessionId, row);
      }
    }
    for (const row of sessions) {
      if (row.isPinned === true && matchesArchiveState(row)) {
        byId.set(row.sessionId, row);
      } else if (row.isPinned === false || !matchesArchiveState(row)) {
        byId.delete(row.sessionId);
      }
    }
    return [...byId.values()].sort(compareManagedPinnedSessions);
  }, [supported, provider.lifecycle, archiveState, fetchedPinned, sessions]);

  const updateSession = useCallback(
    async (
      session: ManagedAgentSessionSummary,
      patch: {
        isPinned?: boolean;
        groupId?: string | null;
        color?: ManagedSessionGroupPresetColor | null;
      },
    ): Promise<boolean> => {
      if (!supported || !organizationApi) return false;
      const scope = scopeRef.current;
      setBusyCount((n) => n + 1);
      try {
        const updated = await organizationApi.updateSession(
          session.sessionId,
          patch,
          { clientId: scope.clientId },
        );
        if (
          scopeRef.current.provider !== scope.provider ||
          scopeRef.current.clientId !== scope.clientId
        ) {
          return false;
        }
        const merged = applyManagedOrganizationUpdate(session, updated);
        onPatchSession(session.sessionId, (row) =>
          applyManagedOrganizationUpdate(row, updated),
        );
        const matchesArchiveState =
          !scope.provider.lifecycle ||
          (merged.lifecycleStatus === 'archived') ===
            (scope.archiveState === 'archived');
        setFetchedPinned((current) => {
          const without = current.filter(
            (row) => row.sessionId !== session.sessionId,
          );
          return updated.isPinned && matchesArchiveState
            ? [...without, merged]
            : without;
        });
        return true;
      } catch (error) {
        onErrorRef.current?.('organization', error);
        return false;
      } finally {
        setBusyCount((n) => Math.max(0, n - 1));
      }
    },
    [supported, organizationApi, onPatchSession],
  );

  const togglePin = useCallback(
    (session: ManagedAgentSessionSummary) =>
      updateSession(session, { isPinned: session.isPinned !== true }),
    [updateSession],
  );

  const assignGroup = useCallback(
    (session: ManagedAgentSessionSummary, groupId: string | null) =>
      updateSession(session, { groupId, color: null }),
    [updateSession],
  );

  const assignColor = useCallback(
    (
      session: ManagedAgentSessionSummary,
      color: ManagedSessionGroupPresetColor | null,
    ) =>
      updateSession(session, {
        color,
        ...(color !== null ? { groupId: null } : {}),
      }),
    [updateSession],
  );

  const createGroup = useCallback(
    async (
      workspaceId: string,
      name: string,
      color: string,
      assignToSession?: ManagedAgentSessionSummary,
    ): Promise<ManagedSessionGroup | undefined> => {
      if (!supported || !organizationApi) return undefined;
      const scope = scopeRef.current;
      setBusyCount((n) => n + 1);
      try {
        const created = await organizationApi.createGroup(
          workspaceId,
          { name, color },
          { clientId: scope.clientId },
        );
        if (
          scopeRef.current.provider !== scope.provider ||
          scopeRef.current.clientId !== scope.clientId
        ) {
          return undefined;
        }
        setGroupsByWorkspace((current) => {
          const next = new Map(current);
          const existing = next.get(workspaceId) ?? [];
          next.set(
            workspaceId,
            sortManagedSessionGroups([
              ...existing.filter((g) => g.id !== created.id),
              created,
            ]),
          );
          return next;
        });
        if (assignToSession) {
          await updateSession(assignToSession, {
            groupId: created.id,
            color: null,
          });
        }
        return created;
      } catch (error) {
        onErrorRef.current?.('create', error);
        return undefined;
      } finally {
        setBusyCount((n) => Math.max(0, n - 1));
      }
    },
    [supported, organizationApi, updateSession],
  );

  const updateGroup = useCallback(
    async (
      workspaceId: string,
      groupId: string,
      patch: { name?: string; color?: string; order?: number },
    ): Promise<ManagedSessionGroup | undefined> => {
      if (!supported || !organizationApi) return undefined;
      const scope = scopeRef.current;
      setBusyCount((n) => n + 1);
      try {
        const updated = await organizationApi.updateGroup(
          workspaceId,
          groupId,
          patch,
          { clientId: scope.clientId },
        );
        if (
          scopeRef.current.provider !== scope.provider ||
          scopeRef.current.clientId !== scope.clientId
        ) {
          return undefined;
        }
        setGroupsByWorkspace((current) => {
          const next = new Map(current);
          const existing = next.get(workspaceId) ?? [];
          next.set(
            workspaceId,
            sortManagedSessionGroups([
              ...existing.filter((g) => g.id !== updated.id),
              updated,
            ]),
          );
          return next;
        });
        return updated;
      } catch (error) {
        onErrorRef.current?.('update', error);
        return undefined;
      } finally {
        setBusyCount((n) => Math.max(0, n - 1));
      }
    },
    [supported, organizationApi],
  );

  const deleteGroup = useCallback(
    async (workspaceId: string, groupId: string): Promise<boolean> => {
      if (!supported || !organizationApi) return false;
      const scope = scopeRef.current;
      setBusyCount((n) => n + 1);
      try {
        const deleted = await organizationApi.deleteGroup(
          workspaceId,
          groupId,
          { clientId: scope.clientId },
        );
        if (
          scopeRef.current.provider !== scope.provider ||
          scopeRef.current.clientId !== scope.clientId
        ) {
          return false;
        }
        if (deleted) {
          setGroupsByWorkspace((current) => {
            const next = new Map(current);
            const existing = next.get(workspaceId) ?? [];
            next.set(
              workspaceId,
              existing.filter((g) => g.id !== groupId),
            );
            return next;
          });
          setFetchedPinned((current) =>
            current.map((row) =>
              row.workspace?.workspaceId === workspaceId &&
              row.groupId === groupId
                ? { ...row, groupId: null }
                : row,
            ),
          );
          onClearGroupFromSessions(workspaceId, groupId);
        }
        return deleted;
      } catch (error) {
        onErrorRef.current?.('delete', error);
        return false;
      } finally {
        setBusyCount((n) => Math.max(0, n - 1));
      }
    },
    [supported, organizationApi, onClearGroupFromSessions],
  );

  return useMemo(
    () => ({
      supported,
      pinnedSessions,
      groupsByWorkspace,
      busy: busyCount > 0,
      togglePin,
      assignGroup,
      assignColor,
      createGroup,
      updateGroup,
      deleteGroup,
    }),
    [
      supported,
      pinnedSessions,
      groupsByWorkspace,
      busyCount,
      togglePin,
      assignGroup,
      assignColor,
      createGroup,
      updateGroup,
      deleteGroup,
    ],
  );
}
