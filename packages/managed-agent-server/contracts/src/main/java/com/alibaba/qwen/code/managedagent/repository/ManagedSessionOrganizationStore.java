package com.alibaba.qwen.code.managedagent.repository;

import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Durable workspace custom session groups and per-session organization state. */
public interface ManagedSessionOrganizationStore {
    List<String> COLOR_OPTIONS = List.of("red", "orange", "yellow", "green", "blue", "purple");
    int MAX_GROUPS_PER_WORKSPACE = 200;
    int MAX_GROUP_NAME_LENGTH = 64;
    long MAX_SAFE_ORDER = 9_007_199_254_740_991L;
    long MIN_SAFE_ORDER = -9_007_199_254_740_991L;

    record SessionGroupRecord(
            String id,
            String workspaceId,
            String name,
            String color,
            long order,
            long createdAt,
            long updatedAt) {
    }

    record SessionOrganizationRecord(
            String sessionId,
            String workspaceId,
            boolean isPinned,
            Long pinnedAt,
            String groupId,
            String color,
            long updatedAt) {
    }

    record SessionOrganizationPatch(
            boolean hasIsPinned,
            Boolean isPinned,
            boolean hasGroupId,
            String groupId,
            boolean hasColor,
            String color) {
        public boolean isEmpty() {
            return !hasIsPinned && !hasGroupId && !hasColor;
        }
    }

    record SessionGroupUpdatePatch(
            boolean hasName,
            String name,
            boolean hasColor,
            String color,
            boolean hasOrder,
            Long order) {
        public boolean isEmpty() {
            return !hasName && !hasColor && !hasOrder;
        }
    }

    List<SessionGroupRecord> listGroups(String tenantId, String workspaceId);

    Optional<SessionGroupRecord> findGroup(String tenantId, String groupId);

    SessionGroupRecord createGroup(String tenantId, String workspaceId, String name, String color);

    SessionGroupRecord updateGroup(String tenantId, String workspaceId, String groupId,
            SessionGroupUpdatePatch patch);

    boolean deleteGroup(String tenantId, String workspaceId, String groupId);

    Optional<SessionOrganizationRecord> findSessionOrganization(String tenantId, String sessionId);

    Map<String, SessionOrganizationRecord> findSessionOrganizations(String tenantId, List<String> sessionIds);

    SessionOrganizationRecord updateSessionOrganization(String tenantId, String sessionId,
            String workspaceId, SessionOrganizationPatch patch);
}
