package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.contracts.catalog.AgentDefinitionExtensions;
import com.alibaba.qwen.code.managedagent.contracts.instructions.WorkspaceSkillFiles;
import com.alibaba.qwen.code.managedagent.contracts.instructions.WorkspaceSkillFiles.ReadSkillFile;
import com.alibaba.qwen.code.managedagent.contracts.instructions.WorkspaceSkillFiles.SkillFileBatch;
import com.alibaba.qwen.code.managedagent.repository.WorkspaceSkillDiscovery;
import com.alibaba.qwen.code.managedagent.settings.ManagedAgentSettings;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Discovers instruction-only Skills from a Workspace ({@code .qwen/skills}, {@code .agents/skills})
 * and an optional server-configured {@code worker-home/skills} directory when enabled.
 */
@Component
public class JdbcWorkspaceSkillDiscovery implements WorkspaceSkillDiscovery {
    private static final Logger LOG = LoggerFactory.getLogger(JdbcWorkspaceSkillDiscovery.class);

    private final ManagedAgentSettings settings;
    private final WorkspaceFileStore files;

    public JdbcWorkspaceSkillDiscovery(ManagedAgentSettings settings, WorkspaceFileStore files) {
        this.settings = settings;
        this.files = files;
    }

    @Override
    public List<Map<String, Object>> discoverForSession(String tenantId, String workspaceId) {
        if (!settings.isWorkspaceSkillsEnabled()) {
            return List.of();
        }
        List<Map<String, Object>> discovered = new ArrayList<>();
        Set<String> seenNames = new HashSet<>();
        collectWorkspaceSkills(tenantId, workspaceId, discovered, seenNames);
        collectWorkerHomeSkills(discovered, seenNames);
        return List.copyOf(discovered);
    }

    private void collectWorkspaceSkills(String tenantId, String workspaceId,
            List<Map<String, Object>> discovered, Set<String> seenNames) {
        if (files == null || tenantId == null || workspaceId == null) {
            return;
        }
        SkillFileBatch batch;
        try {
            batch = files.skillFiles(tenantId, workspaceId);
        } catch (RuntimeException failed) {
            LOG.warn("Workspace skill discovery failed for tenant={} workspace={}: {}",
                    tenantId, workspaceId, failed.toString());
            return;
        }
        if (batch == null || batch.files().isEmpty()) {
            return;
        }
        List<ReadSkillFile> ordered = batch.files().stream()
                .filter(file -> file != null && file.skipped() == null
                        && WorkspaceSkillFiles.baseDirectory(file.name()) != null)
                .sorted(Comparator.comparingInt((ReadSkillFile file) -> WorkspaceSkillFiles.providerPriority(file.name()))
                        .thenComparing(ReadSkillFile::name))
                .toList();
        for (ReadSkillFile file : ordered) {
            if (discovered.size() >= WorkspaceSkillFiles.MAX_SKILLS) {
                break;
            }
            String baseDirectory = WorkspaceSkillFiles.baseDirectory(file.name());
            var parsed = ManagedSkillMarkdownParser.parse(file.text(), baseDirectory);
            if (parsed.isEmpty()) {
                continue;
            }
            if (!appendIfFits(discovered, seenNames, parsed.get())) {
                break;
            }
        }
    }

    private void collectWorkerHomeSkills(List<Map<String, Object>> discovered, Set<String> seenNames) {
        List<Map<String, Object>> homeSkills;
        try {
            homeSkills = WorkerHomeSkillsReader.read(settings.getWorkspaceSkillsWorkerHomeDirectory());
        } catch (RuntimeException failed) {
            LOG.warn("Worker-home skill discovery failed: {}", failed.toString());
            return;
        }
        for (Map<String, Object> skill : homeSkills) {
            if (discovered.size() >= WorkspaceSkillFiles.MAX_SKILLS) {
                break;
            }
            if (!appendIfFits(discovered, seenNames, skill)) {
                break;
            }
        }
    }

    private static boolean appendIfFits(List<Map<String, Object>> discovered, Set<String> seenNames,
            Map<String, Object> skill) {
        String name = (String) skill.get("name");
        if (seenNames.contains(name)) {
            return true;
        }
        List<Map<String, Object>> candidate = new ArrayList<>(discovered);
        candidate.add(skill);
        if (AgentDefinitionExtensions.skillsBytes(candidate).length > WorkspaceSkillFiles.MAX_TOTAL_BYTES) {
            return false;
        }
        seenNames.add(name);
        discovered.add(skill);
        return true;
    }
}
