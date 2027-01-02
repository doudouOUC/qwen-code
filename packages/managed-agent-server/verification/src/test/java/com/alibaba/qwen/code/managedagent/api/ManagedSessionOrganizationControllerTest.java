package com.alibaba.qwen.code.managedagent.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.commons.codec.digest.DigestUtils;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.autoconfigure.web.servlet.MockMvcPrint;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:managed-session-org-ctrl;MODE=MySQL;"
                + "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "qwen.managed-agent.harness.enabled=false",
        "qwen.managed-agent.dispatch.scan-delay=50ms",
        "qwen.managed-agent.events.poll-interval=50ms",
        "qwen.managed-agent.events.materialize-interval=50ms",
        "qwen.managed-agent.artifacts.projection-interval=86400000"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class ManagedSessionOrganizationControllerTest {
    private static final String WEB_SHELL = "/api/agent/web-shell/v1";
    private static final String TENANT_HEADER = TenantContextFilter.HEADER;

    @Autowired
    private MockMvc mvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ObjectMapper json;

    @Test
    void enforcesAuthorizationAcrossTenantWorkspaceRolesVisibilityAndRemovedWorkspaces() throws Exception {
        String tenant = UUID.randomUUID().toString();
        String otherTenant = UUID.randomUUID().toString();
        var operator = actor(tenant, "actor-op");
        var reader = actor(tenant, "actor-reader");
        var outsider = actor(tenant, "actor-outsider");
        var foreign = actor(otherTenant, "actor-op");

        seedWorkspace(tenant, "ws-shared", "ACTIVE");
        seedWorkspace(tenant, "ws-owner-only", "ACTIVE");
        seedWorkspace(tenant, "ws-removed", "REMOVED");
        grant(tenant, "ws-shared", "actor-op", "OPERATOR");
        grant(tenant, "ws-shared", "actor-reader", "READER");
        grant(tenant, "ws-owner-only", "actor-op", "OPERATOR");
        grant(tenant, "ws-removed", "actor-op", "OPERATOR");

        seedSession(tenant, "s-shared", "ws-shared", "CLOSED", "actor-op", false, 1000L, 2000L);
        seedSession(tenant, "s-owner-other", "ws-owner-only", "CLOSED", "actor-someone-else", true, 1000L, 2000L);
        seedSession(tenant, "s-removed-ws", "ws-removed", "CLOSED", "actor-op", false, 1000L, 2000L);

        // READER can list workspace groups, cannot mutate groups or session organization.
        mvc.perform(post(WEB_SHELL + "/workspaces/session-groups/query")
                        .header(TENANT_HEADER, tenant).principal(reader)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-shared\"}"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.groups").isEmpty());

        mvc.perform(post(WEB_SHELL + "/workspaces/session-groups/create")
                        .header(TENANT_HEADER, tenant).principal(reader)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-shared\",\"name\":\"Denied\",\"color\":\"blue\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("workspace_forbidden"));

        mvc.perform(post(WEB_SHELL + "/sessions/organization/update")
                        .header(TENANT_HEADER, tenant).principal(reader)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-shared\",\"isPinned\":true}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("session_operation_forbidden"));

        // READER sees capabilities.sessionOrganization=false on the session.
        mvc.perform(post(WEB_SHELL + "/sessions/get")
                        .header(TENANT_HEADER, tenant).principal(reader)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-shared\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.capabilities.sessionOrganization").value(false));

        // OPERATOR sees capabilities.sessionOrganization=true on the session.
        mvc.perform(post(WEB_SHELL + "/sessions/get")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-shared\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.capabilities.sessionOrganization").value(true));

        // Outsider without workspace grant gets 404 (no existence disclosure).
        mvc.perform(post(WEB_SHELL + "/workspaces/session-groups/query")
                        .header(TENANT_HEADER, tenant).principal(outsider)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-shared\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("workspace_not_found"));

        mvc.perform(post(WEB_SHELL + "/sessions/organization/update")
                        .header(TENANT_HEADER, tenant).principal(outsider)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-shared\",\"isPinned\":true}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("session_not_found"));

        // Foreign tenant gets 404 on both workspace and session.
        mvc.perform(get("/v1/agents/workspaces/ws-shared/session-groups")
                        .header(TENANT_HEADER, otherTenant).principal(foreign))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("workspace_not_found"));

        mvc.perform(patch("/v1/agents/sessions/s-shared/organization")
                        .header(TENANT_HEADER, otherTenant).principal(foreign)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"isPinned\":true}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("session_not_found"));

        // OWNER_ONLY session created by another actor returns 404 even for workspace OPERATOR.
        mvc.perform(post(WEB_SHELL + "/sessions/organization/update")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-owner-other\",\"isPinned\":true}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("session_not_found"));

        // REMOVED workspace returns 404 for both group endpoints and session organization.
        mvc.perform(post(WEB_SHELL + "/workspaces/session-groups/query")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-removed\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("workspace_not_found"));

        mvc.perform(post(WEB_SHELL + "/sessions/organization/update")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-removed-ws\",\"isPinned\":true}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("session_not_found"));

        // REMOVED workspace session advertises sessionOrganization=false on both WebShell and Public surfaces.
        mvc.perform(post(WEB_SHELL + "/sessions/get")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-removed-ws\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.capabilities.sessionOrganization").value(false));

        mvc.perform(get("/v1/agents/sessions/s-removed-ws")
                        .header(TENANT_HEADER, tenant).principal(operator))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.capabilities.session_organization").value(false));
    }

    @Test
    void worksDuringActiveTurnAndArchivedStateAndKeepsPinnedOlderThanPageOneVisible() throws Exception {
        String tenant = UUID.randomUUID().toString();
        var operator = actor(tenant, "actor-op");
        seedWorkspace(tenant, "ws-main", "ACTIVE");
        grant(tenant, "ws-main", "actor-op", "OPERATOR");

        // Create a group via WebShell RPC.
        String groupResp = mvc.perform(post(WEB_SHELL + "/workspaces/session-groups/create")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-main\",\"name\":\"Incidents\",\"color\":\"red\"}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String groupId = json.readTree(groupResp).at("/group/id").asText();

        // Seed 4 sessions: oldest is ACTIVE with a RUNNING turn; 2 newer CLOSED; 1 ARCHIVED.
        seedSession(tenant, "s-oldest-running", "ws-main", "ACTIVE", "actor-op", false, 1000L, 1000L);
        jdbc.update("INSERT INTO ma_turn (tenant_id, session_id, turn_id, prompt_id, input_json,"
                        + " payload_digest, status, gmt_create, gmt_modified)"
                        + " VALUES (?, 's-oldest-running', 'turn-live', 'prompt-live', '[]',"
                        + " 'sha256:0000000000000000000000000000000000000000000000000000000000000000',"
                        + " 'RUNNING', 1000, 1000)",
                tenant);
        seedSession(tenant, "s-new-1", "ws-main", "CLOSED", "actor-op", false, 2000L, 2000L);
        seedSession(tenant, "s-new-2", "ws-main", "CLOSED", "actor-op", false, 3000L, 3000L);
        seedSession(tenant, "s-archived", "ws-main", "ARCHIVED", "actor-op", false, 4000L, 4000L);

        // Pin & group the oldest session while its turn is RUNNING and harness is disabled (no runtime start!).
        mvc.perform(post(WEB_SHELL + "/sessions/organization/update")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-oldest-running\",\"isPinned\":true,\"groupId\":\"" + groupId + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.isPinned").value(true))
                .andExpect(jsonPath("$.groupId").value(groupId));

        // Archived sessions can also be organized and keep their organization state.
        mvc.perform(patch("/v1/agents/sessions/s-archived/organization")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"isPinned\":true,\"color\":\"purple\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.isPinned").value(true))
                .andExpect(jsonPath("$.color").value("purple"));

        // Default time-sorted page (limit=2) does NOT change order: s-new-2, s-new-1 appear first; s-oldest-running is page 2.
        String defaultPage1 = mvc.perform(post(WEB_SHELL + "/sessions/query")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-main\",\"archiveState\":\"unarchived\",\"limit\":2}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode defaultItems = json.readTree(defaultPage1).path("data");
        assertThat(defaultItems).hasSize(2);
        assertThat(defaultItems.get(0).path("sessionId").asText()).isEqualTo("s-new-2");
        assertThat(defaultItems.get(1).path("sessionId").asText()).isEqualTo("s-new-1");

        // Organized pinned query surfaces s-oldest-running even though it is older than page 1!
        mvc.perform(post(WEB_SHELL + "/sessions/query")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-main\",\"archiveState\":\"unarchived\","
                                + "\"view\":\"organized\",\"group\":\"pinned\",\"limit\":1}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].sessionId").value("s-oldest-running"))
                .andExpect(jsonPath("$.data[0].isPinned").value(true))
                .andExpect(jsonPath("$.data[0].groupId").value(groupId));

        // Paginate view=organized across all 3 non-archived sessions with limit=1 (P -> U:START -> U).
        List<String> organizedIds = new ArrayList<>();
        String cursor = null;
        do {
            String body = cursor == null
                    ? "{\"workspaceId\":\"ws-main\",\"archiveState\":\"unarchived\","
                            + "\"view\":\"organized\",\"group\":\"all\",\"limit\":1}"
                    : "{\"workspaceId\":\"ws-main\",\"archiveState\":\"unarchived\","
                            + "\"view\":\"organized\",\"group\":\"all\",\"limit\":1,\"cursor\":\""
                            + cursor + "\"}";
            String resp = mvc.perform(post(WEB_SHELL + "/sessions/query")
                            .header(TENANT_HEADER, tenant).principal(operator)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            JsonNode root = json.readTree(resp);
            for (JsonNode item : root.path("data")) {
                organizedIds.add(item.path("sessionId").asText());
            }
            cursor = root.path("hasMore").asBoolean() ? root.path("nextCursor").asText() : null;
        } while (cursor != null);
        assertThat(organizedIds).containsExactly("s-oldest-running", "s-new-2", "s-new-1");

        // Archived query retains organization state on s-archived.
        mvc.perform(post(WEB_SHELL + "/sessions/query")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"workspaceId\":\"ws-main\",\"archiveState\":\"archived\",\"view\":\"organized\",\"group\":\"pinned\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].sessionId").value("s-archived"))
                .andExpect(jsonPath("$.data[0].isPinned").value(true))
                .andExpect(jsonPath("$.data[0].color").value("purple"));

        // Invalid view/group parameters return exact error codes; unauthorized group filter returns 404 group_not_found.
        mvc.perform(get("/v1/agents/sessions")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .param("view", "bogus"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("invalid_session_view"));

        mvc.perform(get("/v1/agents/sessions")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .param("group", "pinned"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("invalid_session_group_filter"));

        mvc.perform(post(WEB_SHELL + "/sessions/query")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"view\":\"organized\",\"group\":\"grp_unknown\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("group_not_found"));

        // Deleting the group clears groupId while keeping isPinned=true on s-oldest-running.
        mvc.perform(delete("/v1/agents/workspaces/ws-main/session-groups/" + groupId)
                        .header(TENANT_HEADER, tenant).principal(operator))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.deleted").value(true));

        mvc.perform(post(WEB_SHELL + "/sessions/get")
                        .header(TENANT_HEADER, tenant).principal(operator)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sessionId\":\"s-oldest-running\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.isPinned").value(true))
                .andExpect(jsonPath("$.groupId").doesNotExist());

        // gmt_modified of s-oldest-running remained 1000 throughout all organization mutations.
        Long modified = jdbc.queryForObject(
                "SELECT gmt_modified FROM ma_session WHERE tenant_id = ? AND session_id = 's-oldest-running'",
                Long.class, tenant);
        assertThat(modified).isEqualTo(1000L);
    }

    private void seedWorkspace(String tenantId, String workspaceId, String state) {
        jdbc.update("INSERT INTO ma_workspace (tenant_id, workspace_id, display_name, workspace_generation,"
                        + " storage_id, config_ref, policy_ref, state)"
                        + " VALUES (?, ?, ?, 1, 'st', 'cfg', 'pol', ?)",
                tenantId, workspaceId, workspaceId, state);
    }

    private void grant(String tenantId, String workspaceId, String actorId, String role) {
        jdbc.update("INSERT INTO ma_workspace_access (tenant_id, workspace_id, actor_id, role)"
                        + " VALUES (?, ?, ?, ?)",
                tenantId, workspaceId, actorId.getBytes(StandardCharsets.UTF_8), role);
    }

    private void seedSession(String tenantId, String sessionId, String workspaceId, String status,
            String creatorActorId, boolean ownerOnly, long createdAt, long updatedAt) {
        jdbc.update("INSERT INTO ma_session (tenant_id, session_id, agent_id, status, gmt_create, gmt_modified,"
                        + " workspace_id, workspace_generation, workspace_storage_id, cwd_relative,"
                        + " context_config_ref, context_revision, workspace_config_ref, workspace_policy_ref,"
                        + " tool_profile, creator_actor_key, owner_only, owner_actor_key)"
                        + " VALUES (?, ?, 'qwen-code', ?, ?, ?, ?, 1, 'st', '.', ?, 1, 'cfg', 'pol', 'std', ?, ?, ?)",
                tenantId, sessionId, status, createdAt, updatedAt, workspaceId,
                "sha256:" + DigestUtils.sha256Hex("cfg\u0000pol".getBytes(StandardCharsets.UTF_8)),
                creatorActorId, ownerOnly ? 1 : 0, ownerOnly ? creatorActorId : null);
        jdbc.update("INSERT INTO ma_event_stream (tenant_id, session_id, stream_kind, stream_id, gmt_modified)"
                        + " VALUES (?, ?, 'SESSION', '', ?)",
                tenantId, sessionId, updatedAt);
    }

    private static AuthenticatedTenantActor actor(String tenantId, String actorId) {
        return new AuthenticatedTenantActor() {
            @Override
            public String tenantId() {
                return tenantId;
            }

            @Override
            public String actorId() {
                return actorId;
            }

            @Override
            public String getName() {
                return actorId;
            }
        };
    }
}
