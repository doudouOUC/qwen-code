import { useEffect, useMemo, useState } from 'react';
import type {
  DaemonSessionLiveState,
  DaemonSessionSummary,
  DaemonWorkspaceCapability,
} from '@qwen-code/sdk/daemon';
import { autofixPrWatchesKey } from '../../hooks/useAutofixPrWatches';
import { useI18n } from '../../i18n';
import { indexAutofixPrWatches } from '../../utils/autofixPrWatches';
import { getSessionCatalogStore } from '../../session-catalog/session-catalog-store';
import { isAbsolutePath } from './WorkspaceSection';
import {
  derivePrAttention,
  subscribePrAttentionAck,
} from '../../utils/prAttention';
import {
  disambiguateWorkspaceLabels,
  workspaceLabel,
} from '../../utils/workspace';
import {
  type AutofixPrContextValue,
  isAutofixWatchStateReady,
} from '../autofixPr/AutofixPrContext';
import {
  ACK_STORAGE_KEY,
  INBOX_ACKS_CHANGED_EVENT,
  readInboxAckMap,
} from '../event-inbox/event-inbox-model';
import {
  type SessionActionQueueProps,
  type SessionActionQueueRow,
  useSessionActionView,
} from './SessionActionQueue';
import {
  buildSessionActionQueue,
  type SessionActionItem,
} from './session-action-queue';
import { buildSessionActionQueueRows } from './session-action-queue-rows';
import { actionSession, loadedActionEntries } from './SidebarNeedsAction';
import {
  type SessionActionCatalogOptions,
  useSessionActionCatalog,
} from './use-session-action-catalog';
import type { ManagedSidebarActionQueueSnapshot } from '../managed/use-managed-action-queue';

