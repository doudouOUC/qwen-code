package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.contracts.session.SessionQueryStore.OrganizedSessionCursor;
import com.alibaba.qwen.code.managedagent.contracts.session.SessionQueryStore.OrganizedSessionPage;
import com.alibaba.qwen.code.managedagent.exception.ManagedAgentException;
import com.alibaba.qwen.code.managedagent.model.StoreModels.SessionRecord;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionGroupRecord;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionGroupUpdatePatch;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionOrganizationPatch;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionOrganizationRecord;
import com.alibaba.qwen.code.runtimebroker.managedschema.ManagedSchema;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import javax.sql.DataSource;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ManagedSessionOrganizationStoreTest {
    private ManagedSchemaJdbcTemplate jdbc;
    private JdbcManagedSessionOrganizationStore store;
    private AgentSessionOrganizationQueries queries;

    protected DataSource dataSource() {
        var source = new DriverManagerDataSource("jdbc:h2:mem:session-org-" + UUID.randomUUID()
                + ";MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE", "sa", "");
        ManagedSchema.initialize(source);
        return source;
    }

    @BeforeEach
    void setUp() {
        jdbc = new ManagedSchemaJdbcTemplate(dataSource());
        store = new JdbcManagedSessionOrganizationStore(jdbc, null);
        queries = new AgentSessionOrganizationQueries(new AgentStoreRows(null, jdbc, new ObjectMapper()), null, jdbc);
    }

    @Test
    void workspaceGroupCrudEnforcesOrderingUniquenessValidationAndLimit() {
        seedWorkspace("tenant-a", "ws-1");
        seedWorkspace("tenant-a", "ws-2");

        SessionGroupRecord first = store.createGroup("tenant-a", "ws-1", "  Backend  ", "blue");
        SessionGroupRecord second = store.createGroup("tenant-a", "ws-1", "Frontend", "#AABBCC");

        assertThat(first.id()).isNotBlank();
        assertThat(UUID.fromString(first.id())).isNotNull();
        assertThat(first.name()).isEqualTo("Backend");
        assertThat(first.color()).isEqualTo("blue");
        assertThat(first.order()).isEqualTo(0L);
        assertThat(second.color()).isEqualTo("#aabbcc");
        assertThat(second.order()).isEqualTo(1L);

        // Case-insensitive conflict in same workspace.
        assertThatThrownBy(() -> store.createGroup("tenant-a", "ws-1", "backend", "green"))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(error -> {
                    var ex = (ManagedAgentException) error;
                    assertThat(ex.getStatus()).isEqualTo(409);
                    assertThat(ex.getCode()).isEqualTo("group_name_conflict");
                });

        // Same name in a different workspace is allowed.
        SessionGroupRecord otherWorkspaceGroup = store.createGroup("tenant-a", "ws-2", "Backend", "red");
        assertThat(otherWorkspaceGroup.workspaceId()).isEqualTo("ws-2");

        // Update order and name; list ordering respects (order ASC, name ASC, group_id ASC).
        SessionGroupRecord updatedSecond = store.updateGroup("tenant-a", "ws-1", second.id(),
                new SessionGroupUpdatePatch(true, "Alpha", true, "purple", true, -5L));
        assertThat(updatedSecond.name()).isEqualTo("Alpha");
        assertThat(updatedSecond.color()).isEqualTo("purple");
        assertThat(updatedSecond.order()).isEqualTo(-5L);
        assertThat(store.listGroups("tenant-a", "ws-1"))
                .extracting(SessionGroupRecord::id)
                .containsExactly(second.id(), first.id());

        // Validation errors.
        assertThatThrownBy(() -> store.createGroup("tenant-a", "ws-1", "   ", "blue"))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(e -> assertThat(((ManagedAgentException) e).getCode()).isEqualTo("invalid_group_name"));
        assertThatThrownBy(() -> store.createGroup("tenant-a", "ws-1", "x".repeat(65), "blue"))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(e -> assertThat(((ManagedAgentException) e).getCode()).isEqualTo("invalid_group_name"));
        assertThatThrownBy(() -> store.createGroup("tenant-a", "ws-1", "BadColor", "magenta"))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(e -> assertThat(((ManagedAgentException) e).getCode()).isEqualTo("invalid_group_color"));
        assertThatThrownBy(() -> store.updateGroup("tenant-a", "ws-1", first.id(),
                new SessionGroupUpdatePatch(false, null, false, null, false, null)))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(e -> assertThat(((ManagedAgentException) e).getCode()).isEqualTo("invalid_request"));

        // Delete removes group and returns false on repeat delete.
        assertThat(store.deleteGroup("tenant-a", "ws-1", first.id())).isTrue();
        assertThat(store.listGroups("tenant-a", "ws-1"))
                .extracting(SessionGroupRecord::id)
                .containsExactly(second.id());
        assertThat(store.deleteGroup("tenant-a", "ws-1", first.id())).isFalse();
    }

    @Test
    void enforcesMaxWorkspaceGroupLimit() {
        seedWorkspace("tenant-a", "ws-cap");
        for (int i = 0; i < ManagedSessionOrganizationStore.MAX_GROUPS_PER_WORKSPACE; i++) {
            store.createGroup("tenant-a", "ws-cap", "Group " + i, "blue");
        }
        assertThatThrownBy(() -> store.createGroup("tenant-a", "ws-cap", "Overflow", "red"))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(error -> {
                    var ex = (ManagedAgentException) error;
                    assertThat(ex.getStatus()).isEqualTo(400);
                    assertThat(ex.getCode()).isEqualTo("group_limit_reached");
                });
    }

    @Test
    void sessionOrganizationPreservesPinnedAtGroupDeleteClearsOnlyGroupIdAndLeavesSessionModifiedUntouched() {
        seedWorkspace("tenant-a", "ws-1");
        seedWorkspace("tenant-a", "ws-2");
        seedSession("tenant-a", "s-1", "ws-1", 10_000L, 20_000L);
        seedSession("tenant-a", "s-unbound", null, 10_000L, 20_000L);

        SessionGroupRecord ws1Group = store.createGroup("tenant-a", "ws-1", "Release", "orange");
        SessionGroupRecord ws2Group = store.createGroup("tenant-a", "ws-2", "Other", "green");

        // Empty session organization patch fails with 400 invalid_request instead of synthesizing epoch updatedAt.
        assertThatThrownBy(() -> store.updateSessionOrganization("tenant-a", "s-1", "ws-1",
                new SessionOrganizationPatch(false, null, false, null, false, null)))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(e -> {
                    var ex = (ManagedAgentException) e;
                    assertThat(ex.getStatus()).isEqualTo(400);
                    assertThat(ex.getCode()).isEqualTo("invalid_request");
                });

        // Pin and assign group.
        SessionOrganizationRecord pinned = store.updateSessionOrganization("tenant-a", "s-1", "ws-1",
                new SessionOrganizationPatch(true, true, true, ws1Group.id(), true, "red"));
        assertThat(pinned.isPinned()).isTrue();
        assertThat(pinned.pinnedAt()).isNotNull();
        assertThat(pinned.groupId()).isEqualTo(ws1Group.id());
        assertThat(pinned.color()).isEqualTo("red");

        // Repeated isPinned=true preserves original pinnedAt; omitted fields remain unchanged.
        long originalPinnedAt = pinned.pinnedAt();
        SessionOrganizationRecord repinned = store.updateSessionOrganization("tenant-a", "s-1", "ws-1",
                new SessionOrganizationPatch(true, true, false, null, false, null));
        assertThat(repinned.pinnedAt()).isEqualTo(originalPinnedAt);
        assertThat(repinned.groupId()).isEqualTo(ws1Group.id());
        assertThat(repinned.color()).isEqualTo("red");

        // Cross-workspace group assignment fails with 404 group_not_found.
        assertThatThrownBy(() -> store.updateSessionOrganization("tenant-a", "s-1", "ws-1",
                new SessionOrganizationPatch(false, null, true, ws2Group.id(), false, null)))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(e -> {
                    var ex = (ManagedAgentException) e;
                    assertThat(ex.getStatus()).isEqualTo(404);
                    assertThat(ex.getCode()).isEqualTo("group_not_found");
                });

        // Deleting a group clears groupId on referencing sessions while preserving isPinned, pinnedAt, and color.
        assertThat(store.deleteGroup("tenant-a", "ws-1", ws1Group.id())).isTrue();
        Map<String, SessionOrganizationRecord> afterDelete =
                store.findSessionOrganizations("tenant-a", List.of("s-1"));
        SessionOrganizationRecord afterGroupDelete = afterDelete.get("s-1");
        assertThat(afterGroupDelete).isNotNull();
        assertThat(afterGroupDelete.isPinned()).isTrue();
        assertThat(afterGroupDelete.pinnedAt()).isEqualTo(originalPinnedAt);
        assertThat(afterGroupDelete.groupId()).isNull();
        assertThat(afterGroupDelete.color()).isEqualTo("red");

        // Unbound session allows pin + color, rejects non-null groupId.
        SessionOrganizationRecord unbound = store.updateSessionOrganization("tenant-a", "s-unbound", null,
                new SessionOrganizationPatch(true, true, false, null, true, "yellow"));
        assertThat(unbound.isPinned()).isTrue();
        assertThat(unbound.color()).isEqualTo("yellow");
        assertThatThrownBy(() -> store.updateSessionOrganization("tenant-a", "s-unbound", null,
                new SessionOrganizationPatch(false, null, true, ws2Group.id(), false, null)))
                .isInstanceOf(ManagedAgentException.class)
                .satisfies(e -> {
                    var ex = (ManagedAgentException) e;
                    assertThat(ex.getStatus()).isEqualTo(404);
                    assertThat(ex.getCode()).isEqualTo("group_not_found");
                });

        // Clearing all fields persists the cleared state with an updated timestamp so clients can reconcile stale polls.
        SessionOrganizationRecord cleared = store.updateSessionOrganization("tenant-a", "s-1", "ws-1",
                new SessionOrganizationPatch(true, false, false, null, true, null));
        assertThat(cleared.isPinned()).isFalse();
        assertThat(cleared.pinnedAt()).isNull();
        assertThat(cleared.color()).isNull();
        SessionOrganizationRecord persistedCleared =
                store.findSessionOrganizations("tenant-a", List.of("s-1")).get("s-1");
        assertThat(persistedCleared).isNotNull();
        assertThat(persistedCleared.isPinned()).isFalse();
        assertThat(persistedCleared.pinnedAt()).isNull();
        assertThat(persistedCleared.groupId()).isNull();
        assertThat(persistedCleared.color()).isNull();

        // ma_session.gmt_modified must never be modified by organization mutations.
        Long sessionModified = jdbc.queryForObject(
                "SELECT gmt_modified FROM ma_session WHERE tenant_id = 'tenant-a' AND session_id = 's-1'",
                Long.class);
        assertThat(sessionModified).isEqualTo(20_000L);

        // Synchronous delete cleanup removes ma_session_organization rows.
        JdbcManagedSessionOrganizationStore.deleteForSession(jdbc, "tenant-a", "s-unbound");
        assertThat(store.findSessionOrganizations("tenant-a", List.of("s-unbound"))).isEmpty();
    }

    @Test
    void organizedTwoPhaseKeysetPaginationOrdersPinnedFirstAcrossPagesAndFiltersGroups() {
        seedWorkspace("tenant-a", "ws-1");
        seedWorkspace("tenant-a", "ws-2");
        SessionGroupRecord groupA = store.createGroup("tenant-a", "ws-1", "Group A", "blue");

        // Older sessions pinned; newer sessions unpinned.
        seedSession("tenant-a", "s-old-pin", "ws-1", 1_000L, 1_000L);
        seedSession("tenant-a", "s-mid-pin", "ws-1", 2_000L, 2_000L);
        seedSession("tenant-a", "s-unpinned-1", "ws-1", 3_000L, 3_000L);
        seedSession("tenant-a", "s-unpinned-2", "ws-1", 4_000L, 4_000L);
        seedSession("tenant-a", "s-colored-unpinned", "ws-1", 5_000L, 5_000L);
        seedSession("tenant-a", "s-other-ws", "ws-2", 6_000L, 6_000L);

        jdbc.update("INSERT INTO ma_session_organization"
                        + " (tenant_id, session_id, workspace_id, is_pinned, pinned_at, group_id, color,"
                        + " gmt_create, gmt_modified)"
                        + " VALUES ('tenant-a', 's-old-pin', 'ws-1', 1, 9000, ?, NULL, 9000, 9000)",
                groupA.id());
        jdbc.update("INSERT INTO ma_session_organization"
                + " (tenant_id, session_id, workspace_id, is_pinned, pinned_at, group_id, color,"
                + " gmt_create, gmt_modified)"
                + " VALUES ('tenant-a', 's-mid-pin', 'ws-1', 1, 8000, NULL, NULL, 8000, 8000)");
        jdbc.update("INSERT INTO ma_session_organization"
                + " (tenant_id, session_id, workspace_id, is_pinned, pinned_at, group_id, color,"
                + " gmt_create, gmt_modified)"
                + " VALUES ('tenant-a', 's-colored-unpinned', 'ws-1', 0, NULL, NULL, 'green', 7000, 7000)");
        jdbc.update("INSERT INTO ma_session_organization"
                        + " (tenant_id, session_id, workspace_id, is_pinned, pinned_at, group_id, color,"
                        + " gmt_create, gmt_modified)"
                        + " VALUES ('tenant-a', 's-unpinned-1', 'ws-1', 0, NULL, ?, NULL, 7000, 7000)",
                groupA.id());

        // Paginate ws-1 view=organized, group=all with limit=2 (exact phase boundary U:START after 2 pinned rows!).
        List<String> allIds = collectOrganized("tenant-a", "ws-1", "all", 2);
        assertThat(allIds).containsExactly(
                "s-mid-pin",
                "s-old-pin",
                "s-colored-unpinned",
                "s-unpinned-2",
                "s-unpinned-1");

        // Paginate with limit=1 (exercises P cursor -> U:START -> U cursor).
        assertThat(collectOrganized("tenant-a", "ws-1", "all", 1)).isEqualTo(allIds);

        // Paginate with limit=3 (exercises combined P + U in a single page, then U cursor).
        assertThat(collectOrganized("tenant-a", "ws-1", "all", 3)).isEqualTo(allIds);

        // group=pinned returns only pinned rows.
        assertThat(collectOrganized("tenant-a", "ws-1", "pinned", 1))
                .containsExactly("s-mid-pin", "s-old-pin");

        // group=ungrouped requires group_id IS NULL AND color IS NULL, still pinned before unpinned.
        assertThat(collectOrganized("tenant-a", "ws-1", "ungrouped", 2))
                .containsExactly("s-mid-pin", "s-unpinned-2");

        // group=<groupId> requires group_id = ? AND color IS NULL, still pinned before unpinned.
        assertThat(collectOrganized("tenant-a", "ws-1", groupA.id(), 1))
                .containsExactly("s-old-pin", "s-unpinned-1");

        // workspaceId filter isolates ws-2 from ws-1.
        assertThat(collectOrganized("tenant-a", "ws-2", "all", 10))
                .containsExactly("s-other-ws");
    }

    private List<String> collectOrganized(String tenantId, String workspaceId, String groupFilter, int limit) {
        List<String> collected = new ArrayList<>();
        OrganizedSessionCursor cursor = null;
        int guard = 0;
        do {
            OrganizedSessionPage result = queries.listOrganizedSessions(
                    tenantId, "actor-a", cursor, limit, "unarchived", null, workspaceId, "organized", groupFilter);
            for (SessionRecord session : result.page().sessions()) {
                collected.add(session.sessionId());
            }
            cursor = result.page().hasMore() ? result.nextCursor() : null;
            guard++;
            assertThat(guard).isLessThan(20);
        } while (cursor != null);
        return collected;
    }

    private void seedWorkspace(String tenantId, String workspaceId) {
        jdbc.update("INSERT INTO ma_workspace (tenant_id, workspace_id, display_name, workspace_generation,"
                        + " storage_id, config_ref, policy_ref, state)"
                        + " VALUES (?, ?, ?, 1, 'st', 'cfg', 'pol', 'ACTIVE')",
                tenantId, workspaceId, workspaceId);
        jdbc.update("INSERT INTO ma_workspace_access (tenant_id, workspace_id, actor_id, role)"
                        + " VALUES (?, ?, ?, 'OPERATOR')",
                tenantId, workspaceId, "actor-a".getBytes(StandardCharsets.UTF_8));
    }

    private void seedSession(String tenantId, String sessionId, String workspaceId, long createdAt, long updatedAt) {
        if (workspaceId == null) {
            jdbc.update("INSERT INTO ma_session (tenant_id, session_id, agent_id, status, gmt_create, gmt_modified)"
                            + " VALUES (?, ?, 'qwen-code', 'CLOSED', ?, ?)",
                    tenantId, sessionId, createdAt, updatedAt);
            return;
        }
        jdbc.update("INSERT INTO ma_session (tenant_id, session_id, agent_id, status, gmt_create, gmt_modified,"
                        + " workspace_id, workspace_generation, workspace_storage_id, cwd_relative,"
                        + " context_config_ref, context_revision, workspace_config_ref, workspace_policy_ref,"
                        + " tool_profile)"
                        + " VALUES (?, ?, 'qwen-code', 'CLOSED', ?, ?, ?, 1, 'st', '.', ?, 1, 'cfg', 'pol', 'std')",
                tenantId, sessionId, createdAt, updatedAt, workspaceId,
                JdbcManagedWorkspaceRegistry.descriptorRef("cfg", "pol"));
    }
}
