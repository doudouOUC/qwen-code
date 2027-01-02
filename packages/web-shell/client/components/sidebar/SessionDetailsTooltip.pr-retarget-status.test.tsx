// @vitest-environment jsdom
/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DaemonSessionPrInfo,
  DaemonSessionPrRetargetInfo,
  DaemonSessionSummary,
} from '@qwen-code/sdk/daemon';
import { I18nProvider, type Language } from '../../i18n';
import { WebShellPortalRootContext } from '../../portalRoot';
import { WorkspaceRuntimeContext } from '../../utils/workspace-context';
import { SessionDetailsContent } from './SessionDetailsTooltip';

const HEAD_SHA = 'b'.repeat(40);

function makePr(
  overrides: Partial<DaemonSessionPrInfo> = {},
): DaemonSessionPrInfo {
  const now = new Date().toISOString();
  return {
    number: 102,
    url: 'https://github.com/QwenLM/qwen-code/pull/102',
    state: 'open',
    headRefName: 'feat/child',
    baseRefName: 'feat/parent',
    activity: {
      observedAt: now,
      commentsObservedAt: now,
      headSha: HEAD_SHA,
      mergeable: 'mergeable',
      mergeStateStatus: 'clean',
      checks: 'passing',
      reviewDecision: 'approved',
    },
    ...overrides,
  };
}

function makeSession(
  id: string,
  prs: DaemonSessionPrInfo[],
  extra: Partial<DaemonSessionSummary> = {},
): DaemonSessionSummary {
  return {
    sessionId: id,
    workspaceCwd: '/repo',
    displayName: `Session ${id}`,
    prs,
    ...extra,
  } as DaemonSessionSummary;
}

function makeRetargetInfo(
  overrides: Partial<DaemonSessionPrRetargetInfo> = {},
): DaemonSessionPrRetargetInfo {
  return {
    state: 'open',
    isCrossRepository: false,
    title: 'feat: stacked child PR',
    headRefName: 'feat/child',
    baseRefName: 'feat/parent',
    defaultBranch: 'main',
    branches: ['main', 'feat/parent', 'release/1.2'],
    viewerLogin: 'wenshao',
    viewerCanUpdate: true,
    ...overrides,
  };
}

