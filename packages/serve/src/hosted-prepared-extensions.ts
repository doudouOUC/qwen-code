/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ManagedExtensionPrepareResult } from '@qwen-code/qwen-code-core/managed-runtime/managed-extension-package.js';
import { extensionHookCatalogId } from './managed-extension-profile.js';

const MAX_LENGTH = 32 * 1024 * 1024;

/**
 * The Worker answers to `extension-prepare` that other Sessions with the same
 * selection on the same Runtime can use. They are kept as JSON, so that no
 * Session can change the copy of another.
 */
export class HostedPreparedExtensions {
  private readonly answers = new Map<string, string>();
  private length = 0;

  constructor(private readonly maxLength = MAX_LENGTH) {}

  get(
    key: string,
    sessionId: string,
  ): ManagedExtensionPrepareResult | undefined {
    const text = this.answers.get(key);
    if (text === undefined) return undefined;
    this.answers.delete(key);
    this.answers.set(key, text);
    const answer = JSON.parse(text) as ManagedExtensionPrepareResult;
    if (!answer.hookCatalog) return answer;
    const catalogId = extensionHookCatalogId(sessionId);
    return {
      ...answer,
      hookCatalog: { ...answer.hookCatalog, catalogId },
      hookCatalogSnapshot: { ...answer.hookCatalogSnapshot!, catalogId },
    };
  }

  set(
    key: string,
    sessionId: string,
    answer: ManagedExtensionPrepareResult,
  ): void {
    this.delete(key);
    if (!reusable(answer, sessionId)) return;
    const text = JSON.stringify(answer);
    if (text.length > this.maxLength) return;
    this.answers.set(key, text);
    this.length += text.length;
    for (const oldest of this.answers.keys()) {
      if (this.length <= this.maxLength) break;
      this.delete(oldest);
    }
  }

  delete(key: string): void {
    this.length -= this.answers.get(key)?.length ?? 0;
    this.answers.delete(key);
  }
}

function reusable(
  answer: ManagedExtensionPrepareResult,
  sessionId: string,
): boolean {
  // The tool schemas of an MCP server come from the Worker itself.
  if (answer.mcpServers.length > 0) return false;
  if (!answer.hookCatalog) return true;
  return (
    !!answer.hookCatalogSnapshot &&
    answer.hookCatalog.catalogId === extensionHookCatalogId(sessionId) &&
    !answer.packages.some((entry) => placedHooks(entry.contributions.hooks))
  );
}

/** The Worker puts its own paths into these Hook texts that a Session reads. */
function placedHooks(hooks: unknown): boolean {
  let placed = false;
  JSON.stringify(hooks, (key, value: unknown) => {
    if (
      (key === 'type' && value === 'prompt') ||
      ((key === 'matcher' || key === 'name') &&
        typeof value === 'string' &&
        value.includes('${'))
    )
      placed = true;
    return value;
  });
  return placed;
}
