/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import type {
  DaemonSessionPrInfo,
  DaemonSessionSummary,
} from '@qwen-code/sdk/daemon';
import {
  STACK_DEFAULT_BRANCH_PREFETCH_SENTINEL,
  deriveSessionPrStackRetargetContext,
  hasStackRelationship,
} from './session-pr-stack-context';

function pr(
  number: number,
  overrides: Partial<DaemonSessionPrInfo> = {},
): DaemonSessionPrInfo {
  return {
    number,
    url: `https://github.com/QwenLM/qwen-code/pull/${number}`,
    state: 'open',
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

describe('session-pr-stack-context retargeted-after-upstream-merge status', () => {
  it('marks a worktree-stacked PR retargeted to main once upstream merged and keeps isStackedTarget false', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    const ctx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBe(true);
    expect(ctx.isStackedTarget).toBe(false);
    expect(ctx.needsRetargetAfterUpstreamMerge).toBe(false);
    expect(ctx.targetsOpenUpstreamPr).toBe(false);
    expect(ctx.targetsNonDefaultBranch).toBeUndefined();
    expect(ctx.upstreamPr?.number).toBe(101);
    expect(ctx.baseRefName).toBe('main');
    expect(hasStackRelationship(ctx)).toBe(true);
  });

  it('marks a PR retargeted to a non-default upstream base (release/1.2) instead of misreporting targetsNonDefaultBranch', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'release/1.2',
    });
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'release/1.2',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });

    const resolved = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(resolved.retargetedAfterUpstreamMerge).toBe(true);
    expect(resolved.targetsNonDefaultBranch).toBeUndefined();
    expect(resolved.isStackedTarget).toBe(false);
    expect(resolved.needsRetargetAfterUpstreamMerge).toBe(false);
    expect(resolved.baseRefName).toBe('release/1.2');

    // Also holds in degraded mode without a resolved defaultBranch.
    const degraded = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
    );
    expect(degraded.retargetedAfterUpstreamMerge).toBe(true);
    expect(degraded.isStackedTarget).toBe(false);
  });

  it('recognizes explicit dependsOnPrs retargeting without worktree.baseBranch', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'release/1.2',
    });
    const childPr = pr(102, {
      source: 'create',
      headRefName: 'feat/child',
      baseRefName: 'release/1.2',
      dependsOnPrs: [{ number: 101, url: parentPr.url }],
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr]);
    const ctx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBe(true);
    expect(ctx.isStackedTarget).toBe(false);
    expect(ctx.targetsNonDefaultBranch).toBeUndefined();
  });

  it('does not mark session-only dependsOnSessionIds links on main as retargeted', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      dependsOnSessionIds: ['s-parent'],
    });
    const ctx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(ctx.isStackedTarget).toBe(false);
  });

  it('marks a 3-layer stacked PR retargeted directly to main even when immediate upstream merged into a grandparent branch', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'feat/grandparent',
    });
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    const ctx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBe(true);
    expect(ctx.baseRefName).toBe('main');
  });

  it('falls back to branch.baseBranch when worktree.baseBranch is empty and strips origin/', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: '',
      },
      branch: {
        name: 'feat/child',
        baseBranch: 'origin/feat/parent',
      },
    });
    const ctx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBe(true);
  });

  it('falls through to non-default-base when child targets an unrelated non-trunk branch', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'feat/other',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    const ctx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(ctx.targetsNonDefaultBranch).toBe(true);
    expect(ctx.isStackedTarget).toBe(true);
  });

  it('does not treat a promotion PR from a custom default branch as retargeted once defaultBranch resolves', () => {
    const promotionPr = pr(950, {
      state: 'merged',
      headRefName: 'canary',
      baseRefName: 'production',
    });
    const childPr = pr(951, {
      headRefName: 'feat/child',
      baseRefName: 'production',
    });
    const parent = makeSession('s-promo', [promotionPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'canary',
      },
    });

    // Probe requests defaultBranch lookup so custom trunks can be disambiguated.
    const probe = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: STACK_DEFAULT_BRANCH_PREFETCH_SENTINEL },
    );
    expect(hasStackRelationship(probe)).toBe(true);

    // Once defaultBranch resolves to 'canary', promotion PR is recognized as trunk.
    const resolved = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'canary' },
    );
    expect(resolved.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(resolved.targetsNonDefaultBranch).toBe(true);

    // Without resolved defaultBranch, non-feature 'canary' is not assumed to be stacked.
    const unresolved = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
    );
    expect(unresolved.retargetedAfterUpstreamMerge).toBeUndefined();
  });

  it('recognizes retargeted status via creation base even when multi-session dependsOnSessionIds leaves lifecycle.upstreamPr undefined', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const otherSession = makeSession('s-aaa-other', [
      pr(100, {
        state: 'merged',
        headRefName: 'feat/unrelated',
        baseRefName: 'main',
      }),
    ]);
    const parent = makeSession('s-parent', [parentPr]);
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const child = makeSession('s-child', [childPr], {
      dependsOnSessionIds: ['s-aaa-other', 's-parent'],
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    const ctx = deriveSessionPrStackRetargetContext(
      [otherSession, parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBe(true);
    expect(ctx.upstreamPr?.number).toBe(101);
    expect(ctx.upstreamSession?.sessionId).toBe('s-parent');
    expect(ctx.lifecycle).toBeUndefined();
    expect(ctx.isStackedTarget).toBe(false);
  });

  it('rejects retargeted status for cleared dependencies, terminal PRs, open upstreams, cross-repo edges, cycles, missing base, and secondary PRs', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const wt = {
      slug: 'child',
      path: '/wt/child',
      branch: 'feat/child',
      baseBranch: 'feat/parent',
    };

    // Cleared dependency
    const clearedPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'main',
      dependsOnPrsUpdatedAt: '2026-12-31T00:00:00Z',
    });
    const clearedChild = makeSession('s-cleared', [clearedPr], {
      worktree: wt,
    });
    expect(
      deriveSessionPrStackRetargetContext(
        [parent, clearedChild],
        clearedChild,
        clearedPr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();

    // Terminal child PR
    const mergedChildPr = pr(103, {
      state: 'merged',
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const mergedChild = makeSession('s-merged', [mergedChildPr], {
      worktree: wt,
    });
    expect(
      deriveSessionPrStackRetargetContext(
        [parent, mergedChild],
        mergedChild,
        mergedChildPr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();

    // Open upstream PR
    const openParent = makeSession('s-open-parent', [
      pr(104, {
        state: 'open',
        headRefName: 'feat/parent',
        baseRefName: 'main',
      }),
    ]);
    const openChildPr = pr(105, {
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const openChild = makeSession('s-open-child', [openChildPr], {
      worktree: wt,
    });
    expect(
      deriveSessionPrStackRetargetContext(
        [openParent, openChild],
        openChild,
        openChildPr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();

    // Cross-repo upstream PR
    const crossRepoParent = makeSession('s-other-repo', [
      pr(106, {
        state: 'merged',
        url: 'https://github.com/other/widgets/pull/106',
        headRefName: 'feat/parent',
        baseRefName: 'main',
      }),
    ]);
    expect(
      deriveSessionPrStackRetargetContext(
        [crossRepoParent, openChild],
        openChild,
        openChildPr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();

    // Missing baseRefName
    const noBasePr = pr(107, { headRefName: 'feat/child' });
    const noBaseChild = makeSession('s-no-base', [noBasePr], { worktree: wt });
    expect(
      deriveSessionPrStackRetargetContext(
        [parent, noBaseChild],
        noBaseChild,
        noBasePr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();

    // Cycle back to target
    const cyclicParent = makeSession('s-parent', [parentPr], {
      dependsOnSessionIds: ['s-cyclic-child'],
    });
    const cyclicChildPr = pr(108, {
      headRefName: 'feat/child',
      baseRefName: 'main',
    });
    const cyclicChild = makeSession('s-cyclic-child', [cyclicChildPr], {
      worktree: wt,
    });
    expect(
      deriveSessionPrStackRetargetContext(
        [cyclicParent, cyclicChild],
        cyclicChild,
        cyclicChildPr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();

    // Unrelated secondary PR on the same session
    const primaryPr = pr(109, {
      source: 'create',
      headRefName: 'feat/child',
      baseRefName: 'main',
      dependsOnPrs: [{ number: 101, url: parentPr.url }],
    });
    const secondaryPr = pr(110, {
      headRefName: 'feat/other',
      baseRefName: 'main',
    });
    const multiChild = makeSession('s-multi', [primaryPr, secondaryPr], {
      worktree: wt,
    });
    expect(
      deriveSessionPrStackRetargetContext(
        [parent, multiChild],
        multiChild,
        primaryPr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBe(true);
    expect(
      deriveSessionPrStackRetargetContext(
        [parent, multiChild],
        multiChild,
        secondaryPr,
        { defaultBranch: 'main' },
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();
  });

  it('attributes worktree-derived provenance only to the delivery PR owning the checkout branch', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'release/1.2',
    });
    const checkoutPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'release/1.2',
    });
    const siblingPr = pr(103, {
      headRefName: 'feat/unrelated',
      baseRefName: 'release/1.2',
    });
    const parent = makeSession('s-parent', [parentPr], {
      worktree: {
        slug: 'parent',
        path: '/wt/parent',
        branch: 'feat/parent',
        baseBranch: 'main',
      },
    });
    const child = makeSession('s-child', [checkoutPr, siblingPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });

    const checkoutCtx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      checkoutPr,
      { defaultBranch: 'main' },
    );
    expect(checkoutCtx.retargetedAfterUpstreamMerge).toBe(true);
    expect(checkoutCtx.upstreamPr?.number).toBe(101);
    expect(checkoutCtx.isStackedTarget).toBe(false);

    const siblingCtx = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      siblingPr,
      { defaultBranch: 'main' },
    );
    expect(siblingCtx.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(siblingCtx.upstreamPr).toBeUndefined();
    expect(siblingCtx.targetsNonDefaultBranch).toBe(true);

    const unknown = { ...siblingPr, headRefName: undefined };
    expect(
      deriveSessionPrStackRetargetContext(
        [parent, child],
        child,
        unknown,
        'main',
      ).retargetedAfterUpstreamMerge,
    ).toBeUndefined();
  });

  it('blocks cleared PR dependency provenance even when a session link and worktree base remain', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'main',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const worktree = {
      slug: 'child',
      path: '/wt/child',
      branch: 'feat/child',
      baseBranch: 'feat/parent',
    };
    const clearedPr = pr(102, {
      source: 'create',
      headRefName: 'feat/child',
      baseRefName: 'main',
      dependsOnPrsUpdatedAt: '2026-12-31T00:00:00Z',
    });
    const clearedChild = makeSession('s-child', [clearedPr], {
      worktree,
      dependsOnSessionIds: ['s-parent'],
    });
    const clearedCtx = deriveSessionPrStackRetargetContext(
      [parent, clearedChild],
      clearedChild,
      clearedPr,
      { defaultBranch: 'main' },
    );
    expect(clearedCtx.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(clearedCtx.upstreamPr).toBeUndefined();

    const explicitPr = pr(102, {
      source: 'create',
      headRefName: 'feat/child',
      baseRefName: 'main',
      dependsOnPrs: [{ number: 101, url: parentPr.url }],
      dependsOnPrsUpdatedAt: '2026-12-31T00:00:00Z',
    });
    const explicitChild = makeSession('s-child', [explicitPr], {
      worktree,
      dependsOnSessionIds: ['s-parent'],
    });
    const explicitCtx = deriveSessionPrStackRetargetContext(
      [parent, explicitChild],
      explicitChild,
      explicitPr,
      { defaultBranch: 'main' },
    );
    expect(explicitCtx.retargetedAfterUpstreamMerge).toBe(true);
    expect(explicitCtx.upstreamPr?.number).toBe(101);
  });

  it('follows the current stack layer before and after it merges', () => {
    const baseLayerPr = pr(100, {
      state: 'merged',
      headRefName: 'release/1.2',
      baseRefName: 'main',
    });
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'release/1.2',
    });
    const childPr = pr(102, {
      source: 'create',
      headRefName: 'feat/child',
      baseRefName: 'release/1.2',
      dependsOnPrs: [{ number: 101, url: parentPr.url }],
    });
    const baseLayer = makeSession('s-base', [baseLayerPr], {
      worktree: {
        slug: 'base',
        path: '/wt/base',
        branch: 'release/1.2',
        baseBranch: 'main',
      },
    });
    const parent = makeSession('s-parent', [parentPr], {
      worktree: {
        slug: 'parent',
        path: '/wt/parent',
        branch: 'feat/parent',
        baseBranch: 'release/1.2',
      },
    });
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });
    const ctx = deriveSessionPrStackRetargetContext(
      [baseLayer, parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(ctx.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(ctx.needsRetargetAfterUpstreamMerge).toBe(true);
    expect(ctx.upstreamPr?.number).toBe(100);
    expect(ctx.upstreamSession?.sessionId).toBe('s-base');
    expect(ctx.recommendedBaseBranch).toBe('main');
    expect(ctx.isStackedTarget).toBe(true);
    expect(ctx.targetsNonDefaultBranch).toBeUndefined();
    expect(ctx.targetsOpenUpstreamPr).toBe(false);

    const probe = deriveSessionPrStackRetargetContext(
      [baseLayer, parent, child],
      child,
      childPr,
      { defaultBranch: STACK_DEFAULT_BRANCH_PREFETCH_SENTINEL },
    );
    expect(probe.needsRetargetAfterUpstreamMerge).toBe(true);
    expect(probe.upstreamPr?.number).toBe(100);
    expect(probe.recommendedBaseBranch).toBe('main');
    expect(hasStackRelationship(probe)).toBe(true);

    const openLayer = makeSession('s-base', [
      { ...baseLayerPr, state: 'open' },
    ]);
    const open = deriveSessionPrStackRetargetContext(
      [openLayer, parent, child],
      child,
      childPr,
      'main',
    );
    expect(open.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(open.targetsOpenUpstreamPr).toBe(true);
    expect(open.upstreamPr?.number).toBe(100);
    expect(open.recommendedBaseBranch).toBeUndefined();
  });

  it('never recommends the current base from a same-name fork PR', () => {
    const fork = makeSession('fork', [
      pr(100, {
        state: 'merged',
        headRefName: 'release/1.2',
        baseRefName: 'release/1.2',
      }),
    ]);
    const delivery = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'release/1.2',
    });
    const child = makeSession('child', [delivery]);
    const ctx = deriveSessionPrStackRetargetContext(
      [fork, child],
      child,
      delivery,
      'main',
    );
    expect(ctx.recommendedBaseBranch).toBeUndefined();
    expect(ctx.syncFollowUpPrompt).toBeUndefined();
  });

  it('triggers default-branch resolution for custom default trunks and confirms only after resolution', () => {
    const parentPr = pr(101, {
      state: 'merged',
      headRefName: 'feat/parent',
      baseRefName: 'feat/grandparent',
    });
    const childPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'production',
    });
    const parent = makeSession('s-parent', [parentPr]);
    const child = makeSession('s-child', [childPr], {
      worktree: {
        slug: 'child',
        path: '/wt/child',
        branch: 'feat/child',
        baseBranch: 'feat/parent',
      },
    });

    const probe = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: STACK_DEFAULT_BRANCH_PREFETCH_SENTINEL },
    );
    expect(probe.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(probe.needsDefaultBranchResolution).toBe(true);
    expect(hasStackRelationship(probe)).toBe(true);

    const resolved = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'production' },
    );
    expect(resolved.retargetedAfterUpstreamMerge).toBe(true);
    expect(resolved.needsDefaultBranchResolution).toBeUndefined();
    expect(resolved.isStackedTarget).toBe(false);

    const otherDefault = deriveSessionPrStackRetargetContext(
      [parent, child],
      child,
      childPr,
      { defaultBranch: 'main' },
    );
    expect(otherDefault.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(otherDefault.targetsNonDefaultBranch).toBe(true);
    expect(otherDefault.isStackedTarget).toBe(true);
  });

  it('does not flag ordinary PRs on a custom default branch during prefetch probing', () => {
    const ordinaryPr = pr(102, {
      headRefName: 'feat/child',
      baseRefName: 'production',
    });
    const session = makeSession('s-ordinary-custom', [ordinaryPr]);
    const probe = deriveSessionPrStackRetargetContext(
      [session],
      session,
      ordinaryPr,
      { defaultBranch: STACK_DEFAULT_BRANCH_PREFETCH_SENTINEL },
    );
    expect(probe.needsDefaultBranchResolution).toBeUndefined();
    expect(probe.retargetedAfterUpstreamMerge).toBeUndefined();
    expect(hasStackRelationship(probe)).toBe(false);
  });
});
