package com.alibaba.qwen.code.managedagent.contracts.instructions;

import com.alibaba.qwen.code.runtimebroker.managedworkspace.WorkspaceException;
import com.alibaba.qwen.code.runtimebroker.managedworkspace.WorkspaceRelativePath;

import java.util.List;

/** Bounded Workspace SKILL.md discovery metadata shared between the file worker and discovery store. */
public final class WorkspaceSkillFiles {
    public static final int MAX_SKILLS = 64;
    public static final int MAX_FILE_BYTES = 64 * 1024;
    public static final int MAX_TOTAL_BYTES = 512 * 1024;
    public static final String QWEN_PREFIX = ".qwen/skills/";
    public static final String AGENTS_PREFIX = ".agents/skills/";
    private static final String MANIFEST_SUFFIX = "/SKILL.md";

    private WorkspaceSkillFiles() {
    }

    /** One answer of the file worker for a Workspace SKILL.md file: its text, or why it was skipped. */
    public record ReadSkillFile(String name, String text, String skipped) {
    }

    /** One page-collected batch of Workspace SKILL.md reads. */
    public record SkillFileBatch(List<ReadSkillFile> files, boolean truncated) {
        public SkillFileBatch {
            files = List.copyOf(files);
        }
    }

    /**
     * Returns the Workspace-relative skill directory (for example {@code .qwen/skills/review}) when
     * {@code relativePath} is a direct child {@code SKILL.md} under {@code .qwen/skills} or
     * {@code .agents/skills}, or {@code null} otherwise.
     */
    public static String baseDirectory(String relativePath) {
        if (relativePath == null || !relativePath.endsWith(MANIFEST_SUFFIX)) {
            return null;
        }
        String prefix = relativePath.startsWith(QWEN_PREFIX) ? QWEN_PREFIX
                : relativePath.startsWith(AGENTS_PREFIX) ? AGENTS_PREFIX : null;
        if (prefix == null) {
            return null;
        }
        String remainder = relativePath.substring(prefix.length(), relativePath.length() - MANIFEST_SUFFIX.length());
        if (remainder.isEmpty() || remainder.indexOf('/') >= 0 || remainder.indexOf('\\') >= 0) {
            return null;
        }
        try {
            if (!relativePath.equals(WorkspaceRelativePath.normalize(relativePath))) {
                return null;
            }
        } catch (WorkspaceException error) {
            return null;
        }
        return relativePath.substring(0, relativePath.length() - MANIFEST_SUFFIX.length());
    }

    /** Lower value has higher precedence ({@code .qwen/skills} overrides {@code .agents/skills}). */
    public static int providerPriority(String relativePath) {
        if (relativePath != null && relativePath.startsWith(QWEN_PREFIX)) {
            return 0;
        }
        return 1;
    }
}
