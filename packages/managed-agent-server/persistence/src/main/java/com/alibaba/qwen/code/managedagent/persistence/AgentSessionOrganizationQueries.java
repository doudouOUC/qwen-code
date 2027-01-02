package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.contracts.session.SessionQueryStore.OrganizedSessionCursor;
import com.alibaba.qwen.code.managedagent.contracts.session.SessionQueryStore.OrganizedSessionPage;
import com.alibaba.qwen.code.managedagent.contracts.workspace.WorktreeFiles;
import com.alibaba.qwen.code.managedagent.model.StoreModels.SessionPage;
import com.alibaba.qwen.code.managedagent.model.StoreModels.SessionRecord;
import com.alibaba.qwen.code.managedagent.repository.ManagedWorkspaceRegistry;
import org.apache.commons.lang3.StringUtils;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Server-side organized session listing and workspace/group filtering with
 * two-phase keyset pagination to avoid cross-table filesorts on MySQL.
 */
final class AgentSessionOrganizationQueries {
    private static final String SECTION_ALL = "A";
    private static final String SECTION_PINNED = "P";
    private static final String SECTION_UNPINNED = "U";

    private final AgentStoreRows storeRows;
    private final WorktreeFiles worktreeFiles;
    private final JdbcTemplate jdbc;

    AgentSessionOrganizationQueries(AgentStoreRows storeRows,
            WorktreeFiles worktreeFiles,
            JdbcTemplate jdbc) {
        this.storeRows = storeRows;
        this.worktreeFiles = worktreeFiles;
        this.jdbc = jdbc;
    }