describe('SessionDetailsContent stacked PR retarget status & gating', () => {
  let host: HTMLDivElement;
  let portal: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    portal = document.createElement('div');
    document.body.appendChild(host);
    document.body.appendChild(portal);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    portal.remove();
    vi.restoreAllMocks();
  });

  const qh = (sel: string) => host.querySelector(sel);
  const qhBtn = (sel: string) => host.querySelector<HTMLButtonElement>(sel);
  const qBtn = (sel: string) => portal.querySelector<HTMLButtonElement>(sel);
  const click = (target: HTMLElement | null) =>
    act(async () => target?.click());

  async function flushMicrotasks() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function renderDetails(
    props: React.ComponentProps<typeof SessionDetailsContent>,
    language: Language = 'en',
  ) {
    return act(async () => {
      root.render(
        <I18nProvider language={language}>
          <WebShellPortalRootContext.Provider value={portal}>
            <WorkspaceRuntimeContext.Provider value={undefined}>
              <SessionDetailsContent {...props} />
            </WorkspaceRuntimeContext.Provider>
          </WebShellPortalRootContext.Provider>
        </I18nProvider>,
      );
    });
  }

  it('shows recommended target branch in both hint and CTA button for merged upstream (including non-main base)', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'release/1.2',
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    await renderDetails(
      {
        session: child,
        label: 'Child session',
        stackSessions: [parent, child],
        prActions: {
          retarget: {
            getRetargetInfo: vi.fn(async () => makeRetargetInfo()),
            retarget: vi.fn(),
          },
        },
      },
      'zh-CN',
    );
    await flushMicrotasks();

    const hint = qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]');
    expect(hint?.textContent).toContain('#101');
    expect(hint?.textContent).toContain('feat/parent');
    expect(hint?.textContent).toContain('release/1.2');

    const retargetBtn = qhBtn(
      `[data-web-shell-session-pr-retarget="${childPr.url}"]`,
    );
    expect(retargetBtn?.textContent).toContain('release/1.2');
  });

  it('shows retargeted confirmation and hides Retarget button once stacked PR targets merged base (main and release/1.2)', async () => {
    for (const targetBase of ['main', 'release/1.2'] as const) {
      const parentPr = makePr({
        number: 101,
        url: 'https://github.com/QwenLM/qwen-code/pull/101',
        state: 'merged',
        headRefName: 'feat/parent',
        baseRefName: targetBase,
      });
      const childPr = makePr({ baseRefName: targetBase });
      const parent = makeSession(`s-parent-${targetBase}`, [parentPr]);
      const child = makeSession(`s-child-${targetBase}`, [childPr], {
        worktree: {
          slug: 'child',
          path: '/wt/child',
          branch: 'feat/child',
          baseBranch: 'feat/parent',
        },
      });
      const getRetargetInfo = vi.fn(async () =>
        makeRetargetInfo({ baseRefName: targetBase }),
      );
      await renderDetails({
        session: child,
        label: 'Retargeted child',
        stackSessions: [parent, child],
        prActions: {
          retarget: {
            getRetargetInfo,
            retarget: vi.fn(),
          },
        },
        onSendSyncFollowUp: vi.fn(),
      });
      await flushMicrotasks();

      expect(getRetargetInfo).toHaveBeenCalledTimes(1);
      const retargetedHint = qh(
        '[data-web-shell-session-pr-stack-hint="retargeted"]',
      );
      expect(retargetedHint?.textContent).toContain('#101');
      expect(retargetedHint?.textContent).toContain(targetBase);
      expect(
        qh('[data-web-shell-session-pr-stack-hint="non-default-base"]'),
      ).toBeNull();
      expect(
        qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
      ).toBeNull();
    }
  });

  it('transitions from upstream-merged to retargeted immediately after direct retarget completes', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    let liveBaseRefName = 'feat/parent';
    const retarget = vi.fn(async () => {
      liveBaseRefName = 'main';
      return {
        retargeted: true as const,
        previousBaseRefName: 'feat/parent',
        baseRefName: 'main',
        headRefName: 'feat/child',
        pr: { ...childPr, baseRefName: 'main' },
      };
    });
    await renderDetails({
      session: child,
      label: 'Child session',
      stackSessions: [parent, child],
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({ baseRefName: liveBaseRefName }),
          ),
          retarget,
        },
      },
    });
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]'),
    ).not.toBeNull();
    const btn = qhBtn(`[data-web-shell-session-pr-retarget="${childPr.url}"]`);
    expect(btn?.textContent).toContain('Retarget to main…');

    await click(btn);
    await flushMicrotasks();
    await click(qBtn('[data-web-shell-retarget-submit-direct]'));
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]'),
    ).toBeNull();
    const retargetedHint = qh(
      '[data-web-shell-session-pr-stack-hint="retargeted"]',
    );
    expect(retargetedHint?.textContent).toContain('#101');
    expect(retargetedHint?.textContent).toContain('main');
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();
  });

  it('reconciles stale catalog baseRefName and terminal state using prefetched live retarget-info', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });

    // Live GitHub reports the PR is already retargeted to main.
    await renderDetails({
      session: child,
      label: 'Stale catalog child',
      stackSessions: [parent, child],
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({ baseRefName: 'main' }),
          ),
          retarget: vi.fn(),
        },
      },
      onSendSyncFollowUp: vi.fn(),
    });
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="retargeted"]')?.textContent,
    ).toContain('main');
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();

    // Live GitHub reports the PR is already merged on a fresh session.
    const terminalChild = makeSession('s-child-terminal', [childPr], {
      worktree: {
        slug: 'child-terminal',
        path: '/wt/child-terminal',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    await renderDetails({
      session: terminalChild,
      label: 'Terminal live child',
      stackSessions: [parent, terminalChild],
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({ state: 'merged' }),
          ),
          retarget: vi.fn(),
        },
      },
      onSendSyncFollowUp: vi.fn(),
    });
    await flushMicrotasks();

    expect(qh('[data-web-shell-session-pr-stack-hint]')).toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();
  });

  it('hides the Retarget button when viewerCanUpdate is false without session sync, but preserves it with session sync', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr]);
    const prActions = {
      retarget: {
        getRetargetInfo: vi.fn(async () =>
          makeRetargetInfo({ viewerCanUpdate: false }),
        ),
        retarget: vi.fn(),
      },
    };

    await renderDetails({
      session: child,
      label: 'No-write child',
      stackSessions: [parent, child],
      prActions,
    });
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]'),
    ).not.toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();

    // When session sync is wired, the button remains available for session sync.
    await renderDetails({
      session: child,
      label: 'No-write child',
      stackSessions: [parent, child],
      prActions,
      onSendSyncFollowUp: vi.fn(),
    });
    await flushMicrotasks();

    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).not.toBeNull();
  });

  it('recovers from failed or empty retarget-info via Retry button and on popover reopen, without flagging root PRs', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr]);

    // 1) Reject -> unverified + Retry -> resolves to verified upstream-merged + CTA
    const getRetargetInfo = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(makeRetargetInfo({ defaultBranch: '' }))
      .mockResolvedValueOnce(makeRetargetInfo());

    await renderDetails({
      session: child,
      label: 'Retry child',
      stackSessions: [parent, child],
      prActions: { retarget: { getRetargetInfo, retarget: vi.fn() } },
      resetSignal: true,
    });
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="unverified"]'),
    ).not.toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();

    // First Retry returns empty defaultBranch -> stays unverified.
    const retry = qhBtn('[data-web-shell-session-pr-stack-retry="102"]');
    retry?.focus();
    await click(retry);
    await flushMicrotasks();
    expect(document.activeElement).toBe(
      qh('[data-web-shell-session-pr-group="102"] a'),
    );
    expect(
      qh('[data-web-shell-session-pr-stack-hint="unverified"]'),
    ).not.toBeNull();

    // Closing and reopening the popover automatically retries failed prefetch.
    await renderDetails({
      session: child,
      label: 'Retry child',
      stackSessions: [parent, child],
      prActions: { retarget: { getRetargetInfo, retarget: vi.fn() } },
      resetSignal: false,
    });
    await renderDetails({
      session: child,
      label: 'Retry child',
      stackSessions: [parent, child],
      prActions: { retarget: { getRetargetInfo, retarget: vi.fn() } },
      resetSignal: true,
    });
    await flushMicrotasks();

    expect(getRetargetInfo).toHaveBeenCalledTimes(3);
    expect(
      qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]'),
    ).not.toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).not.toBeNull();

    // 2) Root PR targeting main with an open downstream child must NOT show
    // "Unable to confirm retarget status" if retarget-info fails.
    const openParentPr = makePr({
      number: 201,
      url: 'https://github.com/QwenLM/qwen-code/pull/201',
      state: 'open',
      headRefName: 'feat/root',
      baseRefName: 'main',
    });
    const openChildPr = makePr({
      number: 202,
      url: 'https://github.com/QwenLM/qwen-code/pull/202',
      state: 'open',
      headRefName: 'feat/leaf',
      baseRefName: 'feat/root',
    });
    const rootSession = makeSession('s-root', [openParentPr]);
    const leafSession = makeSession('s-leaf', [openChildPr]);
    await renderDetails({
      session: rootSession,
      label: 'Root session',
      stackSessions: [rootSession, leafSession],
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () => {
            throw new Error('rate limited');
          }),
          retarget: vi.fn(),
        },
      },
    });
    await flushMicrotasks();

    expect(qh('[data-web-shell-session-pr-stack-hint]')).toBeNull();
  });

  it('lets a successful retarget supersede stale live prefetch even when the result matches the catalog snapshot', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    // Catalog already shows the new base while live reads lag behind.
    const childPr = makePr({ baseRefName: 'main' });
    const parent = makeSession('s-parent-stale-live', [parentPr]);
    const child = makeSession('s-child-stale-live', [childPr], {
      worktree: {
        slug: 'child-stale-live',
        path: '/wt/child-stale-live',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    let liveBaseRefName = 'feat/parent';
    const getRetargetInfo = vi.fn(async () =>
      makeRetargetInfo({ baseRefName: liveBaseRefName }),
    );
    const retarget = vi.fn(async () => {
      liveBaseRefName = 'main';
      return {
        retargeted: true as const,
        previousBaseRefName: 'feat/parent',
        baseRefName: 'main',
        headRefName: 'feat/child',
        pr: { ...childPr, baseRefName: 'main' },
      };
    });
    await renderDetails({
      session: child,
      label: 'Stale live child',
      stackSessions: [parent, child],
      prActions: { retarget: { getRetargetInfo, retarget } },
    });
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]')
        ?.textContent,
    ).toContain('feat/parent');
    const btn = qhBtn(`[data-web-shell-session-pr-retarget="${childPr.url}"]`);
    expect(btn?.textContent).toContain('Retarget to main…');

    await click(btn);
    await flushMicrotasks();
    await click(qBtn('[data-web-shell-retarget-submit-direct]'));
    await flushMicrotasks();
    await flushMicrotasks();

    expect(retarget).toHaveBeenCalledTimes(1);
    expect(getRetargetInfo).toHaveBeenCalledTimes(2);
    expect(
      qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]'),
    ).toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();
    const retargetedHint = qh(
      '[data-web-shell-session-pr-stack-hint="retargeted"]',
    );
    expect(retargetedHint?.textContent).toContain('#101');
    expect(retargetedHint?.textContent).toContain('main');
    expect(
      qh('[data-web-shell-session-pr-action-feedback="success"]')?.textContent,
    ).toContain('Base branch changed to main.');
  });

  it('warns toward the next layer when the retargeted base merged upstream', async () => {
    const baseLayerPr = makePr({
      number: 100,
      url: 'https://github.com/QwenLM/qwen-code/pull/100',
      state: 'merged',
      headRefName: 'release/1.2',
      baseRefName: 'main',
    });
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'release/1.2',
    });
    const childPr = makePr({
      number: 102,
      source: 'create',
      headRefName: 'feat/child',
      baseRefName: 'release/1.2',
      dependsOnPrs: [{ number: 101, url: parentPr.url }],
    });
    const baseLayer = makeSession('s-base-layer', [baseLayerPr]);
    const parent = makeSession('s-parent-three-layer', [parentPr]);
    const child = makeSession('s-child-three-layer', [childPr], {
      worktree: {
        slug: 'child-three-layer',
        path: '/wt/child-three-layer',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    const getRetargetInfo = vi.fn(async () =>
      makeRetargetInfo({
        baseRefName: 'release/1.2',
        branches: ['main', 'release/1.2', 'feat/parent'],
      }),
    );
    await renderDetails({
      session: child,
      label: 'Three layer child',
      stackSessions: [baseLayer, parent, child],
      prActions: { retarget: { getRetargetInfo, retarget: vi.fn() } },
      onSendSyncFollowUp: vi.fn(),
    });
    await flushMicrotasks();

    const hint = qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]');
    expect(hint?.textContent).toContain('#100');
    expect(hint?.textContent).toContain('release/1.2');
    expect(hint?.textContent).toContain('main');
    expect(
      qhBtn(`[data-web-shell-session-pr-retarget="${childPr.url}"]`)
        ?.textContent,
    ).toContain('Retarget to main…');
    expect(
      qh('[data-web-shell-session-pr-stack-hint="retargeted"]'),
    ).toBeNull();
    expect(
      qh('[data-web-shell-session-pr-stack-hint="non-default-base"]'),
    ).toBeNull();
  });

  it('fetches and confirms retargeted status for a custom default trunk, and shows unverified on lookup failure', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'feat/grandparent',
    });
    const childPr = makePr({ baseRefName: 'production' });
    const worktree = {
      slug: 'child-prod',
      path: '/wt/child-prod',
      branch: 'feat/child',
      baseBranch: 'feat/parent',
    };
    const parent = makeSession('s-parent-prod', [parentPr]);
    const child = makeSession('s-child-prod', [childPr], { worktree });
    const getRetargetInfo = vi.fn(async () =>
      makeRetargetInfo({
        baseRefName: 'production',
        defaultBranch: 'production',
        branches: ['production', 'feat/grandparent'],
      }),
    );
    await renderDetails({
      session: child,
      label: 'Custom default child',
      stackSessions: [parent, child],
      prActions: { retarget: { getRetargetInfo, retarget: vi.fn() } },
    });
    await flushMicrotasks();

    expect(getRetargetInfo).toHaveBeenCalled();
    const retargetedHint = qh(
      '[data-web-shell-session-pr-stack-hint="retargeted"]',
    );
    expect(retargetedHint?.textContent).toContain('#101');
    expect(retargetedHint?.textContent).toContain('production');
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();

    const failedParent = makeSession('s-parent-prod-fail', [parentPr]);
    const failedChild = makeSession('s-child-prod-fail', [childPr], {
      worktree,
    });
    const failingGet = vi.fn(async () => {
      throw new Error('unavailable');
    });
    await renderDetails({
      session: failedChild,
      label: 'Custom default failed child',
      stackSessions: [failedParent, failedChild],
      prActions: {
        retarget: { getRetargetInfo: failingGet, retarget: vi.fn() },
      },
    });
    await flushMicrotasks();

    expect(failingGet).toHaveBeenCalled();
    expect(
      qh('[data-web-shell-session-pr-stack-hint="unverified"]'),
    ).not.toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();
  });

  it('hides the Retarget button for open upstreams when only session sync is available and sync does not apply', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'open',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const worktree = {
      slug: 'child-open',
      path: '/wt/child-open',
      branch: 'feat/child',
      baseBranch: 'feat/parent',
    };
    const parent = makeSession('s-parent-open', [parentPr]);
    const child = makeSession('s-child-open', [childPr], { worktree });
    await renderDetails({
      session: child,
      label: 'Open upstream sync only',
      stackSessions: [parent, child],
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({ viewerCanUpdate: false }),
          ),
          retarget: vi.fn(),
        },
      },
      onSendSyncFollowUp: vi.fn(),
    });
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="open-upstream"]'),
    ).not.toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();

    const writableChild = makeSession('s-child-open-writable', [childPr], {
      worktree,
    });
    await renderDetails({
      session: writableChild,
      label: 'Open upstream writable',
      stackSessions: [parent, writableChild],
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({ viewerCanUpdate: true }),
          ),
          retarget: vi.fn(),
        },
      },
      onSendSyncFollowUp: vi.fn(),
    });
    await flushMicrotasks();

    expect(
      qh('[data-web-shell-session-pr-stack-hint="open-upstream"]'),
    ).not.toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).not.toBeNull();
  });

  it('preserves viewerCanUpdate permission gating after a PR update refreshes stale live fields', async () => {
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'release/1.2',
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const parent = makeSession('s-parent-refresh-perm', [parentPr]);
    const child = makeSession('s-child-refresh-perm', [childPr], {
      worktree: {
        slug: 'child-refresh-perm',
        path: '/wt/child-refresh-perm',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    const onRefreshPr = vi.fn(async () => ({ ...childPr }));
    await renderDetails({
      session: child,
      label: 'Refresh permission child',
      stackSessions: [parent, child],
      onRefreshPr,
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({
              baseRefName: 'feat/parent',
              viewerCanUpdate: false,
            }),
          ),
          retarget: vi.fn(),
        },
      },
    });
    await flushMicrotasks();

    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();
    const refreshBtn = qhBtn(
      `[data-web-shell-session-pr-refresh="${childPr.url}"]`,
    );
    expect(refreshBtn).not.toBeNull();
    await click(refreshBtn);
    await flushMicrotasks();

    expect(onRefreshPr).toHaveBeenCalledTimes(1);
    expect(
      qh('[data-web-shell-session-pr-stack-hint="upstream-merged"]'),
    ).not.toBeNull();
    expect(
      qh(`[data-web-shell-session-pr-retarget="${childPr.url}"]`),
    ).toBeNull();
  });

  it('ignores an older lookup that finishes after a successful refresh', async () => {
    const childPr = makePr();
    const child = makeSession('child', [childPr]);
    const pending = Promise.withResolvers<DaemonSessionPrRetargetInfo>();
    const getRetargetInfo = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(makeRetargetInfo());
    await renderDetails({
      session: child,
      label: 'Child session',
      stackSessions: [child],
      onRefreshPr: async () => ({ ...childPr }),
      prActions: { retarget: { getRetargetInfo, retarget: vi.fn() } },
    });
    expect(getRetargetInfo).toHaveBeenCalledTimes(1);
    await click(qhBtn('[data-web-shell-session-pr-refresh]'));
    expect(getRetargetInfo).toHaveBeenCalledTimes(2);
    expect(qh('[data-web-shell-session-pr-retarget]')).not.toBeNull();
    await act(async () =>
      pending.resolve(makeRetargetInfo({ state: 'closed' })),
    );
    expect(qh('[data-web-shell-session-pr-retarget]')).not.toBeNull();
  });

  it('drops failed verification when a catalog update closes the PR', async () => {
    const childPr = makePr();
    const props = {
      label: 'Child',
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn().mockRejectedValue(new Error('offline')),
          retarget: vi.fn(),
        },
      },
    };
    await renderDetails({ ...props, session: makeSession('child', [childPr]) });
    expect(qh('[data-web-shell-session-pr-stack-retry]')).not.toBeNull();
    await renderDetails({
      ...props,
      session: makeSession('child', [{ ...childPr, state: 'closed' }]),
    });
    expect(qh('[data-web-shell-session-pr-group="102"]')).not.toBeNull();
    expect(qh('[data-web-shell-session-pr-stack-hint]')).toBeNull();
  });

  it('lets a newer catalog observation supersede a stale live state', async () => {
    const childPr = makePr();
    const props = {
      label: 'Child',
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({ state: 'closed' }),
          ),
          retarget: vi.fn(),
        },
      },
    };
    await renderDetails({ ...props, session: makeSession('child', [childPr]) });
    expect(qh('[data-web-shell-session-pr-retarget]')).toBeNull();
    const updated = makePr({
      activity: {
        ...childPr.activity!,
        observedAt: new Date(
          Date.parse(childPr.activity!.observedAt) + 1000,
        ).toISOString(),
      },
    });
    await renderDetails({ ...props, session: makeSession('child', [updated]) });
    expect(qh('[data-web-shell-session-pr-retarget]')).not.toBeNull();
  });

  it('keeps long target branch labels inside the button and exposes the target in its accessible name', async () => {
    const longBranch =
      'release/enterprise-platform-migration-2027-01-stabilization-candidate-1';
    const parentPr = makePr({
      number: 101,
      url: 'https://github.com/QwenLM/qwen-code/pull/101',
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: longBranch,
    });
    const childPr = makePr({ baseRefName: 'feat/parent' });
    const parent = makeSession('s-parent-long', [parentPr]);
    const child = makeSession('s-child-long', [childPr], {
      worktree: {
        slug: 'child-long',
        path: '/wt/child-long',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    await renderDetails({
      session: child,
      label: 'Long target child',
      stackSessions: [parent, child],
      prActions: {
        retarget: {
          getRetargetInfo: vi.fn(async () =>
            makeRetargetInfo({
              branches: ['main', longBranch, 'feat/parent'],
            }),
          ),
          retarget: vi.fn(),
        },
      },
    });
    await flushMicrotasks();

    const btn = qhBtn(`[data-web-shell-session-pr-retarget="${childPr.url}"]`);
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain(`Retarget to ${longBranch}…`);
    expect(btn?.getAttribute('aria-label')).toBe(
      `Retarget PR #102 to ${longBranch}`,
    );
    expect(btn?.getAttribute('title')).toBe(
      `Retarget PR #102 to ${longBranch}`,
    );
    expect(btn?.className).toContain('max-w-full');
    expect(btn?.className).toContain('whitespace-normal');
    expect(btn?.className).toContain('min-w-0');
    const label = btn?.querySelector('span');
    expect(label?.className).toContain('min-w-0');
    expect(label?.className).toContain('[overflow-wrap:anywhere]');
  });
});
