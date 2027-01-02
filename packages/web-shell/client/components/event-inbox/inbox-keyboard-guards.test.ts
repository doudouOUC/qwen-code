// @vitest-environment jsdom
/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it } from 'vitest';
import { isInboxShortcutBlocked } from './inbox-keyboard-guards';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('isInboxShortcutBlocked', () => {
  const escape = new KeyboardEvent('keydown', { key: 'Escape' });
  const undo = new KeyboardEvent('keydown', { key: 'z' });

  it('yields only Escape to an open tooltip', () => {
    const tooltip = document.createElement('div');
    tooltip.dataset['slot'] = 'tooltip-content';
    tooltip.dataset['state'] = 'instant-open';
    document.body.append(tooltip);
    expect(isInboxShortcutBlocked(escape, null)).toBe(true);
    expect(isInboxShortcutBlocked(undo, null)).toBe(false);
    tooltip.dataset['state'] = 'closed';
    expect(isInboxShortcutBlocked(escape, null)).toBe(false);
  });

  it('checks the shadow portal root for open surfaces', () => {
    const root = document.createElement('div');
    const select = document.createElement('div');
    select.dataset['slot'] = 'select-content';
    select.dataset['state'] = 'open';
    root.append(select);
    expect(isInboxShortcutBlocked(escape, root)).toBe(true);
    expect(isInboxShortcutBlocked(undo, root)).toBe(true);
  });
});
