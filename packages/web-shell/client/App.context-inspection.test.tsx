/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

// @vitest-environment jsdom
import {
  flush,
  mockSessionActions,
  mockWorkspace,
  paneContextFixture,
  renderApp,
} from './test/app-fixture';
import { expect, it, vi } from 'vitest';
import { act } from 'react';

it('restores secondary context usage lazily with the saved owner binding', async ({
  onTestFinished,
}) => {
  const opts = { category: 'systemPrompt', itemKey: 'base' };
  const secondary = vi.fn().mockResolvedValue({
    sessionId: 'pane-session',
    item: { ...opts, title: 'Prompt', content: 'private-pane-value' },
  });
  Object.assign(mockSessionActions, { getContextUsageItem: vi.fn() });
  Object.assign(mockWorkspace.client, { sessionContextUsageItem: secondary });
  onTestFinished(() => {
    Reflect.deleteProperty(mockSessionActions, 'getContextUsageItem');
    Reflect.deleteProperty(mockWorkspace.client, 'sessionContextUsageItem');
  });
  mockWorkspace.client.sessionContextUsage.mockClear();
  mockWorkspace.client.sessionContextUsage.mockResolvedValue({
    ...paneContextFixture,
    sessionId: 'pane-session',
  });
  window.localStorage.setItem(
    'qwen-code-web-shell-right-panel-state',
    JSON.stringify({
      '/tmp/project\0session-1': {
        open: true,
        activeTabId: 'file:README.md',
        tabs: [
          {
            id: 'file:README.md',
            kind: 'file',
            title: 'README.md',
            workspacePath: 'README.md',
          },
          {
            id: 'context-usage:pane-session',
            kind: 'context_usage',
            title: 'Pane context usage',
            sessionId: 'pane-session',
            closeWithPane: true,
          },
        ],
      },
    }),
  );
  // The pane-bound shape only survives restoration while its pane is live.
  renderApp({ splitSessionIds: ['pane-session'] });
  await flush();
  expect(mockWorkspace.client.sessionContextUsage).not.toHaveBeenCalled();
  expect(mockSessionActions.getContextUsage).not.toHaveBeenCalled();
  const click = async (label: string) =>
    act(async () =>
      Array.from(document.querySelectorAll('button'))
        .find((b) => b.textContent === label || b.title === label)!
        .click(),
    );
  await click('Pane context usage');
  expect(mockWorkspace.client.sessionContextUsage).toHaveBeenCalledWith(
    'pane-session',
    { detail: true, silent: true },
  );
  expect(mockSessionActions.getContextUsage).not.toHaveBeenCalled();
  // The payload must reach the panel, not just the call site.
  expect(document.body.textContent).toContain('pane-only-model');
  expect(secondary).not.toHaveBeenCalled();
  mockWorkspace.client.sessionContextUsage.mockResolvedValueOnce({
    ...paneContextFixture,
    sessionId: 'pane-session',
    usage: { ...paneContextFixture.usage, totalTokens: 70 },
  });
  const meter = document.querySelector('[data-web-shell-context-meter]')!;
  await act(async () =>
    meter
      .closest('[aria-busy]')!
      .querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!
      .click(),
  );
  const trend = document.querySelector('svg[aria-label="60 → 70"]');
  expect(trend).not.toBeNull();
  secondary.mockRejectedValueOnce(new Error('temporary'));
  const trigger = Array.from(document.querySelectorAll('button')).find(
    (b) => b.textContent === 'Inspect',
  )!;
  trigger.focus();
  await click('Inspect');
  expect(document.activeElement?.textContent).toBe('Back to overview');
  expect(document.body.textContent).toContain('Item unavailable');
  expect(document.querySelector('[data-web-shell-context-meter]')).toBe(meter);
  expect(meter.closest('[hidden]')).toBeNull();
  expect(trend!.closest('[hidden]')).toBeNull();
  const composition = meter.closest('[aria-busy]')!.querySelector('details')!;
  expect(composition.hidden).toBe(true);
  await click('Back to overview');
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector('svg[aria-label="60 → 70"]')).toBe(trend);
  expect(composition.hidden).toBe(false);
  expect(mockWorkspace.client.sessionContextUsage).toHaveBeenCalledTimes(2);
  await click('Inspect');
  expect(document.body.textContent).toContain('private-pane-value');
  expect(
    window.localStorage.getItem('qwen-code-web-shell-right-panel-state'),
  ).not.toMatch(/private-pane-value|context-item:/);
  await click('Pane context usage');
  await click('Inspect');
  expect(secondary).toHaveBeenCalledTimes(2);
  expect(secondary).toHaveBeenLastCalledWith('pane-session', opts);
});
