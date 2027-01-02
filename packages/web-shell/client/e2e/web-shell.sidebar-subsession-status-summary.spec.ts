/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DaemonSessionSummary } from '@qwen-code/sdk/daemon';
import { expect, test, type Locator, type Page } from './utils/test';
import {
  createWebShellDaemonScenario,
  installMockDaemon,
} from './utils/mockDaemon';

const WORKSPACE_CWD = '/tmp/qwen-web-shell-e2e';

function makeSession(
  sessionId: string,
  displayName: string,
  patch: Partial<DaemonSessionSummary> = {},
): DaemonSessionSummary {
  return {
    sessionId,
    workspaceCwd: WORKSPACE_CWD,
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
    displayName,
    clientCount: 0,
    hasActivePrompt: false,
    ...patch,
  };
}

function buildFleetSessions(): DaemonSessionSummary[] {
  const mixedParent = makeSession(
    'parent-mixed',
    '修复 Web Shell 工作树选择逻辑',
    {
      hasActivePrompt: true,
      updatedAt: '2026-12-30T12:00:00.000Z',
    },
  );
  const mixedChildren: DaemonSessionSummary[] = Array.from(
    { length: 62 },
    (_, i) => {
      const stamp = new Date(Date.UTC(2026, 11, 30, 11, 59 - i)).toISOString();
      if (i < 5) {
        return makeSession(`mixed-running-${i}`, `P${i + 1} · 运行中子任务`, {
          parentSessionId: 'parent-mixed',
          hasActivePrompt: true,
          updatedAt: stamp,
        });
      }
      if (i === 5) {
        return makeSession('mixed-approval', 'P6 · 等待审批子任务', {
          parentSessionId: 'parent-mixed',
          isWaitingForPermission: true,
          updatedAt: stamp,
        });
      }
      if (i === 6) {
        return makeSession('mixed-input', 'P7 · 等待用户输入子任务', {
          parentSessionId: 'parent-mixed',
          isWaitingForUserQuestion: true,
          updatedAt: stamp,
        });
      }
      if (i === 7) {
        return makeSession('mixed-error', 'P8 · 执行异常子任务', {
          parentSessionId: 'parent-mixed',
          hasTurnError: true,
          updatedAt: stamp,
        });
      }
      return makeSession(`mixed-idle-${i}`, `P${i + 1} · 空闲子任务`, {
        parentSessionId: 'parent-mixed',
        updatedAt: stamp,
      });
    },
  );

  const runningParentIdleChildren = makeSession(
    'parent-running-idle-children',
    '运行中父会话（全空闲子任务）',
    {
      hasActivePrompt: true,
      updatedAt: '2026-12-30T11:30:00.000Z',
    },
  );
  const idleChildrenA = Array.from({ length: 12 }, (_, i) =>
    makeSession(`idle-a-${i}`, `Idle A ${i}`, {
      parentSessionId: 'parent-running-idle-children',
      updatedAt: '2026-12-30T11:20:00.000Z',
    }),
  );

  const quietParentIdleChildren = makeSession(
    'parent-quiet-idle-children',
    '空闲父会话（全空闲子任务）',
    {
      updatedAt: '2026-12-30T11:00:00.000Z',
    },
  );
  const idleChildrenB = Array.from({ length: 8 }, (_, i) =>
    makeSession(`idle-b-${i}`, `Idle B ${i}`, {
      parentSessionId: 'parent-quiet-idle-children',
      updatedAt: '2026-12-30T10:50:00.000Z',
    }),
  );

  const runningOnlyParent = makeSession(
    'parent-running-only',
    '纯运行批次父会话',
    {
      updatedAt: '2026-12-30T10:30:00.000Z',
    },
  );
  const runningOnlyChildren = Array.from({ length: 10 }, (_, i) =>
    makeSession(`run-only-${i}`, `Batch worker ${i}`, {
      parentSessionId: 'parent-running-only',
      hasActivePrompt: i < 4,
      updatedAt: '2026-12-30T10:25:00.000Z',
    }),
  );

  return [
    mixedParent,
    ...mixedChildren,
    runningParentIdleChildren,
    ...idleChildrenA,
    quietParentIdleChildren,
    ...idleChildrenB,
    runningOnlyParent,
    ...runningOnlyChildren,
  ];
}

