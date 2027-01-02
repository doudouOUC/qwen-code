/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWorkspaceFiles } from './managed-workspace-files.js';

describe('Managed Workspace SKILL.md snapshots', () => {
  let root: string;
  let outside: string;
  let identity: { device: string; inode: string };

  beforeEach(async () => {
    root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'qwen-workspace-skills-')),
    );
    outside = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'qwen-workspace-skills-out-')),
    );
    const stat = await fs.stat(root, { bigint: true });
    identity = { device: String(stat.dev), inode: String(stat.ino) };
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  const requestSkills = (fields: Record<string, unknown> = {}) =>
    readWorkspaceFiles(
      root,
      '.',
      {
        protocolVersion: 1,
        operation: 'instructions',
        skills: true,
        ...fields,
      },
      identity,
    );

  it('returns an empty list when neither skill directory exists', async () => {
    await expect(requestSkills()).resolves.toEqual({
      protocolVersion: 1,
      skills: [],
      truncated: false,
    });
  });

  it('discovers SKILL.md files under .qwen/skills and .agents/skills while skipping symlinks and artifacts', async () => {
    await fs.mkdir(path.join(root, '.qwen/skills/review'), { recursive: true });
    await fs.writeFile(
      path.join(root, '.qwen/skills/review/SKILL.md'),
      '---\nname: review\ndescription: Review\n---\nCheck diff.\n',
    );
    await fs.mkdir(path.join(root, '.agents/skills/triage'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, '.agents/skills/triage/SKILL.md'),
      '---\nname: triage\ndescription: Triage\n---\nLabel issues.\n',
    );
    await fs.mkdir(path.join(root, '.qwen/skills/empty-dir'), {
      recursive: true,
    });
    await fs.mkdir(path.join(root, '.qwen/skills/review.backup-12-345'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, '.qwen/skills/review.backup-12-345/SKILL.md'),
      '---\nname: stale\ndescription: Stale\n---\nOld.\n',
    );
    await fs.mkdir(path.join(outside, 'secret-skill'), { recursive: true });
    await fs.writeFile(
      path.join(outside, 'secret-skill/SKILL.md'),
      '---\nname: escaped\ndescription: Escaped\n---\nSecret.\n',
    );
    await fs.symlink(
      path.join(outside, 'secret-skill'),
      path.join(root, '.qwen/skills/linked-dir'),
    );
    await fs.mkdir(path.join(root, '.qwen/skills/linked-file'), {
      recursive: true,
    });
    await fs.symlink(
      path.join(outside, 'secret-skill/SKILL.md'),
      path.join(root, '.qwen/skills/linked-file/SKILL.md'),
    );

    const result = await requestSkills();
    expect(result).toEqual({
      protocolVersion: 1,
      skills: [
        {
          name: '.agents/skills/triage/SKILL.md',
          text: '---\nname: triage\ndescription: Triage\n---\nLabel issues.\n',
        },
        {
          name: '.qwen/skills/linked-file/SKILL.md',
          skipped: 'unreadable',
        },
        {
          name: '.qwen/skills/review/SKILL.md',
          text: '---\nname: review\ndescription: Review\n---\nCheck diff.\n',
        },
      ],
      truncated: false,
    });
  });

  it('marks oversized and binary SKILL.md files as skipped and paginates across after cursors', async () => {
    const bigBody = 'x'.repeat(30 * 1024);
    for (const dir of ['s1', 's2', 's3']) {
      await fs.mkdir(path.join(root, `.qwen/skills/${dir}`), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(root, `.qwen/skills/${dir}/SKILL.md`),
        `---\nname: ${dir}\ndescription: Desc ${dir}\n---\n${bigBody}\n`,
      );
    }
    await fs.mkdir(path.join(root, '.qwen/skills/s4-too-big'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, '.qwen/skills/s4-too-big/SKILL.md'),
      'y'.repeat(70 * 1024),
    );
    await fs.mkdir(path.join(root, '.qwen/skills/s5-binary'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, '.qwen/skills/s5-binary/SKILL.md'),
      Buffer.from([0x61, 0x00, 0x62]),
    );

    const collected: Array<Record<string, unknown>> = [];
    let after: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await requestSkills(after ? { after } : {});
      pages++;
      const items = page['skills'] as Array<Record<string, unknown>>;
      collected.push(...items);
      if (!page['next']) break;
      after = page['next'] as string;
    }

    expect(pages).toBeGreaterThanOrEqual(3);
    expect(collected.map((item) => item['name'])).toEqual([
      '.qwen/skills/s1/SKILL.md',
      '.qwen/skills/s2/SKILL.md',
      '.qwen/skills/s3/SKILL.md',
      '.qwen/skills/s4-too-big/SKILL.md',
      '.qwen/skills/s5-binary/SKILL.md',
    ]);
    expect(collected[3]).toEqual({
      name: '.qwen/skills/s4-too-big/SKILL.md',
      skipped: 'file_too_large',
    });
    expect(collected[4]).toEqual({
      name: '.qwen/skills/s5-binary/SKILL.md',
      skipped: 'invalid_text',
    });
  });

  it('rejects mutually exclusive or invalid skills flags', async () => {
    await expect(requestSkills({ rules: true })).rejects.toThrow();
    await expect(requestSkills({ recursive: true })).rejects.toThrow();
    await expect(requestSkills({ skills: false })).rejects.toThrow();
  });
});
