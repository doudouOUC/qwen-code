package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.exception.ManagedAgentException;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore;
import com.alibaba.qwen.code.runtimebroker.managedschema.ManagedSchemaTime;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * JDBC persistence for workspace-scoped custom session groups and per-session
 * organization metadata ({@code ma_session_group} and {@code ma_session_organization}).
 */
@Component
public class JdbcManagedSessionOrganizationStore implements ManagedSessionOrganizationStore {
    private static final int SESSION_BATCH = 500;
    private static final Pattern HEX_COLOR = Pattern.compile("^#[0-9a-fA-F]{6}$");

    private static final RowMapper<SessionGroupRecord> GROUP_MAPPER = (rs, index) ->
            new SessionGroupRecord(
                    rs.getString("group_id"),
                    rs.getString("workspace_id"),
                    rs.getString("name"),
                    rs.getString("color"),
                    rs.getLong("sort_order"),
                    rs.getLong("gmt_create"),
                    rs.getLong("gmt_modified"));

    private static final RowMapper<SessionOrganizationRecord> ORGANIZATION_MAPPER = (rs, index) -> {
        long pinnedRaw = rs.getLong("pinned_at");
        Long pinnedAt = rs.wasNull() ? null : pinnedRaw;
        return new SessionOrganizationRecord(
                rs.getString("session_id"),
                rs.getString("workspace_id"),
                rs.getInt("is_pinned") == 1,
                pinnedAt,
                rs.getString("group_id"),
                rs.getString("color"),
                rs.getLong("gmt_modified"));
    };

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;

    @Autowired
    public JdbcManagedSessionOrganizationStore(
            @Qualifier("managedJdbcTemplate") JdbcTemplate jdbc,
            @Nullable @Qualifier("managedAgentTransactionManager") PlatformTransactionManager txManager) {
        this.jdbc = jdbc;
        PlatformTransactionManager resolved = txManager != null
                ? txManager
                : (jdbc.getDataSource() != null ? new DataSourceTransactionManager(jdbc.getDataSource()) : null);
        this.transaction = resolved == null ? null : new TransactionTemplate(resolved);
    }

    public JdbcManagedSessionOrganizationStore(JdbcTemplate jdbc) {
        this(jdbc, null);
    }

    @Override
    public List<SessionGroupRecord> listGroups(String tenantId, String workspaceId) {
        return List.copyOf(jdbc.query(
                "SELECT group_id, workspace_id, name, color, sort_order, gmt_create, gmt_modified"
                        + " FROM ma_session_group"
                        + " WHERE tenant_id = ? AND workspace_id = ?"
                        + " ORDER BY sort_order ASC, name ASC, group_id ASC",
                GROUP_MAPPER, tenantId, workspaceId));
    }

    @Override
    public Optional<SessionGroupRecord> findGroup(String tenantId, String groupId) {
        if (tenantId == null || groupId == null || groupId.isBlank()) {
            return Optional.empty();
        }
        return jdbc.query(
                "SELECT group_id, workspace_id, name, color, sort_order, gmt_create, gmt_modified"
                        + " FROM ma_session_group"
                        + " WHERE tenant_id = ? AND group_id = ?",
                GROUP_MAPPER, tenantId, groupId).stream().findFirst();
    }

