// @vitest-environment jsdom
/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  mockWorkspace,
  mockWorkspaceActions,
  testState,
  renderApp,
  flush,
} from './test/app-fixture';
import { describe, expect, it } from 'vitest';
import { act } from 'react';

describe('workspace file preview admission', () => {
  it('skips re-stating a workspace file the link handler already verified', async () => {
    mockWorkspace.capabilities = {
      workspaceCwd: '/tmp/project',
      workspaces: [
        { id: 'primary', cwd: '/tmp/project', primary: true, trusted: true },
      ],
    } as typeof mockWorkspace.capabilities;
    mockWorkspaceActions.stat.mockClear();
    const { container } = renderApp();
    await flush();

    await act(async () => {
      testState.latestMessageListProps?.onTurnOutputOpen?.({
        id: 'attachment:checked',
        kind: 'attachment',
        title: 'notes.txt',
        turnId: 'turn-1',
        workspacePath: 'notes.txt',
        workspaceCwd: '/tmp/project',
        workspaceFileChecked: true,
        silentUnavailable: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();

    expect(mockWorkspaceActions.stat).toHaveBeenCalledTimes(1);
    expect(mockWorkspaceActions.stat).toHaveBeenCalledWith('notes.txt');
    expect(
      container.querySelector('aside[aria-label="Right panel"]'),
    ).not.toBeNull();
  });
});
