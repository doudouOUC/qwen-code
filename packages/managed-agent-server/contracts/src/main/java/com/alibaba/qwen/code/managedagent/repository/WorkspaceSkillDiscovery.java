package com.alibaba.qwen.code.managedagent.repository;

import java.util.List;
import java.util.Map;

/** Discovers instruction-only Workspace and worker-home Skills for Session creation. */
public interface WorkspaceSkillDiscovery {
    /**
     * Returns validated instruction-only Skill entries discovered for a new Session in precedence order
     * (Workspace {@code .qwen/skills}, Workspace {@code .agents/skills}, then configured {@code worker-home/skills}).
     */
    List<Map<String, Object>> discoverForSession(String tenantId, String workspaceId);
}
