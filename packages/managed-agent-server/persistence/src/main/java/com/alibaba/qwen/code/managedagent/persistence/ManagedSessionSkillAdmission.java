package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.contracts.catalog.AgentDefinitionExtensions;
import com.alibaba.qwen.code.managedagent.contracts.extensions.ManagedExtensionPackages.StandaloneSkill;
import com.alibaba.qwen.code.managedagent.contracts.workspace.WorkspaceToolProfiles;
import com.alibaba.qwen.code.managedagent.exception.ManagedAgentException;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Resolves the effective Session Skill catalog during creation admission by combining pinned
 * definition Skills, caller-supplied Skills, server-injected {@code loop}, and optional
 * instruction-only discovered Workspace/worker-home Skills without overriding higher-priority
 * entries or failing creation when discovered entries exceed capacity.
 */
final class ManagedSessionSkillAdmission {
    record ResolvedCatalog(List<Map<String, Object>> effectiveSkills, boolean shouldSave, boolean serverLoopInjected) {
    }

    private ManagedSessionSkillAdmission() {
    }

    static ResolvedCatalog resolve(List<Map<String, Object>> pinSkills, List<Map<String, Object>> callerSkills,
            List<Map<String, Object>> discoveredSkills, String toolProfile, boolean externalWorkspace,
            boolean sessionSkillsSupported, List<StandaloneSkill> packageSkills) {
        List<Map<String, Object>> merged = new ArrayList<>(pinSkills);
        // A creation pin can already carry the caller catalog. Compare that premise
        // rather than the profile string: appending the catalog again would
        // duplicate every name, and the pin slice has to be classified as caller
        // content so the bundled loop is still the server's to replace or drop.
        boolean pinCarriesCallerCatalog = pinSkills.equals(callerSkills);
        var injectedCatalog = ManagedLoopSkill.mergeInto(merged,
                pinCarriesCallerCatalog ? List.<Map<String, Object>>of() : callerSkills,
                pinCarriesCallerCatalog ? 0 : merged.size(), toolProfile,
                sessionSkillsSupported, packageSkills);
        List<Map<String, Object>> effectiveSkills = injectedCatalog != null
                ? injectedCatalog
                : AgentDefinitionExtensions.sessionSkills(merged, packageSkills);
        boolean addedDiscovered = false;
        if (sessionSkillsSupported && discoveredSkills != null && !discoveredSkills.isEmpty()
                && !externalWorkspace
                && !WorkspaceToolProfiles.CONFINED_SHELL.equals(toolProfile)
                && !WorkspaceToolProfiles.isExternal(toolProfile)
                && !WorkspaceToolProfiles.READ.equals(toolProfile)) {
            Set<String> names = new HashSet<>();
            effectiveSkills.forEach(skill -> names.add((String) skill.get("name")));
            packageSkills.forEach(skill -> names.add(skill.name()));
            List<Map<String, Object>> expanded = new ArrayList<>(effectiveSkills);
            for (Map<String, Object> skill : discoveredSkills) {
                if (skill == null || !(skill.get("name") instanceof String name) || names.contains(name)) {
                    continue;
                }
                List<Map<String, Object>> candidate = new ArrayList<>(expanded);
                candidate.add(skill);
                try {
                    expanded = new ArrayList<>(AgentDefinitionExtensions.sessionSkills(candidate, packageSkills));
                    names.add(name);
                    addedDiscovered = true;
                } catch (ManagedAgentException ignored) {
                    // Drop incompatible or over-capacity discovered entries rather than failing creation.
                }
            }
            if (addedDiscovered) {
                effectiveSkills = List.copyOf(expanded);
            }
        }
        boolean serverLoopInjected = injectedCatalog != null;
        boolean shouldSave = !effectiveSkills.isEmpty()
                && (!callerSkills.isEmpty() || serverLoopInjected || addedDiscovered);
        return new ResolvedCatalog(effectiveSkills, shouldSave, serverLoopInjected);
    }
}