async function openFleetSidebar(
  page: Page,
  baseURL: string,
  theme: 'dark' | 'light',
  expandedParentIds: readonly string[] = [],
) {
  await page.addInitScript(
    ({
      selectedTheme,
      expanded,
      workspaceCwd,
    }: {
      selectedTheme: 'dark' | 'light';
      expanded: readonly string[];
      workspaceCwd: string;
    }) => {
      window.localStorage.setItem('qwen-code-web-shell-theme', selectedTheme);
      window.localStorage.setItem('qwen-code-web-shell-sidebar-width', '420');
      window.localStorage.setItem(
        `qwen.web-shell.sidebar.session-tree-expanded:primary:${workspaceCwd}`,
        JSON.stringify(expanded),
      );
    },
    {
      selectedTheme: theme,
      expanded: expandedParentIds,
      workspaceCwd: WORKSPACE_CWD,
    },
  );
  const scenario = createWebShellDaemonScenario({
    sessions: buildFleetSessions(),
  });
  await installMockDaemon(page, scenario, { baseURL });
  await page.goto('/?language=zh-CN&instanceId=host&instanceType=dsw');

  const workspaceButton = page
    .locator('button')
    .filter({ hasText: 'qwen-web-shell-e2e' })
    .first();
  await workspaceButton.waitFor({ timeout: 30_000 });
  if ((await workspaceButton.getAttribute('aria-expanded')) !== 'true') {
    await workspaceButton.click();
  }
  const mixedRow = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: '修复 Web Shell 工作树选择逻辑' })
    .first();
  await mixedRow.waitFor({ timeout: 30_000 });
  return mixedRow;
}

for (const [scale, language, continuation] of [
  ['standard', 'en-US', false],
  ['xxlarge', 'en-US', false],
  ['standard', 'ru', false],
  ['xxlarge', 'ru', true],
] as const) {
  test(`keeps the scheduled run title and actions reachable at ${scale} text size in ${language}`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.addInitScript((fontScale) => {
      localStorage.setItem('qwen-code-web-shell-sidebar-width', '420');
      localStorage.setItem('qwen-code-web-shell-font-scale', fontScale);
    }, scale);
    const parent = makeSession('run', 'Scheduled review', {
      sourceType: 'default',
      sourceId: 'scheduled_task_run:task',
      ...(continuation
        ? { needsContinuation: true }
        : { hasActivePrompt: true, isWaitingForPermission: true }),
    });
    const states = [
      { hasActivePrompt: true },
      { isWaitingForPermission: true },
      { hasTurnError: true },
      { needsContinuation: true },
    ];
    const children = Array.from({ length: 62 }, (_, i) =>
      makeSession(`child-${i}`, `Task ${i}`, {
        parentSessionId: parent.sessionId,
        ...states[Math.floor(i / 12)],
      }),
    );
    const scenario = createWebShellDaemonScenario({
      sessions: [parent, ...children],
      capabilities: {
        features: [
          'session_events',
          'workspace_session_metadata',
          'workspace_qualified_rest_core',
          'session_organization',
        ],
      },
    });
    await installMockDaemon(page, scenario, { baseURL });
    await page.goto(`/?language=${language}&instanceId=host&instanceType=dsw`);
    const sidebar = page.locator('aside').first();
    const group = sidebar.locator('section[aria-label="Scheduled review"]');
    const header = group
      .getByRole('button', { name: /^Scheduled review/ })
      .first();
    await expect(header).toBeVisible();
    if ((await header.getAttribute('aria-expanded')) === 'false') {
      await header.click();
    }
    const row = group.locator('[data-has-tree-toggle="true"]');
    const toggle = row.locator('[data-web-shell-session-tree-count]');
    await expect(toggle).toHaveAccessibleName(
      language === 'ru'
        ? /Требуется продолжить выполнение: 12/
        : /Continue execution needed: 12/,
    );
    const rowHeight = (await row.boundingBox())!.height;
    for (const width of [480, 420, 400, 360, 320, 290, 276]) {
      await sidebar.evaluate(
        (el, w) => el.style.setProperty('--web-shell-sidebar-width', `${w}px`),
        width,
      );
      await expect(sidebar).toHaveCSS('width', `${width}px`);
      const title = row.locator('[data-web-shell-session-title]');
      await expect
        .poll(async () => (await title.boundingBox())?.width)
        .toBeGreaterThan(24);
      await expect(
        toggle.locator('[data-child-status-rank="1"]'),
      ).toBeVisible();
      await expect(toggle.locator('[data-child-total="62"]')).toBeVisible();
      expect((await row.boundingBox())!.height).toBe(rowHeight);
      expect(
        await row.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      const captureDir = process.env['CAPTURE_SCREENSHOT_DIR'];
      if (captureDir) {
        mkdirSync(captureDir, { recursive: true });
        await page.screenshot({
          path: join(captureDir, `scheduled-${language}-${width}-${scale}.png`),
          clip: { x: 0, y: 0, width: width + 60, height: 500 },
        });
      }
      await toggle.click({ trial: true });
      await row.locator('[class*="sessionMetaSlot"]').hover();
      await row
        .getByRole('button', {
          name: language === 'ru' ? 'Ещё действия' : 'More actions',
        })
        .click({ trial: true });
    }
  });
}

