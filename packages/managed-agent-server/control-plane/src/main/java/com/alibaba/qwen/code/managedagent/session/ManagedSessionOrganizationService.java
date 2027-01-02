package com.alibaba.qwen.code.managedagent.session;

import com.alibaba.qwen.code.managedagent.contracts.session.AgentStateStore;
import com.alibaba.qwen.code.managedagent.exception.ManagedAgentException;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionGroupCatalogResponse;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionGroupDeleteResponse;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionGroupResponse;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionGroupSingleResponse;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionOrganizationResponse;
import com.alibaba.qwen.code.managedagent.model.StoreModels.SessionRecord;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionGroupRecord;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionGroupUpdatePatch;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionOrganizationPatch;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionOrganizationRecord;
import com.alibaba.qwen.code.managedagent.repository.ManagedWorkspaceRegistry;
import com.alibaba.qwen.code.managedagent.repository.ManagedWorkspaceRegistry.WorkspaceSummary;
import com.alibaba.qwen.code.runtimebroker.managedworkspace.WorkspaceAccess;
import org.apache.commons.lang3.StringUtils;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.List;

/**
 * Authorization and business orchestration for workspace custom session groups
 * and per-session organization state (pin, quick color, group assignment).
 */
@Service
public class ManagedSessionOrganizationService {
    private final AgentStateStore sessions;
    private final ManagedWorkspaceRegistry workspaces;
    private final ManagedSessionOrganizationStore store;

    public ManagedSessionOrganizationService(
            AgentStateStore sessions,
            ManagedWorkspaceRegistry workspaces,
            ManagedSessionOrganizationStore store) {
        this.sessions = sessions;
        this.workspaces = workspaces;
        this.store = store;
    }

    public SessionGroupCatalogResponse listGroups(String tenantId, String actorId, String workspaceId) {
        requireReadableWorkspace(tenantId, actorId, workspaceId);
        List<SessionGroupResponse> groups = store.listGroups(tenantId, workspaceId).stream()
                .map(ManagedSessionOrganizationService::toGroupResponse)
                .toList();
        return new SessionGroupCatalogResponse(groups, ManagedSessionOrganizationStore.COLOR_OPTIONS);
    }

    public SessionGroupSingleResponse createGroup(String tenantId, String actorId, String workspaceId,
            String name, String color) {
        requireWorkspaceOperator(tenantId, actorId, workspaceId);
        SessionGroupRecord created = store.createGroup(tenantId, workspaceId, name, color);
        return new SessionGroupSingleResponse(toGroupResponse(created));
    }

    public SessionGroupSingleResponse updateGroup(String tenantId, String actorId, String workspaceId,
            String groupId, SessionGroupUpdatePatch patch) {
        requireWorkspaceOperator(tenantId, actorId, workspaceId);
        if (StringUtils.isBlank(groupId)) {
            throw groupNotFound(groupId);
        }
        SessionGroupRecord updated = store.updateGroup(tenantId, workspaceId, groupId, patch);
        return new SessionGroupSingleResponse(toGroupResponse(updated));
    }

    public SessionGroupDeleteResponse deleteGroup(String tenantId, String actorId, String workspaceId,
            String groupId) {
        requireWorkspaceOperator(tenantId, actorId, workspaceId);
        return new SessionGroupDeleteResponse(store.deleteGroup(tenantId, workspaceId, groupId));
    }

    public SessionOrganizationResponse updateSessionOrganization(String tenantId, String actorId,
            String sessionId, SessionOrganizationPatch patch) {
        requireActor(tenantId, actorId);
        if (StringUtils.isBlank(sessionId)) {
            throw new ManagedAgentException(400, "invalid_request", "sessionId is required.");
        }
        SessionRecord session = sessions.requireSession(tenantId, sessionId);
        if ("DELETED".equals(session.status()) || session.deletedAt() != null) {
            throw sessionNotFound();
        }
        ManagedWorkspaceRegistry.requireSessionVisibility(session, actorId, workspaces);
        String workspaceId = null;
        if (session.workspace() != null) {
            workspaceId = session.workspace().getWorkspaceId();
            WorkspaceSummary readable = findReadableWorkspace(tenantId, actorId, workspaceId);
            if (readable == null) {
                throw sessionNotFound();
            }
            WorkspaceAccess access = workspaces.accessOf(tenantId, actorId, workspaceId);
            if (!access.atLeast(WorkspaceAccess.OPERATOR)) {
                throw new ManagedAgentException(403, "session_operation_forbidden",
                        "Only a Workspace operator may organize the Session.");
            }
        }
        SessionOrganizationRecord updated = store.updateSessionOrganization(
                tenantId, sessionId, workspaceId, patch);
        return toOrganizationResponse(updated);
    }