    @Override
    public SessionGroupRecord createGroup(String tenantId, String workspaceId, String name, String color) {
        String normalizedName = normalizeGroupName(name);
        String nameKey = groupNameKey(normalizedName);
        String normalizedColor = normalizeGroupColor(color);
        return inTransaction(() -> {
            Integer existingCount = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM ma_session_group WHERE tenant_id = ? AND workspace_id = ?",
                    Integer.class, tenantId, workspaceId);
            if (existingCount != null && existingCount >= MAX_GROUPS_PER_WORKSPACE) {
                throw new ManagedAgentException(400, "group_limit_reached",
                        "Maximum number of groups (" + MAX_GROUPS_PER_WORKSPACE + ") reached.");
            }
            Integer conflict = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM ma_session_group"
                            + " WHERE tenant_id = ? AND workspace_id = ? AND name_normalized = ?",
                    Integer.class, tenantId, workspaceId, nameKey);
            if (conflict != null && conflict > 0) {
                throw nameConflict(normalizedName);
            }
            Long maxOrder = jdbc.queryForObject(
                    "SELECT MAX(sort_order) FROM ma_session_group WHERE tenant_id = ? AND workspace_id = ?",
                    Long.class, tenantId, workspaceId);
            long nextOrder = maxOrder == null
                    ? 0L
                    : (maxOrder >= MAX_SAFE_ORDER ? MAX_SAFE_ORDER : maxOrder + 1L);
            long now = dbNow();
            String groupId = UUID.randomUUID().toString();
            try {
                jdbc.update(
                        "INSERT INTO ma_session_group"
                                + " (tenant_id, workspace_id, group_id, name, name_normalized, color,"
                                + " sort_order, gmt_create, gmt_modified)"
                                + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        tenantId, workspaceId, groupId, normalizedName, nameKey,
                        normalizedColor, nextOrder, now, now);
            } catch (DuplicateKeyException race) {
                throw nameConflict(normalizedName);
            }
            return new SessionGroupRecord(groupId, workspaceId, normalizedName, normalizedColor,
                    nextOrder, now, now);
        });
    }

    @Override
    public SessionGroupRecord updateGroup(String tenantId, String workspaceId, String groupId,
            SessionGroupUpdatePatch patch) {
        if (patch.isEmpty()) {
            throw new ManagedAgentException(400, "invalid_request",
                    "At least one of name, color, or order must be provided.");
        }
        String normalizedName = patch.hasName() ? normalizeGroupName(patch.name()) : null;
        String normalizedColor = patch.hasColor() ? normalizeGroupColor(patch.color()) : null;
        Long normalizedOrder = patch.hasOrder() ? normalizeOrder(patch.order()) : null;
        return inTransaction(() -> {
            List<SessionGroupRecord> rows = jdbc.query(
                    "SELECT group_id, workspace_id, name, color, sort_order, gmt_create, gmt_modified"
                            + " FROM ma_session_group"
                            + " WHERE tenant_id = ? AND workspace_id = ? AND group_id = ? FOR UPDATE",
                    GROUP_MAPPER, tenantId, workspaceId, groupId);
            if (rows.isEmpty()) {
                throw groupNotFound(groupId);
            }
            SessionGroupRecord current = rows.getFirst();
            String nextName = normalizedName != null ? normalizedName : current.name();
            String nextNameKey = groupNameKey(nextName);
            String nextColor = normalizedColor != null ? normalizedColor : current.color();
            long nextOrder = normalizedOrder != null ? normalizedOrder : current.order();
            if (normalizedName != null) {
                Integer conflict = jdbc.queryForObject(
                        "SELECT COUNT(*) FROM ma_session_group"
                                + " WHERE tenant_id = ? AND workspace_id = ? AND name_normalized = ?"
                                + " AND group_id <> ?",
                        Integer.class, tenantId, workspaceId, nextNameKey, groupId);
                if (conflict != null && conflict > 0) {
                    throw nameConflict(nextName);
                }
            }
            long now = dbNow();
            try {
                jdbc.update(
                        "UPDATE ma_session_group"
                                + " SET name = ?, name_normalized = ?, color = ?, sort_order = ?, gmt_modified = ?"
                                + " WHERE tenant_id = ? AND workspace_id = ? AND group_id = ?",
                        nextName, nextNameKey, nextColor, nextOrder, now, tenantId, workspaceId, groupId);
            } catch (DuplicateKeyException race) {
                throw nameConflict(nextName);
            }
            return new SessionGroupRecord(groupId, workspaceId, nextName, nextColor,
                    nextOrder, current.createdAt(), now);
        });
    }

    @Override
    public boolean deleteGroup(String tenantId, String workspaceId, String groupId) {
        if (groupId == null || groupId.isBlank()) {
            return false;
        }
        return Boolean.TRUE.equals(inTransaction(() -> {
            List<String> locked = jdbc.queryForList(
                    "SELECT group_id FROM ma_session_group"
                            + " WHERE tenant_id = ? AND workspace_id = ? AND group_id = ? FOR UPDATE",
                    String.class, tenantId, workspaceId, groupId);
            if (locked.isEmpty()) {
                return false;
            }
            long now = dbNow();
            jdbc.update(
                    "UPDATE ma_session_organization SET group_id = NULL, gmt_modified = ?"
                            + " WHERE tenant_id = ? AND group_id = ?",
                    now, tenantId, groupId);
            jdbc.update(
                    "DELETE FROM ma_session_group WHERE tenant_id = ? AND workspace_id = ? AND group_id = ?",
                    tenantId, workspaceId, groupId);
            return true;
        }));
    }

    @Override
    public Optional<SessionOrganizationRecord> findSessionOrganization(String tenantId, String sessionId) {
        if (tenantId == null || sessionId == null || sessionId.isBlank()) {
            return Optional.empty();
        }
        return jdbc.query(
                "SELECT session_id, workspace_id, is_pinned, pinned_at, group_id, color, gmt_modified"
                        + " FROM ma_session_organization"
                        + " WHERE tenant_id = ? AND session_id = ?",
                ORGANIZATION_MAPPER, tenantId, sessionId).stream().findFirst();
    }

    @Override
    public Map<String, SessionOrganizationRecord> findSessionOrganizations(
            String tenantId, List<String> sessionIds) {
        if (tenantId == null || sessionIds == null || sessionIds.isEmpty()) {
            return Map.of();
        }
        List<String> unique = sessionIds.stream()
                .filter(id -> id != null && !id.isBlank())
                .distinct()
                .toList();
        if (unique.isEmpty()) {
            return Map.of();
        }
        Map<String, SessionOrganizationRecord> result = new LinkedHashMap<>(unique.size());
        for (int from = 0; from < unique.size(); from += SESSION_BATCH) {
            List<String> batch = unique.subList(from, Math.min(unique.size(), from + SESSION_BATCH));
            List<Object> args = new ArrayList<>(batch.size() + 1);
            args.add(tenantId);
            args.addAll(batch);
            jdbc.query(
                    "SELECT session_id, workspace_id, is_pinned, pinned_at, group_id, color, gmt_modified"
                            + " FROM ma_session_organization"
                            + " WHERE tenant_id = ? AND session_id IN ("
                            + AgentStoreRows.placeholders(batch.size()) + ")",
                    rs -> {
                        SessionOrganizationRecord record = ORGANIZATION_MAPPER.mapRow(rs, 0);
                        result.put(record.sessionId(), record);
                    },
                    args.toArray());
        }
        return Map.copyOf(result);
    }

    @Override
    public SessionOrganizationRecord updateSessionOrganization(String tenantId, String sessionId,
            String workspaceId, SessionOrganizationPatch patch) {
        String normalizedColor = patch.hasColor() ? normalizeSessionColor(patch.color()) : null;
        return inTransaction(() -> {
            // Lock any target group row BEFORE ma_session_organization to match
            // deleteGroup's lock order and prevent orphaned group references.
            if (patch.hasGroupId() && patch.groupId() != null) {
                if (workspaceId == null || workspaceId.isBlank()) {
                    throw groupNotFound(patch.groupId());
                }
                List<String> lockedGroup = jdbc.queryForList(
                        "SELECT group_id FROM ma_session_group"
                                + " WHERE tenant_id = ? AND workspace_id = ? AND group_id = ? FOR UPDATE",
                        String.class, tenantId, workspaceId, patch.groupId());
                if (lockedGroup.isEmpty()) {
                    throw groupNotFound(patch.groupId());
                }
            }
            SessionOrganizationRecord existing = lockSessionOrganization(tenantId, sessionId);
            if (patch.isEmpty()) {
                return existing != null
                        ? existing
                        : new SessionOrganizationRecord(sessionId, workspaceId, false, null, null, null, 0L);
            }
            long now = dbNow();
            if (existing != null) {
                return applyUpdate(tenantId, sessionId, workspaceId, existing, patch, normalizedColor, now);
            }
            SessionOrganizationRecord computed = computeNext(sessionId, workspaceId, null, patch, normalizedColor, now);
            try {
                jdbc.update(
                        "INSERT INTO ma_session_organization"
                                + " (tenant_id, session_id, workspace_id, is_pinned, pinned_at,"
                                + " group_id, color, gmt_create, gmt_modified)"
                                + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        tenantId, sessionId, workspaceId, computed.isPinned() ? 1 : 0,
                        computed.pinnedAt(), computed.groupId(), computed.color(), now, now);
                return computed;
            } catch (DuplicateKeyException race) {
                SessionOrganizationRecord raced = lockSessionOrganization(tenantId, sessionId);
                if (raced == null) {
                    throw new ManagedAgentException(409, "session_organization_conflict",
                            "Session organization changed concurrently; retry.");
                }
                return applyUpdate(tenantId, sessionId, workspaceId, raced, patch, normalizedColor, now);
            }
        });
    }

    static void deleteForSession(JdbcTemplate jdbc, String tenantId, String sessionId) {
        jdbc.update(
                "DELETE FROM ma_session_organization WHERE tenant_id = ? AND session_id = ?",
                tenantId, sessionId);
    }

    private SessionOrganizationRecord lockSessionOrganization(String tenantId, String sessionId) {
        List<SessionOrganizationRecord> rows = jdbc.query(
                "SELECT session_id, workspace_id, is_pinned, pinned_at, group_id, color, gmt_modified"
                        + " FROM ma_session_organization"
                        + " WHERE tenant_id = ? AND session_id = ? FOR UPDATE",
                ORGANIZATION_MAPPER, tenantId, sessionId);
        return rows.isEmpty() ? null : rows.getFirst();
    }

    private SessionOrganizationRecord applyUpdate(String tenantId, String sessionId, String workspaceId,
            SessionOrganizationRecord existing, SessionOrganizationPatch patch,
            String normalizedColor, long now) {
        SessionOrganizationRecord next = computeNext(sessionId, workspaceId, existing, patch, normalizedColor, now);
        jdbc.update(
                "UPDATE ma_session_organization"
                        + " SET workspace_id = ?, is_pinned = ?, pinned_at = ?, group_id = ?,"
                        + " color = ?, gmt_modified = ?"
                        + " WHERE tenant_id = ? AND session_id = ?",
                workspaceId, next.isPinned() ? 1 : 0, next.pinnedAt(), next.groupId(),
                next.color(), now, tenantId, sessionId);
        return next;
    }

    private static SessionOrganizationRecord computeNext(String sessionId, String workspaceId,
            SessionOrganizationRecord existing, SessionOrganizationPatch patch,
            String normalizedColor, long now) {
        boolean isPinned = existing != null && existing.isPinned();
        Long pinnedAt = existing == null ? null : existing.pinnedAt();
        String groupId = existing == null ? null : existing.groupId();
        String color = existing == null ? null : existing.color();
        if (patch.hasColor()) {
            color = normalizedColor;
        }
        if (patch.hasGroupId()) {
            groupId = patch.groupId();
        }
        if (patch.hasIsPinned()) {
            if (Boolean.TRUE.equals(patch.isPinned())) {
                isPinned = true;
                pinnedAt = pinnedAt != null ? pinnedAt : now;
            } else {
                isPinned = false;
                pinnedAt = null;
            }
        }
        return new SessionOrganizationRecord(sessionId, workspaceId, isPinned, pinnedAt, groupId, color, now);
    }

    private long dbNow() {
        Long value = jdbc.queryForObject("SELECT " + ManagedSchemaTime.SQL_NOW, Long.class);
        return value == null ? System.currentTimeMillis() : value;
    }

    private <T> T inTransaction(Supplier<T> work) {
        if (transaction == null) {
            return work.get();
        }
        return transaction.execute(status -> work.get());
    }

    public static String normalizeGroupName(String name) {
        if (name == null) {
            throw new ManagedAgentException(400, "invalid_group_name",
                    "`name` must be 1-64 characters and contain no control characters.");
        }
        String trimmed = name.trim();
        if (trimmed.isEmpty() || trimmed.length() > MAX_GROUP_NAME_LENGTH || hasControlCharacter(trimmed)) {
            throw new ManagedAgentException(400, "invalid_group_name",
                    "`name` must be 1-64 characters and contain no control characters.");
        }
        return trimmed;
    }

    public static String normalizeGroupColor(String color) {
        if (color == null) {
            throw new ManagedAgentException(400, "invalid_group_color",
                    "`color` must be a supported preset or a #RRGGBB hex value.");
        }
        String trimmed = color.trim();
        if (COLOR_OPTIONS.contains(trimmed)) {
            return trimmed;
        }
        if (HEX_COLOR.matcher(trimmed).matches()) {
            return trimmed.toLowerCase(Locale.ROOT);
        }
        throw new ManagedAgentException(400, "invalid_group_color",
                "`color` must be a supported preset or a #RRGGBB hex value.");
    }

    public static String normalizeSessionColor(String color) {
        if (color == null) {
            return null;
        }
        if (COLOR_OPTIONS.contains(color)) {
            return color;
        }
        throw new ManagedAgentException(400, "invalid_group_color",
                "`color` must be one of the supported color options.");
    }

    public static long normalizeOrder(Long order) {
        if (order == null || order < MIN_SAFE_ORDER || order > MAX_SAFE_ORDER) {
            throw new ManagedAgentException(400, "invalid_group_order",
                    "`order` must be a safe integer.");
        }
        return order;
    }

    static String groupNameKey(String name) {
        return name.trim().toLowerCase(Locale.ROOT);
    }

    private static boolean hasControlCharacter(String value) {
        return value.codePoints().anyMatch(cp ->
                (cp >= 0x00 && cp <= 0x1F)
                        || (cp >= 0x7F && cp <= 0x9F)
                        || (cp >= 0x200B && cp <= 0x200F)
                        || (cp >= 0x202A && cp <= 0x202E)
                        || (cp >= 0x2066 && cp <= 0x2069)
                        || cp == 0xFEFF);
    }

    private static ManagedAgentException nameConflict(String name) {
        return new ManagedAgentException(409, "group_name_conflict",
                "Group name already exists: " + name);
    }

    private static ManagedAgentException groupNotFound(String groupId) {
        return new ManagedAgentException(404, "group_not_found",
                "Group not found: " + groupId);
    }
}
