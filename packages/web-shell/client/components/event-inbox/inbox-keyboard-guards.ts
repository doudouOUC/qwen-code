/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { hasOpenOverlaySurface, isEditableTarget } from '../../utils/dom';

export function isInboxShortcutBlocked(
  event: KeyboardEvent,
  portalRoot: HTMLElement | null,
): boolean {
  const target = event.composedPath()[0] ?? event.target;
  if (isEditableTarget(target)) return true;
  if (
    target instanceof HTMLElement &&
    target.closest(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .xterm',
    )
  ) {
    return true;
  }
  return hasOpenOverlaySurface(portalRoot, event);
}
