/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useI18n } from '../../i18n';
import {
  derivePrAttention,
  subscribePrAttentionAck,
} from '../../utils/prAttention';
import {
  ACK_STORAGE_KEY,
  INBOX_ACKS_CHANGED_EVENT,
  readInboxAckMap,
} from '../event-inbox/event-inbox-model';
import {
  SessionActionQueue,
  type SessionActionQueueProps,
  type SessionActionQueueRow,
  useSessionActionView,
} from '../sidebar/SessionActionQueue';
import type {
  ManagedAgentProvider,
  ManagedAgentSessionSummary,
  ManagedAgentWorkspace,
} from './managed-agent-provider';
import type { ManagedActionsState } from './use-managed-actions';
import {
  buildManagedActionQueueRows,
  scanManagedActionSessions,
} from './managed-action-queue';
import {
  buildManagedWorkspaceLabelMap,
  type ManagedSidebarHostFilters,
} from './managed-sidebar-bridge';

const MANAGED_ACTION_FILTERED_POLL_MS = 15_000;

export interface ManagedSidebarActionQueueSnapshot {
  readonly active: boolean;
  readonly rows: readonly SessionActionQueueRow[];
  readonly coverage: SessionActionQueueProps['coverage'];
  readonly onSelect: (row: SessionActionQueueRow) => void;
  readonly onRetry: () => void;
}

export interface UseManagedActionQueueOptions {
  provider: ManagedAgentProvider;
  clientId: string;
  /** True when mounted in dual-source WebShellSidebar (`home`), false in standalone/embedded Managed. */
  home: boolean;
  /** Standalone/embedded visibility gate (e.g. unarchived and not inline-searching). */
  standaloneVisible: boolean;
  /** Dual-source host flags forwarded via ManagedSidebarHostFilters. */
  sidebarHostFilters?: Pick<
    ManagedSidebarHostFilters,
    'actionQueueEnabled' | 'actionQueueFiltered'
  >;
  /** Initial / background-polled unarchived sessions already loaded by ManagedSessionsPage. */
  loadedSessions: readonly ManagedAgentSessionSummary[];
  /** Increments when the page performs an explicit list refresh or mutation. */
  refreshKey: number;
  workspaces: readonly ManagedAgentWorkspace[];
  activeSessionId?: string;
  activeSummary?: ManagedAgentSessionSummary;
  activeNavigation: boolean;
  approvals: Pick<ManagedActionsState, 'actions' | 'loaded' | 'loadError'>;
  onSelectSession: (sessionId: string, workspaceId?: string) => void;
}

interface ScanState {
  scopeKey: string;
  refreshKey: number;
  sessions: ManagedAgentSessionSummary[];
  loadedAtStartById: ReadonlyMap<string, ManagedAgentSessionSummary>;
  complete: boolean;
  loading: boolean;
}

function indexById(
  sessions: readonly ManagedAgentSessionSummary[],
): Map<string, ManagedAgentSessionSummary> {
  return new Map(sessions.map((session) => [session.sessionId, session]));
}