async function measureSegmentContrasts(toggle: Locator) {
  return toggle.evaluate((button) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const parseRgb = (raw: string): [number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = raw;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
    };
    const luminance = ([r, g, b]: [number, number, number]) => {
      const lin = (v: number) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const ratio = (
      fg: [number, number, number],
      bg: [number, number, number],
    ) => {
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const bg = parseRgb(getComputedStyle(button).backgroundColor);
    const results: Record<string, number> = {};
    for (const seg of button.querySelectorAll<HTMLElement>(
      '[data-child-status-segment]',
    )) {
      const kind = seg.getAttribute('data-child-status-segment')!;
      results[kind] = ratio(parseRgb(getComputedStyle(seg).color), bg);
    }
    const total = button.querySelector<HTMLElement>('[data-child-total]');
    if (total) {
      results['total'] = ratio(parseRgb(getComputedStyle(total).color), bg);
    }
    return results;
  });
}

test('keeps multi-status rollup across expand/collapse, separates parent status, adapts on narrow widths, meets AA contrast, and shows hover breakdown', async ({
  page,
  baseURL,
}) => {
  const captureDir = process.env['CAPTURE_SCREENSHOT_DIR'];
  if (captureDir) mkdirSync(captureDir, { recursive: true });

  await page.setViewportSize({ width: 1280, height: 820 });
  const mixedRow = await openFleetSidebar(page, baseURL!, 'dark');

  const toggle = mixedRow.locator('[data-web-shell-session-tree-count]');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAttribute('data-child-status', 'approval');
  await expect(toggle).toHaveAttribute('data-child-status-multi', 'true');
  await expect(
    toggle.locator('[data-child-status-segment="running"]'),
  ).toBeVisible();
  await expect(
    toggle.locator('[data-child-status-segment="running"]'),
  ).toHaveText('5');
  await expect(
    toggle.locator('[data-child-status-segment="approval"]'),
  ).toBeVisible();
  await expect(
    toggle.locator('[data-child-status-segment="approval"]'),
  ).toHaveText('2');
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toBeVisible();
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toHaveText('1');
  await expect(toggle.locator('[data-child-total="62"]')).toHaveText('62');

  const darkContrasts = await measureSegmentContrasts(toggle);
  for (const contrast of Object.values(darkContrasts)) {
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  }

  const collapsedHeight = (await mixedRow.boundingBox())!.height;

  // Running parent with all-idle children gets a framed neutral pill separated
  // from the parent's own running ring; quiet parent keeps transparent border.
  const runningIdleRow = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: '运行中父会话（全空闲子任务）' })
    .first();
  const runningIdleToggle = runningIdleRow.locator(
    '[data-web-shell-session-tree-count]',
  );
  const runningIdleStyle = await runningIdleToggle.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      borderColor: cs.borderTopColor,
      backgroundColor: cs.backgroundColor,
    };
  });
  expect(runningIdleStyle.borderColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(runningIdleStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');

  const quietIdleRow = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: '空闲父会话（全空闲子任务）' })
    .first();
  const quietIdleToggle = quietIdleRow.locator(
    '[data-web-shell-session-tree-count]',
  );
  const quietIdleStyle = await quietIdleToggle.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      borderColor: cs.borderTopColor,
      backgroundColor: cs.backgroundColor,
    };
  });
  expect(quietIdleStyle.borderColor).toBe('rgba(0, 0, 0, 0)');
  expect(quietIdleStyle.backgroundColor).toBe('rgba(0, 0, 0, 0)');

  // Single-status running-only parent renders running count + divider + total without multi attribute.
  const runningOnlyRow = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: '纯运行批次父会话' })
    .first();
  const runningOnlyToggle = runningOnlyRow.locator(
    '[data-web-shell-session-tree-count]',
  );
  await expect(runningOnlyToggle).toHaveAttribute(
    'data-child-status',
    'running',
  );
  await expect(runningOnlyToggle).not.toHaveAttribute(
    'data-child-status-multi',
  );
  await expect(
    runningOnlyToggle.locator('[data-child-status-segment="running"]'),
  ).toHaveText('4');
  await expect(runningOnlyToggle.locator('[data-child-total="10"]')).toHaveText(
    '10',
  );
  await expect(runningOnlyToggle).toHaveAttribute(
    'data-child-status-counted',
    'true',
  );
  const runningOnlyDarkContrasts =
    await measureSegmentContrasts(runningOnlyToggle);
  for (const contrast of Object.values(runningOnlyDarkContrasts)) {
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  }

  // S1: Expanding keeps the multi-status pill intact and does not grow row height.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toHaveAttribute('data-child-status', 'approval');
  await expect(toggle).toHaveAttribute('data-child-status-multi', 'true');
  await expect(
    page.locator('[data-web-shell-child-preview]').first(),
  ).toBeVisible();
  const expandedHeight = (await mixedRow.boundingBox())!.height;
  expect(Math.abs(expandedHeight - collapsedHeight)).toBeLessThanOrEqual(1);

  // S3: Leaving and re-hovering the parent toggle opens SessionDetailsTooltip
  // with the complete per-status breakdown.
  await page.mouse.move(900, 600);
  await toggle.hover();
  const dialog = page.locator('[data-web-shell-session-details-content]');
  await expect(dialog).toBeVisible();
  const breakdown = dialog.locator(
    '[data-web-shell-session-details-child-statuses]',
  );
  await expect(breakdown).toBeVisible();
  await expect(
    breakdown.locator('[data-web-shell-child-status-row="running"]'),
  ).toContainText('5');
  await expect(
    breakdown.locator('[data-web-shell-child-status-row="approval"]'),
  ).toContainText('1');
  await expect(
    breakdown.locator('[data-web-shell-child-status-row="input"]'),
  ).toContainText('1');
  await expect(
    breakdown.locator('[data-web-shell-child-status-row="error"]'),
  ).toContainText('1');
  await expect(
    breakdown.locator('[data-web-shell-child-status-row="idle"]'),
  ).toContainText('54');
  await expect(
    breakdown.locator('[data-web-shell-child-status-row="unread"]'),
  ).toHaveCount(0);

  if (captureDir) {
    await page.screenshot({
      path: join(captureDir, 'dark-expanded-hover.png'),
      clip: { x: 0, y: 0, width: 820, height: 680 },
    });
  }

  // Move pointer away to close popover before narrow width check.
  await page.mouse.move(900, 600);
  await expect(dialog).toBeHidden();

  // S2: Narrow sidebar width (340px -> ~250px row width) collapses rank-3
  // (running) while keeping approval + error + total without overflow.
  const aside = page.locator('aside').first();
  await aside.evaluate((el) => {
    el.style.setProperty('--web-shell-sidebar-width', '340px');
  });
  await expect(
    toggle.locator('[data-child-status-segment="running"]'),
  ).toBeHidden();
  await expect(
    toggle.locator('[data-child-status-segment="approval"]'),
  ).toBeVisible();
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toBeVisible();
  await expect(toggle.locator('[data-child-total="62"]')).toBeVisible();
  const narrowMetrics = await mixedRow.evaluate((row) => {
    const title = row.querySelector<HTMLElement>(
      '[data-web-shell-session-title]',
    );
    const pill = row.querySelector<HTMLElement>(
      '[data-web-shell-session-tree-count]',
    );
    const rowRect = row.getBoundingClientRect();
    const titleRect = title!.getBoundingClientRect();
    const pillRect = pill!.getBoundingClientRect();
    return {
      pillRightOverflow: pillRect.right - rowRect.right,
      titlePillGap: pillRect.left - titleRect.right,
      titleWidth: titleRect.width,
      height: rowRect.height,
    };
  });
  expect(narrowMetrics.pillRightOverflow).toBeLessThanOrEqual(1);
  expect(narrowMetrics.titlePillGap).toBeGreaterThanOrEqual(0);
  expect(narrowMetrics.titleWidth).toBeGreaterThan(24);
  expect(Math.abs(narrowMetrics.height - collapsedHeight)).toBeLessThanOrEqual(
    1,
  );

  if (captureDir) {
    await page.screenshot({
      path: join(captureDir, 'dark-narrow-340.png'),
      clip: { x: 0, y: 0, width: 380, height: 500 },
    });
  }

  // Tighter sidebar width (290px -> <=215px row width) collapses rank-2 (error)
  // too, keeping rank-1 (approval) + total without clipping.
  await aside.evaluate((el) => {
    el.style.setProperty('--web-shell-sidebar-width', '290px');
  });
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toBeHidden();
  await expect(
    toggle.locator('[data-child-status-segment="approval"]'),
  ).toBeVisible();
  await expect(toggle.locator('[data-child-total="62"]')).toBeVisible();
  const tightPillOverflow = await mixedRow.evaluate((row) => {
    const pill = row.querySelector<HTMLElement>(
      '[data-web-shell-session-tree-count]',
    )!;
    return (
      pill.getBoundingClientRect().right - row.getBoundingClientRect().right
    );
  });
  expect(tightPillOverflow).toBeLessThanOrEqual(1);

  // Light theme: verify multi-status pill stays WCAG 2.1 AA (>= 4.5:1) and hover details render cleanly.
  const lightRow = await openFleetSidebar(page, baseURL!, 'light', [
    'parent-mixed',
  ]);
  const lightToggle = lightRow.locator('[data-web-shell-session-tree-count]');
  await expect(lightToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(lightToggle).toHaveAttribute('data-child-status-multi', 'true');
  const lightContrasts = await measureSegmentContrasts(lightToggle);
  for (const contrast of Object.values(lightContrasts)) {
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  }
  const lightRunningOnlyToggle = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: '纯运行批次父会话' })
    .first()
    .locator('[data-web-shell-session-tree-count]');
  const lightRunningOnlyContrasts = await measureSegmentContrasts(
    lightRunningOnlyToggle,
  );
  for (const contrast of Object.values(lightRunningOnlyContrasts)) {
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  }
  await page.mouse.move(900, 600);
  await lightToggle.hover();
  await expect(
    page.locator('[data-web-shell-session-details-content]'),
  ).toBeVisible();

  if (captureDir) {
    await page.screenshot({
      path: join(captureDir, 'light-expanded-hover.png'),
      clip: { x: 0, y: 0, width: 820, height: 680 },
    });
  }
});

