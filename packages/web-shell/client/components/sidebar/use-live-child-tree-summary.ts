/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type {
  SessionTreeChildStatusCounts,
  SessionTreeRenderOptions,
} from './sessionTree';

export interface LiveChildTreeSummary {
  childSessionCount?: number;
  childStatusCounts?: SessionTreeChildStatusCounts;
}

export interface LiveChildSummaryTarget {
  identity: string;
  standalone?: unknown;
  childSessionCount?: number;
  childStatusCounts?: SessionTreeChildStatusCounts;
  childrenFromTree?: boolean;
}

export interface LiveChildTreeSummaryStore {
  record: (
    identity: string,
    tree: SessionTreeRenderOptions | undefined,
  ) => void;
  fieldsFor: (target: LiveChildSummaryTarget) => {
    childSessionCount?: number;
    childStatusCounts?: SessionTreeChildStatusCounts;
  };
}

function sameChildStatusCounts(
  a?: SessionTreeChildStatusCounts,
  b?: SessionTreeChildStatusCounts,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.total === b.total &&
    a.running === b.running &&
    a.approval === b.approval &&
    a.input === b.input &&
    a.continuation === b.continuation &&
    a.error === b.error &&
    a.unread === b.unread &&
    a.idle === b.idle
  );
}

function sameLiveChildSummary(
  a: LiveChildTreeSummary | undefined,
  b: LiveChildTreeSummary | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.childSessionCount === b.childSessionCount &&
    sameChildStatusCounts(a.childStatusCounts, b.childStatusCounts)
  );
}

function withLiveChildSummary<T extends LiveChildSummaryTarget>(
  target: T | null,
  live: LiveChildTreeSummary | undefined,
): T | null {
  if (!target?.childrenFromTree || target.standalone || !live) return target;
  if (
    live.childSessionCount === target.childSessionCount &&
    sameChildStatusCounts(live.childStatusCounts, target.childStatusCounts)
  ) {
    return target;
  }
  return {
    ...target,
    childSessionCount: live.childSessionCount,
    childStatusCounts: live.childStatusCounts,
  };
}

function resolveLiveChildSummaryFields(
  summaries: ReadonlyMap<string, LiveChildTreeSummary>,
  target: LiveChildSummaryTarget,
): {
  childSessionCount?: number;
  childStatusCounts?: SessionTreeChildStatusCounts;
} {
  const live =
    !target.standalone && target.childrenFromTree
      ? summaries.get(target.identity)
      : undefined;
  return live
    ? {
        childSessionCount: live.childSessionCount,
        childStatusCounts: live.childStatusCounts,
      }
    : {
        childSessionCount: target.childSessionCount,
        childStatusCounts: target.childStatusCounts,
      };
}

export function useLiveChildTreeSummarySync<
  TSheet extends LiveChildSummaryTarget,
  TDialog extends LiveChildSummaryTarget,
>(
  actionSheetTarget: TSheet | null,
  detailsDialogTarget: TDialog | null,
  setActionSheetTarget: Dispatch<SetStateAction<TSheet | null>>,
  setDetailsDialogTarget: Dispatch<SetStateAction<TDialog | null>>,
): LiveChildTreeSummaryStore {
  const summariesRef = useRef(new Map<string, LiveChildTreeSummary>());
  const openIdentitiesRef = useRef(new Set<string>());
  const pendingRef = useRef(new Map<string, LiveChildTreeSummary>());
  const flushScheduledRef = useRef(false);
  const [, forceRender] = useReducer((version: number) => version + 1, 0);

  const openIdentities = new Set<string>();
  if (actionSheetTarget?.childrenFromTree && !actionSheetTarget.standalone) {
    openIdentities.add(actionSheetTarget.identity);
  }
  if (
    detailsDialogTarget?.childrenFromTree &&
    !detailsDialogTarget.standalone
  ) {
    openIdentities.add(detailsDialogTarget.identity);
  }

  useLayoutEffect(() => {
    openIdentitiesRef.current = openIdentities;
    for (const key of Array.from(summariesRef.current.keys())) {
      if (!openIdentities.has(key)) summariesRef.current.delete(key);
    }
    for (const key of Array.from(pendingRef.current.keys())) {
      if (!openIdentities.has(key)) pendingRef.current.delete(key);
    }
    const summaries = summariesRef.current;
    setActionSheetTarget((current) =>
      withLiveChildSummary(
        current,
        current ? summaries.get(current.identity) : undefined,
      ),
    );
    setDetailsDialogTarget((current) =>
      withLiveChildSummary(
        current,
        current ? summaries.get(current.identity) : undefined,
      ),
    );
  });

  useLayoutEffect(
    () => () => {
      openIdentitiesRef.current = new Set();
      summariesRef.current.clear();
      pendingRef.current.clear();
    },
    [],
  );

  return useMemo(
    () => ({
      record: (identity, tree) => {
        if (!openIdentitiesRef.current.has(identity)) return;
        const next: LiveChildTreeSummary =
          tree && tree.childCount > 0
            ? {
                childSessionCount: tree.childCount,
                childStatusCounts: tree.childStatusCounts,
              }
            : {};
        const current =
          pendingRef.current.get(identity) ??
          summariesRef.current.get(identity);
        if (sameLiveChildSummary(current, next)) return;
        pendingRef.current.set(identity, next);
        if (flushScheduledRef.current) return;
        flushScheduledRef.current = true;
        queueMicrotask(() => {
          flushScheduledRef.current = false;
          const pending = pendingRef.current;
          if (pending.size === 0) return;
          let changed = false;
          for (const [key, summary] of pending) {
            if (!openIdentitiesRef.current.has(key)) continue;
            if (sameLiveChildSummary(summariesRef.current.get(key), summary)) {
              continue;
            }
            summariesRef.current.set(key, summary);
            changed = true;
          }
          pending.clear();
          if (changed) forceRender();
        });
      },
      fieldsFor: (target) =>
        resolveLiveChildSummaryFields(summariesRef.current, target),
    }),
    [forceRender],
  );
}

export function LiveChildTreeSummaryRecorder({
  store,
  identity,
  tree,
}: {
  store: LiveChildTreeSummaryStore;
  identity: string;
  tree: SessionTreeRenderOptions | undefined;
}) {
  useLayoutEffect(() => {
    store.record(identity, tree);
  });
  useLayoutEffect(
    () => () => {
      store.record(identity, undefined);
    },
    [store, identity],
  );
  return null;
}