export function useSidebarActionQueue({
  visible,
  localEnabled = true,
  view: providedView,
  managed,
  attentionReady,
  liveStateCwds,
  daemonScope,
  workspaces,
  autofix,
  currentIdentity,
  onSelect,
  onDismissSurface,
  onStandaloneSessions,
  ...catalog
}: Omit<
  SessionActionCatalogOptions,
  'enabled' | 'scopeKey' | 'workspaces' | 'loaded'
> & {
  visible: boolean;
  localEnabled?: boolean;
  view?: ReturnType<typeof useSessionActionView>;
  managed?: ManagedSidebarActionQueueSnapshot;
  attentionReady: boolean;
  liveStateCwds: readonly string[];
  daemonScope: string;
  workspaces: DaemonWorkspaceCapability[];
  autofix: AutofixPrContextValue | null;
  currentIdentity: string | null;
  onSelect: (session: SessionActionItem['session'], current: boolean) => void;
  onDismissSurface?: () => void;
  onStandaloneSessions?: (
    sessions: readonly DaemonSessionSummary[] | null,
  ) => void;
}): Omit<SessionActionQueueProps, 'children'> | undefined {
  const { t } = useI18n();
  const internalView = useSessionActionView(daemonScope);
  const view = providedView ?? internalView;
  const [retry, setRetry] = useState(0);
  const authorized = useMemo(
    () =>
      localEnabled
        ? workspaces.filter(
            (ws) =>
              ws.kind !== 'live' &&
              ws.trusted === true &&
              isAbsolutePath(ws.cwd) &&
              (!catalog.lockedWorkspaceCwd ||
                ws.cwd === catalog.lockedWorkspaceCwd),
          )
        : [],
    [localEnabled, workspaces, catalog.lockedWorkspaceCwd],
  );
  const includeStandalone = localEnabled && catalog.includeStandalone;
  const hasLocal = authorized.length > 0 || includeStandalone;
  const hasManaged = Boolean(managed);
  const available = visible && (hasLocal || hasManaged);
  const enabled = available && view.enabled;
  const localScanEnabled = enabled && hasLocal;
  if (!available && view.open) view.setOpen(false);
  const scopeKey = JSON.stringify([
    daemonScope,
    authorized.map((ws) => ws.id).sort(),
  ]);
  const store = getSessionCatalogStore(catalog.client);
  const [version, setVersion] = useState(0);
  const active = available && hasLocal && (attentionReady || view.enabled);
  const loaded = useMemo(() => {
    void version;
    return available && hasLocal && attentionReady
      ? loadedActionEntries(
          store,
          authorized,
          liveStateCwds,
          catalog.sessions,
          includeStandalone && !catalog.lockedWorkspaceCwd
            ? catalog.standaloneSessions
            : undefined,
        )
      : [];
  }, [
    available,
    hasLocal,
    attentionReady,
    store,
    authorized,
    liveStateCwds,
    catalog.sessions,
    includeStandalone,
    catalog.lockedWorkspaceCwd,
    catalog.standaloneSessions,
    version,
  ]);
  const {
    entries: scanned,
    loading,
    partial,
  } = useSessionActionCatalog({
    ...catalog,
    includeStandalone,
    loaded: localScanEnabled ? loaded : undefined,
    enabled: localScanEnabled,
    scopeKey,
    workspaces: authorized,
    refreshKey: (catalog.refreshKey ?? 0) + retry,
  });
  const entries = localScanEnabled ? scanned : loaded;
  const standaloneReport = useMemo(() => {
    if (!localScanEnabled || !includeStandalone || catalog.lockedWorkspaceCwd)
      return null;
    const standaloneRows = entries
      .filter(({ workspaceCwd }) => !workspaceCwd)
      .map(({ session }) => session);
    if (loading && standaloneRows.length === 0) return undefined;
    return standaloneRows;
  }, [
    localScanEnabled,
    includeStandalone,
    catalog.lockedWorkspaceCwd,
    entries,
    loading,
  ]);
  useEffect(() => {
    if (!onStandaloneSessions || standaloneReport === undefined) return;
    onStandaloneSessions(standaloneReport);
  }, [onStandaloneSessions, standaloneReport]);
  useEffect(() => () => onStandaloneSessions?.(null), [onStandaloneSessions]);
  useEffect(() => {
    if (!active) return;
    const update = () => setVersion((value) => value + 1);
    const liveSubscriptions = [
      store.subscribeCatalog(update),
      store.subscribeLiveStateErrors(update),
      store.subscribeWorkspaceLiveState(update),
      ...authorized.map(({ cwd }) => store.subscribeLiveSessions(cwd, update)),
    ];
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ACK_STORAGE_KEY) update();
    };
    const unsubscribe = subscribePrAttentionAck(update);
    window.addEventListener(INBOX_ACKS_CHANGED_EVENT, update);
    window.addEventListener('storage', onStorage);
    return () => {
      unsubscribe();
      for (const stop of liveSubscriptions) stop();
      window.removeEventListener(INBOX_ACKS_CHANGED_EVENT, update);
      window.removeEventListener('storage', onStorage);
    };
  }, [active, authorized, store]);
  // A missing live row clears waits, not errors. Keep that distinction when
  // the live feed later drops its snapshot, without retaining old summaries.
  const turnStates = useMemo(
    () =>
      new WeakMap<
        SessionActionItem['session'],
        DaemonSessionLiveState | undefined
      >(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- discard even reused summaries on authorization or view changes
    [store, scopeKey, enabled, catalog.lockedWorkspaceCwd],
  );
  useEffect(() => {
    if (!active) return;
    for (const { session, workspaceCwd } of entries) {
      if (!workspaceCwd) continue;
      const snapshot = store.getWorkspaceLiveSessions(workspaceCwd);
      if (!snapshot) continue;
      const live = snapshot.get(session.sessionId);
      if (live?.hasTurnError !== undefined || !turnStates.has(session))
        turnStates.set(session, live);
    }
  }, [active, entries, store, turnStates, version]);
  const watchIndex = useMemo(() => {
    if (!active || !autofix?.loaded) return undefined;
    // A stale clone can win the shared PR index or mark its head mismatched.
    const cwdByKey = new Map<string, string>();
    for (const { id, primary, cwd } of authorized) {
      if (isAutofixWatchStateReady(autofix, cwd))
        cwdByKey.set(autofixPrWatchesKey(primary ? undefined : id), cwd);
    }
    return indexAutofixPrWatches(
      new Map([...autofix.lists].filter(([key]) => cwdByKey.has(key))),
      cwdByKey,
    );
  }, [active, autofix, authorized]);
  const rows = useMemo(() => {
    const result = new Map<
      SessionActionQueueRow,
      SessionActionItem['session']
    >();
    if (!active) return result;
    // Live waits and acknowledgements change independently of the paged scan.
    void version;
    const labels = new Map(
      disambiguateWorkspaceLabels(
        authorized.map((ws) => ({ cwd: ws.cwd, label: workspaceLabel(ws) })),
      ).map(({ cwd, label }) => [cwd, label]),
    );
    const items = buildSessionActionQueue(
      entries.map((entry) =>
        actionSession(entry, store, turnStates, attentionReady),
      ),
      {
        watchIndex,
        inboxAcks: readInboxAckMap(),
        isNewComment: (id, pr) => derivePrAttention(id, pr).hasNewComment,
      },
    );
    // The catalog provides one summary object per (owner, sessionId).
    return buildSessionActionQueueRows(items, {
      getWorkspaceLabel: ({ workspaceCwd }) =>
        labels.get(workspaceCwd) ?? t('sidebar.noWorkspaceSessions'),
      untitledLabel: t('sidebar.untitledSession'),
      isCurrent: ({ workspaceCwd, sessionId }) =>
        currentIdentity ===
        (workspaceCwd
          ? `${workspaceCwd}\0${sessionId}`
          : JSON.stringify(['standalone', sessionId])),
    });
  }, [
    active,
    attentionReady,
    authorized,
    entries,
    watchIndex,
    currentIdentity,
    t,
    store,
    turnStates,
    version,
  ]);
  if (!available) return undefined;
  const localCoverage: SessionActionQueueProps['coverage'] = !hasLocal
    ? 'complete'
    : !enabled
      ? 'partial'
      : loading
        ? 'loading'
        : partial
          ? entries.length
            ? 'partial'
            : 'error'
          : attentionReady
            ? 'complete'
            : 'partial';
  const managedCoverage: SessionActionQueueProps['coverage'] = !managed
    ? 'complete'
    : !enabled
      ? 'partial'
      : !managed.active
        ? 'loading'
        : managed.coverage;
  const combinedRows = managed
    ? [...rows.keys(), ...managed.rows]
    : [...rows.keys()];
  const coverage: SessionActionQueueProps['coverage'] = !enabled
    ? 'partial'
    : localCoverage === 'loading' || managedCoverage === 'loading'
      ? 'loading'
      : localCoverage === 'complete' && managedCoverage === 'complete'
        ? 'complete'
        : (!hasLocal && managedCoverage === 'error') ||
            (!hasManaged && localCoverage === 'error') ||
            (localCoverage === 'error' && managedCoverage === 'error') ||
            ((localCoverage === 'error' || managedCoverage === 'error') &&
              combinedRows.length === 0 &&
              entries.length === 0)
          ? 'error'
          : 'partial';
  return {
    view,
    rows: combinedRows,
    coverage,
    onRetry: () => {
      if (hasLocal) setRetry((value) => value + 1);
      managed?.onRetry();
    },
    onSelect: (row) => {
      const session = rows.get(row);
      if (session) {
        onSelect(session, Boolean(row.current));
        return;
      }
      if (managed) {
        onDismissSurface?.();
        managed.onSelect(row);
      }
    },
  };
}