test('keeps PR-badged multi-status rows working with combined compact-pr-row container queries', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    window.localStorage.setItem('qwen-code-web-shell-sidebar-width', '420');
  });
  const prParent = makeSession('parent-pr-mixed', '带 PR 的多状态父会话', {
    hasActivePrompt: true,
    updatedAt: '2026-12-30T12:10:00.000Z',
    prs: [
      {
        number: 23854,
        url: 'https://github.com/QwenLM/qwen-code/pull/23854',
        state: 'open',
        activity: {
          observedAt: '2026-12-30T12:00:00.000Z',
          checks: 'failing',
          failingChecks: ['CI'],
        },
      },
    ],
  });
  const children: DaemonSessionSummary[] = [
    makeSession('pr-child-running', 'PR running', {
      parentSessionId: 'parent-pr-mixed',
      hasActivePrompt: true,
    }),
    makeSession('pr-child-approval', 'PR approval', {
      parentSessionId: 'parent-pr-mixed',
      isWaitingForPermission: true,
    }),
    makeSession('pr-child-error', 'PR error', {
      parentSessionId: 'parent-pr-mixed',
      hasTurnError: true,
    }),
    makeSession('pr-child-idle', 'PR idle', {
      parentSessionId: 'parent-pr-mixed',
    }),
  ];
  const scenario = createWebShellDaemonScenario({
    sessions: [prParent, ...children],
  });
  await installMockDaemon(page, scenario, { baseURL });
  await page.goto('/?language=zh-CN&instanceId=host&instanceType=dsw');

  const workspaceButton = page
    .locator('button')
    .filter({ hasText: 'qwen-web-shell-e2e' })
    .first();
  await workspaceButton.waitFor({ timeout: 30_000 });
  if ((await workspaceButton.getAttribute('aria-expanded')) !== 'true') {
    await workspaceButton.click();
  }
  const row = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: '带 PR 的多状态父会话' })
    .first();
  await row.waitFor({ timeout: 30_000 });
  const toggle = row.locator('[data-web-shell-session-tree-count]');
  await expect(toggle).toHaveAttribute('data-child-status-multi', 'true');

  const container = await row.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      hasPrMarkers: Array.from(el.children).some((child) =>
        child.className.includes('compactPrMarkers'),
      ),
      containerName: style.containerName,
      containerType: style.containerType,
    };
  });
  expect(container.hasPrMarkers).toBe(true);
  expect(container.containerName).toContain('compact-pr-row');
  expect(container.containerName).toContain('session-row');
  expect(container.containerType).toBe('inline-size');

  const aside = page.locator('aside').first();
  await aside.evaluate((el) => {
    el.style.setProperty('--web-shell-sidebar-width', '340px');
  });
  await expect(
    toggle.locator('[data-child-status-segment="running"]'),
  ).toBeHidden();
  await expect(
    toggle.locator('[data-child-status-segment="approval"]'),
  ).toBeVisible();
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toBeVisible();
  await expect(toggle.locator('[data-child-total="4"]')).toBeVisible();

  await aside.evaluate((el) => {
    el.style.setProperty('--web-shell-sidebar-width', '290px');
  });
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toBeHidden();
  await expect(
    toggle.locator('[data-child-status-segment="approval"]'),
  ).toBeVisible();
  await expect(toggle.locator('[data-child-total="4"]')).toBeVisible();
  const pillOverflow = await row.evaluate((el) => {
    const pill = el.querySelector<HTMLElement>(
      '[data-web-shell-session-tree-count]',
    )!;
    const prIcon = el.querySelector<SVGElement>(
      '[class*="openWithSignals"] > svg',
    );
    return {
      overflow:
        pill.getBoundingClientRect().right - el.getBoundingClientRect().right,
      prIconDisplay: prIcon ? getComputedStyle(prIcon).display : null,
    };
  });
  expect(pillOverflow.overflow).toBeLessThanOrEqual(1);
  expect(pillOverflow.prIconDisplay).toBe('none');
});

