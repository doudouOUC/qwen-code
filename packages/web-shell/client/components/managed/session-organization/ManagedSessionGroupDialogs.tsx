/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { DialogShell } from '../../dialogs/DialogShell';
import { Button } from '../../ui/button';
import { Field, FieldGroup, FieldLabel } from '../../ui/field';
import { Input } from '../../ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/select';
import styles from '../../sidebar/WebShellSidebar.module.css';
import type {
  ManagedAgentSessionSummary,
  ManagedSessionGroup,
  ManagedSessionGroupPresetColor,
} from '../managed-agent-provider';
import { MANAGED_SESSION_GROUP_COLORS } from './use-managed-session-organization';

const CUSTOM_COLOR_OPTION = '__custom__';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type ManagedGroupEditorTarget =
  | {
      readonly mode: 'create';
      readonly workspaceId: string;
      readonly assignToSession?: ManagedAgentSessionSummary;
    }
  | {
      readonly mode: 'edit';
      readonly workspaceId: string;
      readonly group: ManagedSessionGroup;
    };

export interface ManagedGroupDeleteTarget {
  readonly workspaceId: string;
  readonly group: ManagedSessionGroup;
}

function normalizeColor(value: string): string | undefined {
  const trimmed = value.trim().toLowerCase();
  if (
    MANAGED_SESSION_GROUP_COLORS.includes(
      trimmed as ManagedSessionGroupPresetColor,
    )
  ) {
    return trimmed;
  }
  return HEX_COLOR_RE.test(trimmed) ? trimmed : undefined;
}

export function ManagedSessionGroupEditorDialog({
  target,
  busy,
  onSave,
  onClose,
}: {
  target: ManagedGroupEditorTarget;
  busy: boolean;
  onSave: (name: string, color: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const initialColor =
    target.mode === 'edit'
      ? target.group.color
      : MANAGED_SESSION_GROUP_COLORS[4]!;
  const [name, setName] = useState(
    target.mode === 'edit' ? target.group.name : '',
  );
  const [color, setColor] = useState(initialColor);
  const [lastValidHex, setLastValidHex] = useState(
    HEX_COLOR_RE.test(initialColor) ? initialColor.toLowerCase() : '#416ef5',
  );
  const isCustomColor = !MANAGED_SESSION_GROUP_COLORS.includes(
    color as ManagedSessionGroupPresetColor,
  );
  const normalizedColor = normalizeColor(color);
  const canSave =
    name.trim().length > 0 && normalizedColor !== undefined && !busy;

  return (
    <DialogShell
      title={
        target.mode === 'create'
          ? t('sidebar.groupCreate')
          : t('sidebar.groupRename')
      }
      size="sm"
      onClose={busy ? () => {} : onClose}
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave || !normalizedColor) return;
          void onSave(name.trim(), normalizedColor).then((ok) => {
            if (ok) onClose();
          });
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="managed-session-group-name">
              {t('sidebar.groupNamePrompt')}
            </FieldLabel>
            <Input
              id="managed-session-group-name"
              value={name}
              autoFocus
              maxLength={64}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="managed-session-group-color">
              {t('sidebar.groupColor')}
            </FieldLabel>
            <Select
              value={isCustomColor ? CUSTOM_COLOR_OPTION : color}
              disabled={busy}
              onValueChange={(value) => {
                setColor(value === CUSTOM_COLOR_OPTION ? lastValidHex : value);
              }}
            >
              <SelectTrigger
                id="managed-session-group-color"
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {MANAGED_SESSION_GROUP_COLORS.map((preset) => (
                    <SelectItem key={preset} value={preset}>
                      {t(`sidebar.groupColor.${preset}`)}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM_COLOR_OPTION}>
                    {t('sidebar.groupColor.custom')}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          {isCustomColor && (
            <Field>
              <FieldLabel htmlFor="managed-session-group-hex">
                {t('sidebar.groupColor.hex')}
              </FieldLabel>
              <div className={styles.groupCustomColorRow}>
                <Input
                  className={styles.groupColorPicker}
                  type="color"
                  value={lastValidHex}
                  disabled={busy}
                  aria-label={t('sidebar.groupColor.picker')}
                  onChange={(event) => {
                    const next = event.target.value.toLowerCase();
                    setLastValidHex(next);
                    setColor(next);
                  }}
                />
                <Input
                  id="managed-session-group-hex"
                  value={color}
                  maxLength={7}
                  disabled={busy}
                  spellCheck={false}
                  aria-invalid={normalizedColor === undefined}
                  onChange={(event) => {
                    const raw = event.target.value.trim();
                    const next = raw && !raw.startsWith('#') ? `#${raw}` : raw;
                    setColor(next);
                    if (HEX_COLOR_RE.test(next)) {
                      setLastValidHex(next.toLowerCase());
                    }
                  }}
                />
              </div>
              {normalizedColor === undefined && (
                <p className="text-xs text-destructive" role="alert">
                  {t('sidebar.groupColor.invalid')}
                </p>
              )}
            </Field>
          )}
        </FieldGroup>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={!canSave}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

export function ManagedSessionGroupDeleteDialog({
  target,
  busy,
  onConfirm,
  onClose,
}: {
  target: ManagedGroupDeleteTarget;
  busy: boolean;
  onConfirm: () => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <DialogShell
      title={t('sidebar.groupDelete')}
      size="sm"
      onClose={busy ? () => {} : onClose}
    >
      <div className="flex flex-col gap-4">
        <p className="break-words text-sm">
          {t('sidebar.groupDeleteConfirm', { name: target.group.name })}
        </p>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              void onConfirm().then((ok) => {
                if (ok) onClose();
              });
            }}
          >
            {t('sidebar.groupDelete')}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
