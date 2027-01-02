// @vitest-environment jsdom
/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  SessionTreeChildStatusCounts,
  SessionTreeRenderOptions,
} from './sessionTree';
import {
  LiveChildTreeSummaryRecorder,
  useLiveChildTreeSummarySync,
  type LiveChildSummaryTarget,
  type LiveChildTreeSummaryStore,
} from './use-live-child-tree-summary';

interface TestTarget extends LiveChildSummaryTarget {
  childSessionCount?: number;
  childStatusCounts?: SessionTreeChildStatusCounts;
  childrenFromTree?: boolean;
}

function counts(running: number): SessionTreeChildStatusCounts {
  return {
    total: 1,
    running,
    approval: 0,
    input: 0,
    continuation: 0,
    error: 0,
    unread: 0,
    idle: 1 - running,
  };
}

function treeWithRunning(running: number): SessionTreeRenderOptions {
  return {
    depth: 0,
    childCount: 1,
    expanded: false,
    isLastChild: false,
    childStatus: 'running',
    childStatusCount: 1,
    childStatusCounts: counts(running),
    onToggle: () => {},
  };
}

function Child({
  store,
  storeRef,
}: {
  store: LiveChildTreeSummaryStore;
  storeRef: { current: LiveChildTreeSummaryStore | null };
}) {
  const [running, setRunning] = useState(1);
  storeRef.current = store;
  return (
    <>
      <LiveChildTreeSummaryRecorder
        store={store}
        identity="parent"
        tree={treeWithRunning(running)}
      />
      <LiveChildTreeSummaryRecorder
        store={store}
        identity="closed-other"
        tree={treeWithRunning(9)}
      />
      <button data-testid="bump" type="button" onClick={() => setRunning(2)}>
        bump
      </button>
    </>
  );
}

function Harness({
  storeRef,
}: {
  storeRef: { current: LiveChildTreeSummaryStore | null };
}) {
  const [sheetTarget, setSheetTarget] = useState<TestTarget | null>({
    identity: 'parent',
    childrenFromTree: true,
    childSessionCount: 1,
    childStatusCounts: counts(1),
  });
  const [detailsTarget, setDetailsTarget] = useState<TestTarget | null>(null);
  const store = useLiveChildTreeSummarySync(
    sheetTarget,
    detailsTarget,
    setSheetTarget,
    setDetailsTarget,
  );
  const fields = sheetTarget ? store.fieldsFor(sheetTarget) : undefined;
  return (
    <div>
      <span data-testid="sheet-count">
        {fields?.childStatusCounts?.running}
      </span>
      <button
        data-testid="close"
        type="button"
        onClick={() => setSheetTarget(null)}
      >
        close
      </button>
      <Child store={store} storeRef={storeRef} />
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('useLiveChildTreeSummarySync', () => {
  it('updates an open target when only a child renderer records a new tree summary', async () => {
    const storeRef: { current: LiveChildTreeSummaryStore | null } = {
      current: null,
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<Harness storeRef={storeRef} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="sheet-count"]')?.textContent,
    ).toBe('1');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="bump"]')!
        .click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="sheet-count"]')?.textContent,
    ).toBe('2');

    // Identities outside the open targets are ignored by record().
    expect(
      storeRef.current!.fieldsFor({
        identity: 'closed-other',
        childrenFromTree: true,
        childSessionCount: 5,
        childStatusCounts: counts(0),
      }).childSessionCount,
    ).toBe(5);
  });

  it('clears tracked summaries when the open target closes', async () => {
    const storeRef: { current: LiveChildTreeSummaryStore | null } = {
      current: null,
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<Harness storeRef={storeRef} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="bump"]')!
        .click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="close"]')!
        .click();
      await Promise.resolve();
    });

    expect(
      storeRef.current!.fieldsFor({
        identity: 'parent',
        childrenFromTree: true,
        childSessionCount: 7,
        childStatusCounts: counts(0),
      }).childSessionCount,
    ).toBe(7);
    expect(
      storeRef.current!.fieldsFor({
        identity: 'parent',
        childrenFromTree: true,
        childSessionCount: 7,
        childStatusCounts: counts(0),
      }).childStatusCounts,
    ).toEqual(counts(0));
  });

  it('tracks a target opened after initial render and clears when the recorder unmounts', async () => {
    const storeRef: { current: LiveChildTreeSummaryStore | null } = {
      current: null,
    };
    function RecordingChild({ store }: { store: LiveChildTreeSummaryStore }) {
      const [running, setRunning] = useState(3);
      const [mounted, setMounted] = useState(true);
      return (
        <>
          {mounted ? (
            <LiveChildTreeSummaryRecorder
              store={store}
              identity="parent"
              tree={treeWithRunning(running)}
            />
          ) : null}
          <button
            data-testid="lazy-bump"
            type="button"
            onClick={() => setRunning(4)}
          >
            bump
          </button>
          <button
            data-testid="hide-recorder"
            type="button"
            onClick={() => setMounted(false)}
          >
            hide
          </button>
        </>
      );
    }
    function LazyHarness() {
      const [sheetTarget, setSheetTarget] = useState<TestTarget | null>(null);
      const [detailsTarget, setDetailsTarget] = useState<TestTarget | null>(
        null,
      );
      const store = useLiveChildTreeSummarySync(
        sheetTarget,
        detailsTarget,
        setSheetTarget,
        setDetailsTarget,
      );
      storeRef.current = store;
      const fields = sheetTarget ? store.fieldsFor(sheetTarget) : undefined;
      return (
        <div>
          <span data-testid="lazy-count">
            {fields?.childStatusCounts?.running ?? ''}
          </span>
          <button
            data-testid="open"
            type="button"
            onClick={() =>
              setSheetTarget({ identity: 'parent', childrenFromTree: true })
            }
          >
            open
          </button>
          <RecordingChild store={store} />
        </div>
      );
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<LazyHarness />);
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="open"]')!
        .click();
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="lazy-bump"]')!
        .click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="lazy-count"]')?.textContent,
    ).toBe('4');
    expect(
      storeRef.current!.fieldsFor({
        identity: 'parent',
        childrenFromTree: true,
      }).childStatusCounts,
    ).toEqual(counts(4));

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="hide-recorder"]')!
        .click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="lazy-count"]')?.textContent,
    ).toBe('');
    expect(
      storeRef.current!.fieldsFor({
        identity: 'parent',
        childrenFromTree: true,
      }).childStatusCounts,
    ).toBeUndefined();
  });
});