test('keeps single-child status pill text at AA contrast in light theme', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    window.localStorage.setItem('qwen-code-web-shell-theme', 'light');
    window.localStorage.setItem('qwen-code-web-shell-sidebar-width', '420');
  });
  const parent = makeSession('parent-single-child', 'Single child parent', {
    updatedAt: '2026-12-30T12:30:00.000Z',
  });
  const child = makeSession('single-child', 'Only running child', {
    parentSessionId: 'parent-single-child',
    hasActivePrompt: true,
  });
  const scenario = createWebShellDaemonScenario({
    sessions: [parent, child],
  });
  await installMockDaemon(page, scenario, { baseURL });
  await page.goto('/?language=en&instanceId=host&instanceType=dsw');

  const workspaceButton = page
    .locator('button')
    .filter({ hasText: 'qwen-web-shell-e2e' })
    .first();
  await workspaceButton.waitFor({ timeout: 30_000 });
  if ((await workspaceButton.getAttribute('aria-expanded')) !== 'true') {
    await workspaceButton.click();
  }
  const row = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: 'Single child parent' })
    .first();
  await row.waitFor({ timeout: 30_000 });
  const toggle = row.locator('[data-web-shell-session-tree-count]');
  await expect(toggle).toHaveAttribute('data-child-status', 'running');
  await expect(toggle).not.toHaveAttribute('data-child-status-counted');
  const contrasts = await measureSegmentContrasts(toggle);
  expect(contrasts.total).toBeGreaterThanOrEqual(4.5);
  expect(contrasts.running).toBeGreaterThanOrEqual(3);
});