    OrganizedSessionPage listOrganizedSessions(String tenantId, String actorId,
            OrganizedSessionCursor cursor, int limit, String archiveState, String titleQuery,
            String workspaceId, String view, String group) {
        if (actorId != null) {
            ManagedWorkspaceRegistry.actorKey(tenantId, actorId);
        }
        if (view == null) {
            QuerySlice slice = querySlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    "", "", null,
                    cursor == null ? null : cursor.createdAt(),
                    cursor == null ? null : cursor.sessionId(),
                    limit + 1);
            boolean hasMore = slice.rows().size() > limit;
            List<SessionRecord> rows = hasMore ? slice.rows().subList(0, limit) : slice.rows();
            OrganizedSessionCursor next = hasMore && !rows.isEmpty()
                    ? new OrganizedSessionCursor(SECTION_ALL, rows.getLast().createdAt(), rows.getLast().sessionId())
                    : null;
            return toPage(rows, hasMore, slice.worktrees(), next);
        }
        String effectiveGroup = StringUtils.isEmpty(group) ? "all" : group;
        if ("pinned".equals(effectiveGroup)) {
            QuerySlice pinned = queryPinnedSlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    "all", cursor == null ? null : cursor.createdAt(),
                    cursor == null ? null : cursor.sessionId(), limit + 1);
            boolean hasMore = pinned.rows().size() > limit;
            List<SessionRecord> rows = hasMore ? pinned.rows().subList(0, limit) : pinned.rows();
            OrganizedSessionCursor next = hasMore && !rows.isEmpty()
                    ? new OrganizedSessionCursor(SECTION_PINNED, rows.getLast().createdAt(), rows.getLast().sessionId())
                    : null;
            return toPage(rows, hasMore, pinned.worktrees(), next);
        }
        if (cursor == null || SECTION_PINNED.equals(cursor.section())) {
            QuerySlice pinned = queryPinnedSlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    effectiveGroup, cursor == null ? null : cursor.createdAt(),
                    cursor == null ? null : cursor.sessionId(), limit + 1);
            if (pinned.rows().size() > limit) {
                List<SessionRecord> rows = pinned.rows().subList(0, limit);
                OrganizedSessionCursor next = new OrganizedSessionCursor(
                        SECTION_PINNED, rows.getLast().createdAt(), rows.getLast().sessionId());
                return toPage(rows, true, pinned.worktrees(), next);
            }
            int remaining = limit - pinned.rows().size();
            QuerySlice unpinned = queryUnpinnedSlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    effectiveGroup, null, null, remaining + 1);
            if (remaining == 0) {
                boolean hasMore = !unpinned.rows().isEmpty();
                OrganizedSessionCursor next = hasMore
                        ? new OrganizedSessionCursor(SECTION_UNPINNED, null, null)
                        : null;
                return toPage(pinned.rows(), hasMore, pinned.worktrees(), next);
            }
            boolean hasMore = unpinned.rows().size() > remaining;
            List<SessionRecord> combined = new ArrayList<>(pinned.rows().size() + Math.min(remaining, unpinned.rows().size()));
            combined.addAll(pinned.rows());
            List<SessionRecord> unpinnedSelected = hasMore
                    ? unpinned.rows().subList(0, remaining)
                    : unpinned.rows();
            combined.addAll(unpinnedSelected);
            Map<String, JdbcSessionWorktreeStore.Row> worktrees = new LinkedHashMap<>(pinned.worktrees());
            worktrees.putAll(unpinned.worktrees());
            OrganizedSessionCursor next = hasMore && !combined.isEmpty()
                    ? new OrganizedSessionCursor(SECTION_UNPINNED, combined.getLast().createdAt(),
                            combined.getLast().sessionId())
                    : null;
            return toPage(combined, hasMore, worktrees, next);
        }
        QuerySlice unpinned = queryUnpinnedSlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                effectiveGroup, cursor.createdAt(), cursor.sessionId(), limit + 1);
        boolean hasMore = unpinned.rows().size() > limit;
        List<SessionRecord> rows = hasMore ? unpinned.rows().subList(0, limit) : unpinned.rows();
        OrganizedSessionCursor next = hasMore && !rows.isEmpty()
                ? new OrganizedSessionCursor(SECTION_UNPINNED, rows.getLast().createdAt(), rows.getLast().sessionId())
                : null;
        return toPage(rows, hasMore, unpinned.worktrees(), next);
    }

    private QuerySlice queryPinnedSlice(String tenantId, String actorId, String archiveState,
            String titleQuery, String workspaceId, String group,
            Long beforeCreatedAt, String beforeSessionId, int fetchLimit) {
        String join = " INNER JOIN ma_session_organization org"
                + " ON org.tenant_id = ma_session.tenant_id AND org.session_id = ma_session.session_id"
                + " AND org.is_pinned = 1";
        if ("all".equals(group)) {
            return querySlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    join, "", null, beforeCreatedAt, beforeSessionId, fetchLimit);
        }
        if ("ungrouped".equals(group)) {
            return querySlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    join, " AND org.group_id IS NULL AND org.color IS NULL", null,
                    beforeCreatedAt, beforeSessionId, fetchLimit);
        }
        return querySlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                join, " AND org.group_id = ? AND org.color IS NULL", group,
                beforeCreatedAt, beforeSessionId, fetchLimit);
    }

    private QuerySlice queryUnpinnedSlice(String tenantId, String actorId, String archiveState,
            String titleQuery, String workspaceId, String group,
            Long beforeCreatedAt, String beforeSessionId, int fetchLimit) {
        if ("all".equals(group)) {
            String join = " LEFT JOIN ma_session_organization org"
                    + " ON org.tenant_id = ma_session.tenant_id AND org.session_id = ma_session.session_id";
            return querySlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    join, " AND (org.is_pinned IS NULL OR org.is_pinned = 0)", null,
                    beforeCreatedAt, beforeSessionId, fetchLimit);
        }
        if ("ungrouped".equals(group)) {
            String join = " LEFT JOIN ma_session_organization org"
                    + " ON org.tenant_id = ma_session.tenant_id AND org.session_id = ma_session.session_id";
            return querySlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                    join, " AND (org.is_pinned IS NULL OR org.is_pinned = 0)"
                            + " AND org.group_id IS NULL AND org.color IS NULL", null,
                    beforeCreatedAt, beforeSessionId, fetchLimit);
        }
        String join = " INNER JOIN ma_session_organization org"
                + " ON org.tenant_id = ma_session.tenant_id AND org.session_id = ma_session.session_id"
                + " AND org.is_pinned = 0";
        return querySlice(tenantId, actorId, archiveState, titleQuery, workspaceId,
                join, " AND org.group_id = ? AND org.color IS NULL", group,
                beforeCreatedAt, beforeSessionId, fetchLimit);
    }

    private QuerySlice querySlice(String tenantId, String actorId, String archiveState,
            String titleQuery, String workspaceId, String orgJoin, String orgWhere, String groupParam,
            Long beforeCreatedAt, String beforeSessionId, int fetchLimit) {
        List<Object> arguments = new ArrayList<>();
        arguments.add(tenantId);
        arguments.add(actorId);
        arguments.add(actorId);
        String privateClause = ExternalPrivateWorkspaceGuard.notHiddenClause(
                jdbc, tenantId, actorId, arguments, "ma_session.workspace_storage_id");
        String archiveClause = switch (archiveState) {
            case "archived" -> " AND ma_session.status = 'ARCHIVED'";
            case "unarchived" -> " AND ma_session.status <> 'ARCHIVED'";
            default -> "";
        };
        String titleClause = "";
        if (!StringUtils.isEmpty(titleQuery)) {
            titleClause = " AND LOCATE(LOWER(?), LOWER(COALESCE(ma_session.title, ''))) > 0";
            arguments.add(titleQuery);
        }
        String workspaceClause = "";
        if (!StringUtils.isEmpty(workspaceId)) {
            workspaceClause = " AND ma_session.workspace_id = ?";
            arguments.add(workspaceId);
        }
        if (groupParam != null) {
            arguments.add(groupParam);
        }
        String cursorClause = "";
        if (beforeCreatedAt != null && beforeSessionId != null) {
            cursorClause = " AND (ma_session.gmt_create < ? OR (ma_session.gmt_create = ?"
                    + " AND ma_session.session_id < ?))";
            arguments.add(beforeCreatedAt);
            arguments.add(beforeCreatedAt);
            arguments.add(beforeSessionId);
        }
        arguments.add(fetchLimit);
        Map<String, JdbcSessionWorktreeStore.Row> worktrees = new LinkedHashMap<>();
        List<SessionRecord> rows = jdbc.query(
                AgentStoreRows.SESSION_LIST_SELECT_FROM
                        + orgJoin
                        + AgentStoreRows.AUTHORIZED_SESSION_WHERE
                        + privateClause
                        + archiveClause
                        + titleClause
                        + workspaceClause
                        + orgWhere
                        + cursorClause
                        + " ORDER BY ma_session.gmt_create DESC, ma_session.session_id DESC"
                        + " LIMIT ?",
                (result, index) -> {
                    SessionRecord session = storeRows.sessionListMapper.mapRow(result, index);
                    if (result.getString("worktree_worktree_id") != null) {
                        worktrees.put(session.sessionId(), JdbcSessionWorktreeStore.readRow(result, "worktree_"));
                    }
                    return session;
                },
                arguments.toArray());
        return new QuerySlice(rows, worktrees);
    }

    private OrganizedSessionPage toPage(List<SessionRecord> rows, boolean hasMore,
            Map<String, JdbcSessionWorktreeStore.Row> worktrees, OrganizedSessionCursor next) {
        List<SessionRecord> copy = List.copyOf(rows);
        var selectedWorktrees = copy.stream()
                .map(row -> worktrees.get(row.sessionId()))
                .filter(Objects::nonNull)
                .toList();
        SessionPage page = new SessionPage(
                copy,
                hasMore,
                JdbcSessionWorktreeStore.descriptors(worktreeFiles, jdbc, selectedWorktrees));
        return new OrganizedSessionPage(page, next);
    }

    private record QuerySlice(List<SessionRecord> rows, Map<String, JdbcSessionWorktreeStore.Row> worktrees) {
    }
}
