/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ComponentProps } from 'react';
import type { ArtifactPanelTab } from './ArtifactPanel';
import {
  ContextItemPreview,
  type OpenContextPreview,
} from './ContextItemPreview';
import { ContextUsagePanel } from './ContextUsagePanel';
import { TokenUsagePanel } from './TokenUsagePanel';
import { TrajectoryPanel } from './TrajectoryPanel';
import type { TrajectoryNavigation } from '../../trajectory/trajectory-links';

type ContextUsagePanelProps = ComponentProps<typeof ContextUsagePanel>;
type SessionAnalyticsTab = Extract<
  ArtifactPanelTab,
  { kind: 'context_usage' | 'token_usage' | 'trajectory' | 'file' }
>;

export function SessionAnalyticsTabPanel({
  tab,
  tabs,
  controls,
  onSelectTab,
  onOpenMemoryFile,
  onInspectContextItem,
  navigation,
  currentModel,
}: {
  tab: SessionAnalyticsTab;
  tabs: readonly ArtifactPanelTab[];
  controls?: Readonly<Record<string, ContextUsagePanelProps['controls']>>;
  onSelectTab: (id: string) => void;
  onOpenMemoryFile: ContextUsagePanelProps['onOpenMemoryFile'];
  onInspectContextItem?: OpenContextPreview;
  navigation: TrajectoryNavigation | undefined;
  currentModel?: string;
}) {
  if (tab.kind === 'token_usage')
    return (
      <TokenUsagePanel
        key={tab.id}
        sessionActions={tab.sessionActions}
        sessionId={tab.sessionId}
        currentModel={currentModel}
      />
    );
  if (tab.kind === 'trajectory')
    return (
      <TrajectoryPanel
        key={tab.id}
        loadPage={tab.loadPage}
        historyGapRevision={tab.historyGapRevision}
        navigation={
          navigation?.sessionId === tab.sessionId ? navigation : undefined
        }
      />
    );
  const preview = tab.kind === 'file' ? tab.contextPreview : undefined;
  const overview =
    tab.kind === 'context_usage'
      ? tab
      : tabs.find(
          (
            candidate,
          ): candidate is Extract<
            ArtifactPanelTab,
            { kind: 'context_usage' }
          > =>
            candidate.kind === 'context_usage' &&
            candidate.sessionId === preview?.sessionId,
        );
  const read = overview?.sessionActions?.getContextUsageItem;
  return (
    <>
      {overview && (
        <ContextUsagePanel
          key={overview.id}
          controls={controls?.[overview.sessionId]}
          sessionActions={overview.sessionActions}
          sessionId={overview.sessionId}
          showCompositionDetails={!preview}
          onInspectContextItem={
            read && onInspectContextItem
              ? (request) =>
                  onInspectContextItem(
                    request,
                    overview.sessionId,
                    read,
                    overview.closeWithPane,
                  )
              : undefined
          }
          onOpenMemoryFile={onOpenMemoryFile}
        />
      )}
      {preview && (
        <ContextItemPreview
          key={tab.id}
          preview={preview}
          onBackToOverview={
            overview ? () => onSelectTab(overview.id) : undefined
          }
        />
      )}
    </>
  );
}
