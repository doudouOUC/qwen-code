/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { useI18n } from '../../../i18n';
import type { ManagedSessionActionOrganization } from '../ManagedSessionActions';
import type { ManagedWorkspaceSessionOrganization } from '../ManagedWorkspaceNavigation';
import type {
  ManagedAgentProvider,
  ManagedAgentSessionSummary,
  ManagedAgentWorkspace,
} from '../managed-agent-provider';
import {
  ManagedSessionGroupDeleteDialog,
  ManagedSessionGroupEditorDialog,
  type ManagedGroupDeleteTarget,
  type ManagedGroupEditorTarget,
} from './ManagedSessionGroupDialogs';
import { useManagedSessionOrganization } from './use-managed-session-organization';

type SessionRowsSetter = Dispatch<SetStateAction<ManagedAgentSessionSummary[]>>;

export interface ManagedSessionOrganizationController {
  readonly setSupported: (supported: boolean) => void;
  readonly navigationOrganization:
    | ManagedWorkspaceSessionOrganization
    | undefined;
  readonly sessionActionOrganization: (
    session: ManagedAgentSessionSummary,
  ) => ManagedSessionActionOrganization | undefined;
  readonly dialogs: ReactNode;
}

export function useManagedSessionOrganizationController({
  provider,
  clientId,
  archiveState,
  grouped,
  workspaces,
  sessions,
  revision,
  setSessions,
  setUnfilteredSessions,
  setArchivedSummaries,
  onError,
}: {
  provider: ManagedAgentProvider;
  clientId: string;
  archiveState: 'unarchived' | 'archived';
  grouped: boolean;
  workspaces: readonly ManagedAgentWorkspace[];
  sessions: readonly ManagedAgentSessionSummary[];
  revision: number;
  setSessions: SessionRowsSetter;
  setUnfilteredSessions: SessionRowsSetter;
  setArchivedSummaries: SessionRowsSetter;
  onError: (message: string) => void;
}): ManagedSessionOrganizationController {
  const { t } = useI18n();
  const [supported, setSupported] = useState(false);
  const [groupEditor, setGroupEditor] = useState<ManagedGroupEditorTarget>();
  const [groupDelete, setGroupDelete] = useState<ManagedGroupDeleteTarget>();

  useEffect(() => {
    setSupported(false);
    setGroupEditor(undefined);
    setGroupDelete(undefined);
  }, [provider, clientId]);

  const patchOrganizedSession = useCallback(
    (
      targetId: string,
      apply: (
        session: ManagedAgentSessionSummary,
      ) => ManagedAgentSessionSummary,
    ) => {
      const updateRows = (rows: ManagedAgentSessionSummary[]) => {
        let changed = false;
        const next = rows.map((row) => {
          if (row.sessionId !== targetId) return row;
          const updated = apply(row);
          if (updated === row) return row;
          changed = true;
          return updated;
        });
        return changed ? next : rows;
      };
      setSessions(updateRows);
      setUnfilteredSessions(updateRows);
      setArchivedSummaries(updateRows);
    },
    [setSessions, setUnfilteredSessions, setArchivedSummaries],
  );

  const clearGroupFromSessions = useCallback(
    (targetWorkspaceId: string, targetGroupId: string) => {
      const clearRows = (rows: ManagedAgentSessionSummary[]) => {
        let changed = false;
        const next = rows.map((row) => {
          if (
            row.workspace?.workspaceId !== targetWorkspaceId ||
            row.groupId !== targetGroupId
          ) {
            return row;
          }
          changed = true;
          return { ...row, groupId: null };
        });
        return changed ? next : rows;
      };
      setSessions(clearRows);
      setUnfilteredSessions(clearRows);
      setArchivedSummaries(clearRows);
    },
    [setSessions, setUnfilteredSessions, setArchivedSummaries],
  );

  const sessionOrg = useManagedSessionOrganization({
    provider,
    clientId,
    archiveState,
    serverSupported: Boolean(grouped && supported),
    workspaces,
    sessions,
    revision,
    onPatchSession: patchOrganizedSession,
    onClearGroupFromSessions: clearGroupFromSessions,
    onError: (kind) => {
      const key =
        kind === 'create'
          ? 'sidebar.groupCreateFailed'
          : kind === 'update'
            ? 'sidebar.groupUpdateFailed'
            : kind === 'delete'
              ? 'sidebar.groupDeleteFailed'
              : 'sidebar.organizationFailed';
      onError(t(key));
    },
  });

  const navigationOrganization = useMemo<
    ManagedWorkspaceSessionOrganization | undefined
  >(
    () =>
      sessionOrg.supported
        ? {
            supported: true,
            pinnedSessions: sessionOrg.pinnedSessions,
            groupsByWorkspace: sessionOrg.groupsByWorkspace,
            busy: sessionOrg.busy,
            onCreateGroup: (targetWorkspaceId) =>
              setGroupEditor({
                mode: 'create',
                workspaceId: targetWorkspaceId,
              }),
            onRenameGroup: (targetWorkspaceId, targetGroup) =>
              setGroupEditor({
                mode: 'edit',
                workspaceId: targetWorkspaceId,
                group: targetGroup,
              }),
            onDeleteGroup: (targetWorkspaceId, targetGroup) =>
              setGroupDelete({
                workspaceId: targetWorkspaceId,
                group: targetGroup,
              }),
          }
        : undefined,
    [sessionOrg],
  );

  const sessionActionOrganization = useCallback(
    (
      session: ManagedAgentSessionSummary,
    ): ManagedSessionActionOrganization | undefined => {
      if (
        !sessionOrg.supported ||
        session.capabilities.sessionOrganization !== true
      ) {
        return undefined;
      }
      const wsId = session.workspace?.workspaceId;
      return {
        groups: wsId ? (sessionOrg.groupsByWorkspace.get(wsId) ?? []) : [],
        busy: sessionOrg.busy,
        onTogglePin: () => void sessionOrg.togglePin(session),
        onSelectGroup: (groupId) =>
          void sessionOrg.assignGroup(session, groupId),
        onSelectColor: (color) => void sessionOrg.assignColor(session, color),
        ...(wsId
          ? {
              onCreateGroup: () =>
                setGroupEditor({
                  mode: 'create',
                  workspaceId: wsId,
                  assignToSession: session,
                }),
            }
          : {}),
      };
    },
    [sessionOrg],
  );

  const dialogs = (
    <>
      {groupEditor && (
        <ManagedSessionGroupEditorDialog
          key={
            groupEditor.mode === 'edit'
              ? `edit:${groupEditor.group.id}`
              : `create:${groupEditor.workspaceId}:${groupEditor.assignToSession?.sessionId ?? ''}`
          }
          target={groupEditor}
          busy={sessionOrg.busy}
          onSave={async (name, color) => {
            if (groupEditor.mode === 'create') {
              const created = await sessionOrg.createGroup(
                groupEditor.workspaceId,
                name,
                color,
                groupEditor.assignToSession,
              );
              return Boolean(created);
            }
            const updated = await sessionOrg.updateGroup(
              groupEditor.workspaceId,
              groupEditor.group.id,
              { name, color },
            );
            return Boolean(updated);
          }}
          onClose={() => setGroupEditor(undefined)}
        />
      )}
      {groupDelete && (
        <ManagedSessionGroupDeleteDialog
          key={`delete:${groupDelete.group.id}`}
          target={groupDelete}
          busy={sessionOrg.busy}
          onConfirm={() =>
            sessionOrg.deleteGroup(
              groupDelete.workspaceId,
              groupDelete.group.id,
            )
          }
          onClose={() => setGroupDelete(undefined)}
        />
      )}
    </>
  );

  return {
    setSupported,
    navigationOrganization,
    sessionActionOrganization,
    dialogs,
  };
}