test('rolls up generic needsContinuation children without swallowing errors and keeps continuation contrast at AA', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    window.localStorage.setItem('qwen-code-web-shell-theme', 'dark');
    window.localStorage.setItem('qwen-code-web-shell-sidebar-width', '420');
  });
  const parent = makeSession('parent-continuation', 'Continuation parent', {
    updatedAt: '2026-12-30T12:20:00.000Z',
  });
  const children: DaemonSessionSummary[] = [
    makeSession('cont-child-1', 'Continue child 1', {
      parentSessionId: 'parent-continuation',
      needsContinuation: true,
    }),
    makeSession('cont-child-2', 'Continue child 2', {
      parentSessionId: 'parent-continuation',
      needsContinuation: true,
    }),
    makeSession('cont-child-error', 'Failed child', {
      parentSessionId: 'parent-continuation',
      hasTurnError: true,
    }),
    makeSession('cont-child-idle', 'Idle child', {
      parentSessionId: 'parent-continuation',
    }),
  ];
  const scenario = createWebShellDaemonScenario({
    sessions: [parent, ...children],
  });
  await installMockDaemon(page, scenario, { baseURL });
  await page.goto('/?language=en&instanceId=host&instanceType=dsw');

  const workspaceButton = page
    .locator('button')
    .filter({ hasText: 'qwen-web-shell-e2e' })
    .first();
  await workspaceButton.waitFor({ timeout: 30_000 });
  if ((await workspaceButton.getAttribute('aria-expanded')) !== 'true') {
    await workspaceButton.click();
  }
  const row = page
    .locator('[class*="sessionRow"]')
    .filter({ hasText: 'Continuation parent' })
    .first();
  await row.waitFor({ timeout: 30_000 });
  const toggle = row.locator('[data-web-shell-session-tree-count]');
  await expect(toggle).toHaveAttribute('data-child-status', 'continuation');
  await expect(toggle).toHaveAttribute('data-child-status-multi', 'true');
  await expect(toggle).toHaveAttribute(
    'aria-label',
    '4 sub-sessions · Continue execution needed: 2 · Error: 1',
  );
  await expect(
    toggle.locator('[data-child-status-segment="continuation"]'),
  ).toContainText('2');
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toContainText('1');
  await expect(toggle.locator('[data-child-total="4"]')).toHaveText('4');

  const contrasts = await measureSegmentContrasts(toggle);
  for (const contrast of Object.values(contrasts)) {
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  }

  const aside = page.locator('aside').first();
  await aside.evaluate((el) => {
    el.style.setProperty('--web-shell-sidebar-width', '290px');
  });
  await expect(
    toggle.locator('[data-child-status-segment="error"]'),
  ).toBeHidden();
  await expect(
    toggle.locator('[data-child-status-segment="continuation"]'),
  ).toBeVisible();
  await expect(toggle.locator('[data-child-total="4"]')).toBeVisible();
});
