/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AlertCircleIcon,
  CheckCircle2Icon,
  GitBranchIcon,
  RefreshCwIcon,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import type { SessionPrStackRetargetContext } from './session-pr-stack-context';

export interface SessionPrStackHintProps {
  stackContext: SessionPrStackRetargetContext | undefined;
  prNumber: number;
  unverified?: boolean;
  onRetryVerify?: () => void;
  actionTabIndex?: number;
}

/**
 * Renders a compact stack cue inside the session PR popover only when the PR
 * has a known upstream PR relationship (targets an open upstream PR, still
 * targets a branch whose upstream PR has merged, was already retargeted after
 * an upstream merge, or failed live retarget verification). Returns null for
 * ordinary PRs, including repositories whose default branch is not a common
 * trunk name.
 */
export function SessionPrStackHint({
  stackContext,
  prNumber,
  unverified = false,
  onRetryVerify,
  actionTabIndex,
}: SessionPrStackHintProps) {
  const { t } = useI18n();

  if (unverified) {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        data-web-shell-session-pr-stack-hint="unverified"
        data-web-shell-session-pr-stack-pr={prNumber}
      >
        <span className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
          <AlertCircleIcon
            className="mt-0.5 size-3 shrink-0"
            aria-hidden="true"
          />
          <span>{t('sidebar.sessionPrStackUnverifiedHint')}</span>
        </span>
        {onRetryVerify && (
          <button
            type="button"
            tabIndex={actionTabIndex}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-xs font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:min-h-11 max-md:px-2"
            data-web-shell-session-pr-stack-retry={prNumber}
            onClick={(event) => {
              event.stopPropagation();
              // Retry unmounts while the request is pending.
              if (event.detail === 0) {
                event.currentTarget
                  .closest('[data-web-shell-session-pr-group]')
                  ?.querySelector<HTMLElement>('a[href]')
                  ?.focus({ preventScroll: true });
              }
              onRetryVerify();
            }}
          >
            <RefreshCwIcon className="size-3" aria-hidden="true" />
            <span>{t('sidebar.sessionPrStackRetry')}</span>
          </button>
        )}
      </div>
    );
  }

  if (!stackContext) return null;

  if (
    stackContext.needsRetargetAfterUpstreamMerge &&
    stackContext.upstreamPr &&
    stackContext.baseRefName
  ) {
    return (
      <div
        className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-800 dark:text-amber-300"
        data-web-shell-session-pr-stack-hint="upstream-merged"
        data-web-shell-session-pr-stack-pr={prNumber}
      >
        <GitBranchIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        <span className="[overflow-wrap:anywhere]">
          {stackContext.recommendedBaseBranch
            ? t('sidebar.sessionPrStackUpstreamMergedRetargetHint', {
                number: stackContext.upstreamPr.number,
                base: stackContext.baseRefName,
                branch: stackContext.recommendedBaseBranch,
              })
            : t('sidebar.sessionPrStackUpstreamMergedHint', {
                number: stackContext.upstreamPr.number,
                base: stackContext.baseRefName,
              })}
        </span>
      </div>
    );
  }

  if (
    stackContext.retargetedAfterUpstreamMerge &&
    stackContext.upstreamPr &&
    stackContext.baseRefName
  ) {
    return (
      <div
        className="flex items-start gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-800 dark:text-emerald-300"
        data-web-shell-session-pr-stack-hint="retargeted"
        data-web-shell-session-pr-stack-pr={prNumber}
      >
        <CheckCircle2Icon
          className="mt-0.5 size-3 shrink-0"
          aria-hidden="true"
        />
        <span className="[overflow-wrap:anywhere]">
          {t('sidebar.sessionPrStackRetargetedHint', {
            number: stackContext.upstreamPr.number,
            branch: stackContext.baseRefName,
          })}
        </span>
      </div>
    );
  }

  if (
    stackContext.targetsOpenUpstreamPr &&
    stackContext.upstreamPr &&
    stackContext.baseRefName
  ) {
    return (
      <div
        className="flex items-start gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        data-web-shell-session-pr-stack-hint="open-upstream"
        data-web-shell-session-pr-stack-pr={prNumber}
      >
        <GitBranchIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        <span className="[overflow-wrap:anywhere]">
          {t('sidebar.sessionPrStackTargetsOpenUpstream', {
            number: stackContext.upstreamPr.number,
            base: stackContext.baseRefName,
          })}
        </span>
      </div>
    );
  }

  if (stackContext.targetsNonDefaultBranch && stackContext.baseRefName) {
    return (
      <div
        className="flex items-start gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        data-web-shell-session-pr-stack-hint="non-default-base"
        data-web-shell-session-pr-stack-pr={prNumber}
      >
        <GitBranchIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        <span className="[overflow-wrap:anywhere]">
          {t('sidebar.sessionPrStackNonDefaultBaseHint', {
            base: stackContext.baseRefName,
          })}
        </span>
      </div>
    );
  }

  return null;
}