export function useManagedActionQueue({
  provider,
  clientId,
  home,
  standaloneVisible,
  sidebarHostFilters,
  loadedSessions,
  refreshKey,
  workspaces,
  activeSessionId,
  activeSummary,
  activeNavigation,
  approvals,
  onSelectSession,
}: UseManagedActionQueueOptions): {
  standaloneProps?: Omit<SessionActionQueueProps, 'children'>;
  snapshot?: ManagedSidebarActionQueueSnapshot;
  wrap: (children: ReactNode) => ReactNode;
} {
  const hostEnabled = sidebarHostFilters?.actionQueueEnabled ?? false;
  const hostFiltered = sidebarHostFilters?.actionQueueFiltered ?? false;
  const activeActions = approvals.actions;
  const activeActionsLoaded = approvals.loaded;
  const activeActionsError = approvals.loadError;
  const { t } = useI18n();
  const view = useSessionActionView(`managed:${provider.storageKey}`);
  const standaloneAvailable = !home && standaloneVisible;
  if (!standaloneAvailable && view.open) view.setOpen(false);
  const enabled = home ? hostEnabled : standaloneAvailable && view.enabled;
  const filtered = home
    ? hostEnabled && hostFiltered
    : standaloneAvailable && view.filter !== 'all';

  const [retryCount, setRetryCount] = useState(0);
  const [ackVersion, setAckVersion] = useState(0);
  const effectiveRefresh = refreshKey + retryCount;
  const scopeKey = `${provider.storageKey}\0${clientId}`;

  const [scan, setScan] = useState<ScanState>();
  const loadedSessionsRef = useRef(loadedSessions);
  loadedSessionsRef.current = loadedSessions;
  const workspaceLabelMap = useMemo(
    () => buildManagedWorkspaceLabelMap(workspaces),
    [workspaces],
  );

  // Subscribe to Inbox and PR acknowledgement updates while any Managed surface can display badges or rows.
  const ackActive = home || standaloneAvailable;
  useEffect(() => {
    if (!ackActive) return;
    const bump = () => setAckVersion((v) => v + 1);
    const unsubscribePr = subscribePrAttentionAck(bump);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ACK_STORAGE_KEY) bump();
    };
    window.addEventListener(INBOX_ACKS_CHANGED_EVENT, bump);
    window.addEventListener('storage', onStorage);
    return () => {
      unsubscribePr();
      window.removeEventListener(INBOX_ACKS_CHANGED_EVENT, bump);
      window.removeEventListener('storage', onStorage);
    };
  }, [ackActive]);

  // On-demand cursor scan whenever enabled, plus low-frequency visibility-aware refresh while filtered.
  useEffect(() => {
    if (!enabled) {
      setScan(undefined);
      return;
    }
    let disposed = false;
    let activeController: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isHidden = () =>
      document.hidden || document.visibilityState === 'hidden';

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const schedulePoll = () => {
      clearTimer();
      if (!filtered || disposed || isHidden()) return;
      timer = setTimeout(() => {
        if (disposed || isHidden()) return;
        void runScan(true);
      }, MANAGED_ACTION_FILTERED_POLL_MS);
    };

    const runScan = async (background: boolean) => {
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      const loadedAtStartById = indexById(loadedSessionsRef.current);
      if (!background) {
        setScan((prev) => ({
          scopeKey,
          refreshKey: effectiveRefresh,
          sessions: prev?.scopeKey === scopeKey ? prev.sessions : [],
          loadedAtStartById,
          complete: false,
          loading: true,
        }));
      }
      const result = await scanManagedActionSessions(provider, {
        clientId,
        signal: controller.signal,
        onPage: (pageSessions) => {
          if (disposed || controller.signal.aborted || background) return;
          setScan({
            scopeKey,
            refreshKey: effectiveRefresh,
            sessions: pageSessions,
            loadedAtStartById,
            complete: false,
            loading: true,
          });
        },
      });
      if (disposed || controller.signal.aborted) return;
      setScan((prev) => {
        const retained =
          result.complete || result.sessions.length > 0
            ? result.sessions
            : prev?.scopeKey === scopeKey
              ? prev.sessions
              : [];
        return {
          scopeKey,
          refreshKey: effectiveRefresh,
          sessions: retained,
          loadedAtStartById,
          complete: result.complete,
          loading: false,
        };
      });
      schedulePoll();
    };

    const onVisibilityChange = () => {
      if (!filtered || disposed) return;
      if (isHidden()) {
        clearTimer();
        activeController?.abort();
      } else {
        void runScan(true);
      }
    };

    void runScan(false);
    if (filtered) {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      disposed = true;
      clearTimer();
      activeController?.abort();
      if (filtered) {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [enabled, filtered, provider, clientId, scopeKey, effectiveRefresh]);

  const currentScan = scan && scan.scopeKey === scopeKey ? scan : undefined;
  const effectiveSessions = useMemo(() => {
    if (!enabled) return loadedSessions;
    if (currentScan?.complete) {
      // Preserve scanned membership, but overlay any live updates applied to
      // loadedSessions after the scan began (e.g. background polling or rename).
      const loadedById = indexById(loadedSessions);
      return currentScan.sessions.map((scanned) => {
        const live = loadedById.get(scanned.sessionId);
        if (!live) return scanned;
        const atStart = currentScan.loadedAtStartById.get(scanned.sessionId);
        return live !== atStart ? live : scanned;
      });
    }
    // While loading or after partial failure, retain both scanned and known loaded rows
    // (letting newer scanned rows supersede unchanged loaded rows by sessionId).
    const merged = new Map<string, ManagedAgentSessionSummary>();
    for (const session of loadedSessions) {
      merged.set(session.sessionId, session);
    }
    for (const session of currentScan?.sessions ?? []) {
      const live = merged.get(session.sessionId);
      const atStart = currentScan?.loadedAtStartById.get(session.sessionId);
      if (!live || live === atStart) {
        merged.set(session.sessionId, session);
      }
    }
    return [...merged.values()];
  }, [enabled, currentScan, loadedSessions]);

  const { rows, targets } = useMemo(() => {
    void ackVersion;
    return buildManagedActionQueueRows({
      sessions: effectiveSessions,
      workspaceLabelMap,
      noWorkspaceLabel: t('sidebar.noWorkspaceSessions'),
      untitledLabel: t('sidebar.untitledSession'),
      activeSessionId,
      activeSummary,
      activeNavigation,
      activeActions,
      activeActionsLoaded,
      activeActionsError,
      inboxAcks: readInboxAckMap(),
      isNewComment: (id, pr) => derivePrAttention(id, pr).hasNewComment,
    });
  }, [
    ackVersion,
    effectiveSessions,
    workspaceLabelMap,
    t,
    activeSessionId,
    activeSummary,
    activeNavigation,
    activeActions,
    activeActionsLoaded,
    activeActionsError,
  ]);

  const coverage: SessionActionQueueProps['coverage'] = !enabled
    ? 'partial'
    : !currentScan ||
        currentScan.loading ||
        currentScan.refreshKey !== effectiveRefresh
      ? 'loading'
      : currentScan.complete
        ? 'complete'
        : effectiveSessions.length > 0
          ? 'partial'
          : 'error';

  const selectRef = useRef(onSelectSession);
  selectRef.current = onSelectSession;
  const targetsRef = useRef(targets);
  targetsRef.current = targets;

  const onSelect = useCallback((row: SessionActionQueueRow) => {
    const target = targetsRef.current.get(row);
    if (target) selectRef.current(target.sessionId, target.workspaceId);
  }, []);

  const onRetry = useCallback(() => {
    setRetryCount((v) => v + 1);
  }, []);

  const snapshot = useMemo<ManagedSidebarActionQueueSnapshot | undefined>(
    () =>
      home
        ? {
            active: enabled,
            rows,
            coverage,
            onSelect,
            onRetry,
          }
        : undefined,
    [home, enabled, rows, coverage, onSelect, onRetry],
  );

  const standaloneProps = standaloneAvailable
    ? {
        view,
        rows,
        coverage,
        onSelect,
        onRetry,
      }
    : undefined;

  return {
    standaloneProps,
    snapshot,
    wrap: (children) =>
      standaloneProps
        ? createElement(SessionActionQueue, standaloneProps, children)
        : children,
  };
}
