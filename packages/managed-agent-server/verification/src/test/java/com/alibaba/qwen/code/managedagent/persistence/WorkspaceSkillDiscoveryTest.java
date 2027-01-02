package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.config.ManagedAgentProperties;
import com.alibaba.qwen.code.managedagent.contracts.extensions.ManagedExtensionPackages.StandaloneSkill;
import com.alibaba.qwen.code.managedagent.contracts.instructions.WorkspaceSkillFiles.ReadSkillFile;
import com.alibaba.qwen.code.managedagent.contracts.instructions.WorkspaceSkillFiles.SkillFileBatch;
import com.alibaba.qwen.code.managedagent.contracts.workspace.WorkspaceToolProfiles;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class WorkspaceSkillDiscoveryTest {
    @TempDir
    Path temporary;

    @Test
    void parsesInstructionOnlyMarkdownAndRejectsUnsupportedFrontmatter() {
        String valid = "\uFEFF---\r\nname: review\r\ndescription: Review diffs.\r\n"
                + "model: inherit\r\ndisable-model-invocation: true\r\nuser-invocable: false\r\n"
                + "allowedTools:\r\n  - Read\r\n  - Bash(git diff)\r\n---\r\nCheck tests.\r\n";
        var parsed = ManagedSkillMarkdownParser.parse(valid, ".qwen/skills/review");
        assertThat(parsed).isPresent();
        assertThat(parsed.get())
                .containsEntry("name", "review")
                .containsEntry("description", "Review diffs.")
                .containsEntry("body", "Check tests.")
                .containsEntry("base_directory", ".qwen/skills/review")
                .containsEntry("model_invocable", false)
                .containsEntry("user_invocable", false)
                .doesNotContainKey("allowed_tools")
                .doesNotContainKey("allowedTools")
                .doesNotContainKey("asset_directory");

        for (String unsupported : List.of(
                "---\nname: a\ndescription: d\nhooks:\n  PreToolUse: []\n---\nBody\n",
                "---\nname: a\ndescription: d\npaths:\n  - src/**\n---\nBody\n",
                "---\nname: a\ndescription: d\narguments:\n  - foo\n---\nBody\n",
                "---\nname: a\ndescription: d\nargs-file: args.json\n---\nBody\n",
                "---\nname: a\ndescription: d\nmodel: fast\n---\nBody\n",
                "---\nname: a\ndescription: d\n---\n   \n",
                "no frontmatter body")) {
            assertThat(ManagedSkillMarkdownParser.parse(unsupported, null))
                    .as("input: %s", unsupported)
                    .isEmpty();
        }
    }

    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void readsWorkerHomeSkillsSafelyWithoutFollowingSymlinksOrArtifacts() throws Exception {
        Path homeSkills = temporary.resolve("worker-home").resolve("skills");
        Files.createDirectories(homeSkills.resolve("alpha"));
        Files.writeString(homeSkills.resolve("alpha").resolve("SKILL.md"),
                "---\nname: alpha\ndescription: Alpha skill\nallowedTools:\n  - Bash(ls)\n---\nAlpha body.\n");
        Files.createDirectories(homeSkills.resolve("stale.backup-12-345"));
        Files.writeString(homeSkills.resolve("stale.backup-12-345").resolve("SKILL.md"),
                "---\nname: stale\ndescription: Stale\n---\nStale body.\n");

        Path outside = temporary.resolve("outside");
        Files.createDirectories(outside.resolve("escaped"));
        Files.writeString(outside.resolve("escaped").resolve("SKILL.md"),
                "---\nname: escaped\ndescription: Escaped\n---\nSecret.\n");
        Files.createSymbolicLink(homeSkills.resolve("linked-dir"), outside.resolve("escaped"));
        Files.createDirectories(homeSkills.resolve("linked-file"));
        Files.createSymbolicLink(homeSkills.resolve("linked-file").resolve("SKILL.md"),
                outside.resolve("escaped").resolve("SKILL.md"));

        Files.createDirectories(homeSkills.resolve("binary"));
        Files.write(homeSkills.resolve("binary").resolve("SKILL.md"), new byte[] {'a', 0, 'b'});
        Files.createDirectories(homeSkills.resolve("oversized"));
        Files.writeString(homeSkills.resolve("oversized").resolve("SKILL.md"), "x".repeat(70 * 1024));

        var skills = WorkerHomeSkillsReader.read(homeSkills.toString());
        assertThat(skills).hasSize(1);
        assertThat(skills.getFirst())
                .containsEntry("name", "alpha")
                .containsEntry("description", "Alpha skill")
                .containsEntry("body", "Alpha body.")
                .doesNotContainKey("base_directory")
                .doesNotContainKey("allowed_tools");

        Path symlinkedRoot = temporary.resolve("symlink-home");
        Files.createSymbolicLink(symlinkedRoot, homeSkills);
        assertThat(WorkerHomeSkillsReader.read(symlinkedRoot.toString())).isEmpty();
        assertThat(WorkerHomeSkillsReader.read(temporary.resolve("missing").toString())).isEmpty();
        assertThat(WorkerHomeSkillsReader.read("")).isEmpty();
    }

    @Test
    void discoversWithPrecedenceAndStaysFailClosedWhenDisabled() throws Exception {
        Path homeSkills = temporary.resolve("home-skills");
        Files.createDirectories(homeSkills.resolve("shared"));
        Files.writeString(homeSkills.resolve("shared").resolve("SKILL.md"),
                "---\nname: shared\ndescription: From worker-home\n---\nHome body.\n");
        Files.createDirectories(homeSkills.resolve("home-only"));
        Files.writeString(homeSkills.resolve("home-only").resolve("SKILL.md"),
                "---\nname: home-only\ndescription: Home only\n---\nHome only body.\n");

        var files = mock(WorkspaceFileStore.class);
        var properties = new ManagedAgentProperties();
        properties.setWorkspaceSkillsEnabled(false);
        properties.setWorkspaceSkillsWorkerHomeDirectory(homeSkills.toString());

        var disabled = new JdbcWorkspaceSkillDiscovery(properties, files);
        assertThat(disabled.discoverForSession("tenant", "ws")).isEmpty();
        verifyNoInteractions(files);

        properties.setWorkspaceSkillsEnabled(true);
        when(files.skillFiles("tenant", "ws")).thenReturn(new SkillFileBatch(List.of(
                new ReadSkillFile(".agents/skills/shared/SKILL.md",
                        "---\nname: shared\ndescription: From agents\n---\nAgents body.\n", null),
                new ReadSkillFile(".agents/skills/agents-only/SKILL.md",
                        "---\nname: agents-only\ndescription: Agents only\n---\nAgents only body.\n", null),
                new ReadSkillFile(".qwen/skills/shared/SKILL.md",
                        "---\nname: shared\ndescription: From qwen\n---\nQwen body.\n", null),
                new ReadSkillFile(".qwen/skills/broken/SKILL.md", null, "unreadable"),
                new ReadSkillFile(".qwen/skills/hooks/SKILL.md",
                        "---\nname: hooks\ndescription: Bad\nhooks:\n  PreToolUse: []\n---\nBody.\n", null)),
                false));

        var enabled = new JdbcWorkspaceSkillDiscovery(properties, files);
        var discovered = enabled.discoverForSession("tenant", "ws");
        assertThat(discovered).extracting(skill -> skill.get("name"))
                .containsExactly("shared", "agents-only", "home-only");
        assertThat(discovered.get(0))
                .containsEntry("description", "From qwen")
                .containsEntry("base_directory", ".qwen/skills/shared");
        assertThat(discovered.get(1))
                .containsEntry("base_directory", ".agents/skills/agents-only");
        assertThat(discovered.get(2))
                .doesNotContainKey("base_directory");

        when(files.skillFiles("tenant", "ws")).thenThrow(new IllegalStateException("worker unavailable"));
        assertThat(enabled.discoverForSession("tenant", "ws"))
                .extracting(skill -> skill.get("name"))
                .containsExactly("home-only", "shared");
    }

    @Test
    void mergesDiscoveredSkillsBelowCallerDefinitionAndPackageSkillsAndSkipsIneligibleProfiles() {
        Map<String, Object> caller = Map.of("name", "shared", "description", "Caller", "body", "Caller body");
        Map<String, Object> discoveredShared = Map.of("name", "shared", "description", "Workspace", "body", "WS body",
                "base_directory", ".qwen/skills/shared");
        Map<String, Object> discoveredPkgConflict = Map.of("name", "pkg:lint", "description", "WS", "body", "WS");
        Map<String, Object> discoveredExtra = Map.of("name", "extra", "description", "Extra", "body", "Extra body",
                "base_directory", ".qwen/skills/extra");
        StandaloneSkill pkgSkill = new StandaloneSkill("pkg:lint", "Lint", true, 128);

        var resolved = ManagedSessionSkillAdmission.resolve(
                List.of(), List.of(caller),
                List.of(discoveredShared, discoveredPkgConflict, discoveredExtra),
                WorkspaceToolProfiles.SHELL, false, true, List.of(pkgSkill));
        assertThat(resolved.shouldSave()).isTrue();
        assertThat(resolved.effectiveSkills()).extracting(skill -> skill.get("name"))
                .containsExactly("shared", "extra");
        assertThat(resolved.effectiveSkills().getFirst()).containsEntry("description", "Caller");

        for (String profile : List.of(
                WorkspaceToolProfiles.CONFINED_SHELL,
                WorkspaceToolProfiles.EXTERNAL_FILES,
                WorkspaceToolProfiles.EXTERNAL_SHELL,
                WorkspaceToolProfiles.READ)) {
            var skipped = ManagedSessionSkillAdmission.resolve(
                    List.of(), List.of(), List.of(discoveredExtra),
                    profile, false, true, List.of());
            assertThat(skipped.effectiveSkills()).isEmpty();
            assertThat(skipped.shouldSave()).isFalse();
        }
        var externalSkipped = ManagedSessionSkillAdmission.resolve(
                List.of(), List.of(), List.of(discoveredExtra),
                WorkspaceToolProfiles.SHELL, true, true, List.of());
        assertThat(externalSkipped.effectiveSkills()).isEmpty();
        assertThat(externalSkipped.shouldSave()).isFalse();

        // Overflowing the 2 MiB catalog ceiling drops remaining discovered entries cleanly.
        List<Map<String, Object>> hugeDiscovered = new ArrayList<>();
        String chunk = "x".repeat(400 * 1024);
        for (int i = 0; i < 8; i++) {
            hugeDiscovered.add(Map.of("name", "big-" + i, "description", "Big " + i, "body", chunk));
        }
        var bounded = ManagedSessionSkillAdmission.resolve(
                List.of(), List.of(), hugeDiscovered,
                WorkspaceToolProfiles.SHELL, false, true, List.of());
        assertThat(bounded.shouldSave()).isTrue();
        assertThat(bounded.effectiveSkills().size()).isBetween(4, 5);
        assertThat(bounded.effectiveSkills().stream()
                .mapToInt(skill -> ((String) skill.get("body")).getBytes(StandardCharsets.UTF_8).length).sum())
                .isLessThanOrEqualTo(2 * 1024 * 1024);
    }
}