    /**
     * Resolves and authorizes a custom {@code group} filter for session listing.
     * Returns the owning workspace ID so the list query stays scoped to that
     * workspace without disclosing unauthorized or foreign groups.
     */
    public String resolveAuthorizedGroupFilter(String tenantId, String actorId,
            String workspaceId, String groupId) {
        SessionGroupRecord group = store.findGroup(tenantId, groupId)
                .orElseThrow(() -> groupNotFound(groupId));
        if (workspaceId != null && !workspaceId.equals(group.workspaceId())) {
            throw groupNotFound(groupId);
        }
        if (StringUtils.isBlank(actorId)) {
            throw groupNotFound(groupId);
        }
        try {
            ManagedWorkspaceRegistry.actorKey(tenantId, actorId);
        } catch (IllegalArgumentException error) {
            throw groupNotFound(groupId);
        }
        WorkspaceSummary readable = findReadableWorkspace(tenantId, actorId, group.workspaceId());
        if (readable == null) {
            throw groupNotFound(groupId);
        }
        return group.workspaceId();
    }

    public static String formatIsoTimestamp(Long epochMs) {
        return epochMs == null ? null : Instant.ofEpochMilli(epochMs).toString();
    }

    private void requireReadableWorkspace(String tenantId, String actorId, String workspaceId) {
        requireActor(tenantId, actorId);
        requireWorkspaceId(workspaceId);
        if (findReadableWorkspace(tenantId, actorId, workspaceId) == null) {
            throw workspaceNotFound();
        }
    }

    private void requireWorkspaceOperator(String tenantId, String actorId, String workspaceId) {
        requireActor(tenantId, actorId);
        requireWorkspaceId(workspaceId);
        if (findReadableWorkspace(tenantId, actorId, workspaceId) == null) {
            throw workspaceNotFound();
        }
        WorkspaceAccess access = workspaces.accessOf(tenantId, actorId, workspaceId);
        if (!access.atLeast(WorkspaceAccess.OPERATOR)) {
            throw new ManagedAgentException(403, "workspace_forbidden",
                    "Only a Workspace operator may manage Session groups.");
        }
    }

    private WorkspaceSummary findReadableWorkspace(String tenantId, String actorId, String workspaceId) {
        WorkspaceSummary summary = workspaces.findReadable(tenantId, actorId, workspaceId);
        if (summary == null || "REMOVED".equalsIgnoreCase(summary.state())) {
            return null;
        }
        return summary;
    }

    private static void requireActor(String tenantId, String actorId) {
        if (StringUtils.isBlank(actorId)) {
            throw new ManagedAgentException(401, "actor_required", "A trusted actor is required.");
        }
        try {
            ManagedWorkspaceRegistry.actorKey(tenantId, actorId);
        } catch (IllegalArgumentException error) {
            throw new ManagedAgentException(400, "invalid_request", error.getMessage());
        }
    }

    private static void requireWorkspaceId(String workspaceId) {
        if (StringUtils.isBlank(workspaceId) || workspaceId.length() > 128) {
            throw new ManagedAgentException(400, "invalid_request", "workspaceId is required.");
        }
    }

    private static SessionGroupResponse toGroupResponse(SessionGroupRecord record) {
        return new SessionGroupResponse(
                record.id(),
                record.name(),
                record.color(),
                record.order(),
                Instant.ofEpochMilli(record.createdAt()).toString(),
                Instant.ofEpochMilli(record.updatedAt()).toString());
    }

    private static SessionOrganizationResponse toOrganizationResponse(SessionOrganizationRecord record) {
        return new SessionOrganizationResponse(
                record.sessionId(),
                record.groupId(),
                record.color(),
                record.isPinned(),
                record.pinnedAt() == null ? null : Instant.ofEpochMilli(record.pinnedAt()).toString(),
                Instant.ofEpochMilli(record.updatedAt()).toString());
    }

    private static ManagedAgentException sessionNotFound() {
        return new ManagedAgentException(404, "session_not_found", "The Session was not found.");
    }

    private static ManagedAgentException workspaceNotFound() {
        return new ManagedAgentException(404, "workspace_not_found", "The Workspace was not found.");
    }

    private static ManagedAgentException groupNotFound(String groupId) {
        return new ManagedAgentException(404, "group_not_found",
                "Group not found: " + (groupId == null ? "" : groupId));
    }
}
