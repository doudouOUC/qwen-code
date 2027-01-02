/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SessionActionQueueRow } from './SessionActionQueue';
import type {
  SessionActionItem,
  SessionActionReason,
} from './session-action-queue';

type Reason = SessionActionQueueRow['reasons'][number];

const categories: Partial<Record<SessionActionReason, Reason>> = {
  permission: 'manual',
  question: 'manual',
  continuation: 'manual',
  needsHuman: 'manual',
  conflict: 'conflict',
  ci: 'ci',
  verify: 'verification',
  changes: 'changes',
  threads: 'review',
  comment: 'review',
  turnError: 'turn',
  fixing: 'fixing',
  pendingCi: 'pendingCi',
  pendingReview: 'pendingReview',
  pendingVerify: 'pendingVerify',
};

const manualReasons = [
  'permission',
  'question',
  'continuation',
  'needsHuman',
] as const;

const priority: Reason[] = [
  'manual',
  'conflict',
  'ci',
  'verification',
  'changes',
  'review',
  'turn',
  'fixing',
  'pendingCi',
  'pendingReview',
  'pendingVerify',
];

const states = {
  actionable: 'todo',
  processing: 'running',
  waiting: 'waiting',
} as const;

export function buildSessionActionQueueRows(
  items: readonly SessionActionItem[],
  options: {
    getWorkspaceLabel: (session: SessionActionItem['session']) => string;
    untitledLabel: string;
    isCurrent: (session: SessionActionItem['session']) => boolean;
  },
): Map<SessionActionQueueRow, SessionActionItem['session']> {
  const result = new Map<SessionActionQueueRow, SessionActionItem['session']>();
  const groups = new Map<SessionActionItem['session'], SessionActionItem[]>();
  for (const item of items) {
    const group = groups.get(item.session);
    if (group) group.push(item);
    else groups.set(item.session, [item]);
  }
  for (const [session, group] of groups) {
    const { workspaceCwd, sessionId } = session;
    const state = group.some((item) => item.state === 'actionable')
      ? 'actionable'
      : group.some((item) => item.state === 'processing')
        ? 'processing'
        : 'waiting';
    const matching = group.filter((item) => item.state === state);
    const reasons = priority.filter((reason) =>
      matching.some((item) =>
        item.reasons.some((key) => categories[key] === reason),
      ),
    );
    result.set(
      {
        sessionId,
        workspaceCwd,
        workspaceLabel: options.getWorkspaceLabel(session),
        title: session.displayName?.trim() || options.untitledLabel,
        state: states[state],
        reasons,
        manualReasons: reasons.includes('manual')
          ? manualReasons.filter((key) =>
              matching.some((item) => item.reasons.includes(key)),
            )
          : undefined,
        primaryPriority: reasons[0]
          ? priority.indexOf(reasons[0])
          : priority.length,
        pullRequests: matching.flatMap(({ prKey }) =>
          prKey ? [prKey.replace(/^github\.com\//, '')] : [],
        ),
        current: options.isCurrent(session),
      },
      session,
    );
  }
  return result;
}
