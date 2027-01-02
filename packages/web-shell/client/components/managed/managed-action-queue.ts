/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  DaemonSessionPrInfo,
  DaemonSessionSummary,
} from '@qwen-code/sdk/daemon';
import type { EventInboxAckMap } from '../event-inbox/event-inbox-model';
import type { SessionActionQueueRow } from '../sidebar/SessionActionQueue';
import { buildSessionActionQueue } from '../sidebar/session-action-queue';
import { buildSessionActionQueueRows } from '../sidebar/session-action-queue-rows';
import {
  managedSessionDisplayLifecycleState,
  type ManagedAgentPendingAction,
  type ManagedAgentProvider,
  type ManagedAgentSessionSummary,
} from './managed-agent-provider';
import { buildManagedSessionDetailsModel } from './managed-session-details';

export const MANAGED_ACTION_WORKSPACE_PREFIX = 'managed:';
const MANAGED_ACTION_PAGE_LIMIT = 50;

export function toManagedActionWorkspaceKey(workspaceId?: string): string {
  return workspaceId
    ? `${MANAGED_ACTION_WORKSPACE_PREFIX}${workspaceId}`
    : MANAGED_ACTION_WORKSPACE_PREFIX;
}

export interface ManagedActionRowTarget {
  readonly sessionId: string;
  readonly workspaceId?: string;
}

export interface ManagedActionQueueBuildOptions {
  sessions: readonly ManagedAgentSessionSummary[];
  workspaceLabelMap: ReadonlyMap<string, string>;
  noWorkspaceLabel: string;
  untitledLabel: string;
  activeSessionId?: string;
  activeSummary?: ManagedAgentSessionSummary;
  activeNavigation?: boolean;
  activeActions?: readonly ManagedAgentPendingAction[];
  activeActionsLoaded?: boolean;
  activeActionsError?: unknown;
  inboxAcks?: Readonly<EventInboxAckMap>;
  isNewComment?: (sessionId: string, pr: DaemonSessionPrInfo) => boolean;
}

export function overlayManagedActiveSessionAttention(
  sessions: readonly ManagedAgentSessionSummary[],
  options: {
    activeSessionId?: string;
    activeSummary?: ManagedAgentSessionSummary;
    activeActions?: readonly ManagedAgentPendingAction[];
    activeActionsLoaded?: boolean;
    activeActionsError?: unknown;
  },
): ManagedAgentSessionSummary[] {
  const {
    activeSessionId,
    activeSummary,
    activeActions = [],
    activeActionsLoaded = false,
    activeActionsError,
  } = options;
  const byId = new Map<string, ManagedAgentSessionSummary>();
  for (const session of sessions) {
    byId.set(session.sessionId, session);
  }
  if (
    activeSessionId &&
    activeSummary &&
    activeSummary.sessionId === activeSessionId &&
    !byId.has(activeSessionId)
  ) {
    byId.set(activeSessionId, activeSummary);
  }

  const authoritative =
    Boolean(activeSessionId) &&
    activeActionsLoaded &&
    activeActionsError === undefined;
  const liveApproval = activeActions.some((a) => a.kind !== 'question');
  const liveQuestion = activeActions.some((a) => a.kind === 'question');

  const result: ManagedAgentSessionSummary[] = [];
  for (const session of byId.values()) {
    if (managedSessionDisplayLifecycleState(session) === 'archived') continue;
    let next = session;
    if (activeSessionId && session.sessionId === activeSessionId) {
      const pendingApproval = authoritative
        ? liveApproval || undefined
        : liveApproval || session.pendingApproval || undefined;
      const pendingQuestion = authoritative
        ? liveQuestion || undefined
        : liveQuestion || session.pendingQuestion || undefined;
      if (
        next.pendingApproval !== pendingApproval ||
        next.pendingQuestion !== pendingQuestion
      ) {
        next = { ...next, pendingApproval, pendingQuestion };
      }
    }
    result.push(next);
  }
  return result;
}

export function buildManagedActionQueueRows(
  options: ManagedActionQueueBuildOptions,
): {
  rows: SessionActionQueueRow[];
  targets: Map<SessionActionQueueRow, ManagedActionRowTarget>;
} {
  const effective = overlayManagedActiveSessionAttention(options.sessions, {
    activeSessionId: options.activeSessionId,
    activeSummary: options.activeSummary,
    activeActions: options.activeActions,
    activeActionsLoaded: options.activeActionsLoaded,
    activeActionsError: options.activeActionsError,
  });
  const managedByAdapted = new WeakMap<
    DaemonSessionSummary,
    ManagedAgentSessionSummary
  >();
  const adapted: DaemonSessionSummary[] = [];
  for (const session of effective) {
    const workspaceKey = toManagedActionWorkspaceKey(
      session.workspace?.workspaceId,
    );
    const model = buildManagedSessionDetailsModel({
      session,
      label: session.title,
      folder: workspaceKey,
    });
    const summary: DaemonSessionSummary = {
      ...model.session,
      displayName: session.title,
    };
    managedByAdapted.set(summary, session);
    adapted.push(summary);
  }

  const items = buildSessionActionQueue(adapted, {
    inboxAcks: options.inboxAcks,
    isNewComment: options.isNewComment,
  });
  const mapped = buildSessionActionQueueRows(items, {
    getWorkspaceLabel: (session) => {
      const wsId = managedByAdapted.get(session)?.workspace?.workspaceId;
      return wsId
        ? (options.workspaceLabelMap.get(wsId) ?? wsId)
        : options.noWorkspaceLabel;
    },
    untitledLabel: options.untitledLabel,
    isCurrent: (session) =>
      Boolean(options.activeNavigation) &&
      options.activeSessionId === session.sessionId,
  });

  const rows: SessionActionQueueRow[] = [];
  const targets = new Map<SessionActionQueueRow, ManagedActionRowTarget>();
  for (const [row, adaptedSession] of mapped) {
    const managed = managedByAdapted.get(adaptedSession);
    rows.push(row);
    targets.set(row, {
      sessionId: adaptedSession.sessionId,
      workspaceId: managed?.workspace?.workspaceId,
    });
  }
  return { rows, targets };
}

export async function scanManagedActionSessions(
  provider: ManagedAgentProvider,
  options: {
    clientId: string;
    signal: AbortSignal;
    onPage?: (sessions: ManagedAgentSessionSummary[]) => void;
  },
): Promise<{
  sessions: ManagedAgentSessionSummary[];
  complete: boolean;
}> {
  const byId = new Map<string, ManagedAgentSessionSummary>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let complete = true;
  try {
    do {
      const page = await provider.listSessions({
        clientId: options.clientId,
        ...(provider.lifecycle ? { archiveState: 'unarchived' as const } : {}),
        ...(cursor ? { cursor } : {}),
        limit: MANAGED_ACTION_PAGE_LIMIT,
        signal: options.signal,
      });
      if (options.signal.aborted) {
        return { sessions: [...byId.values()], complete: false };
      }
      for (const session of page.sessions) {
        byId.set(session.sessionId, session);
      }
      options.onPage?.([...byId.values()]);
      cursor = page.nextCursor?.trim() || undefined;
      if (cursor) {
        if (seenCursors.has(cursor)) {
          complete = false;
          break;
        }
        seenCursors.add(cursor);
      }
    } while (cursor);
  } catch {
    complete = false;
  }
  return { sessions: [...byId.values()], complete };
}
