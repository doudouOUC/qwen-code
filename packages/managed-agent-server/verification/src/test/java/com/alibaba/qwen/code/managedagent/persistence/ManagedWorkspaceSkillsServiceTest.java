package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.catalog.ManagedSessionResourcesService;
import com.alibaba.qwen.code.managedagent.catalog.ManagedSkillCatalogService;
import com.alibaba.qwen.code.managedagent.config.ManagedAgentProperties;
import com.alibaba.qwen.code.managedagent.contracts.harness.HarnessConnector;
import com.alibaba.qwen.code.managedagent.contracts.session.DisabledSkillsStore;
import com.alibaba.qwen.code.managedagent.contracts.workspace.WorkspaceSelection;
import com.alibaba.qwen.code.managedagent.harness.SdkHarnessRules;
import com.alibaba.qwen.code.managedagent.model.ApiModels.WebShellSkill;
import com.alibaba.qwen.code.managedagent.model.RequestDigests;
import com.alibaba.qwen.code.managedagent.repository.ExtensionPackageRepository;
import com.alibaba.qwen.code.managedagent.repository.WorkspaceSkillDiscovery;
import com.alibaba.qwen.code.managedagent.session.HarnessCoordinator;
import com.alibaba.qwen.code.managedagent.session.ManagedAgentService;
import com.alibaba.qwen.code.runtimebroker.WorkspaceExecutionProfile;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:workspace-skills-service;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "qwen.managed-agent.harness.enabled=false",
        "qwen.managed-agent.workspace-skills-enabled=true"
})
class ManagedWorkspaceSkillsServiceTest {
    @Autowired
    @Qualifier("managedJdbcTemplate")
    private JdbcTemplate jdbc;
    @Autowired
    private ObjectMapper json;
    @Autowired
    private ManagedAgentProperties properties;
    @Autowired
    private ManagedAgentStore store;
    @Autowired
    private JdbcManagedWorkspaceRegistry registry;
    @Autowired
    private JdbcManagedSessionSkills creationSkills;
    @Autowired
    private ManagedSessionResourcesService resources;

    private String tenant;

    @BeforeEach
    void setup() {
        tenant = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO ma_workspace (tenant_id,workspace_id,workspace_generation,storage_id,"
                + "display_name,config_ref,policy_ref,state) VALUES (?,'ws',1,'storage','Workspace',?,?,'ACTIVE')",
                tenant, WorkspaceExecutionProfile.CONFIG_REF, WorkspaceExecutionProfile.POLICY_REF);
        jdbc.update("INSERT INTO ma_workspace_access (tenant_id,workspace_id,actor_id,role) VALUES (?,?,?,?)",
                tenant, "ws", "actor".getBytes(StandardCharsets.UTF_8), "OWNER");
    }

    @Test
    void pinsDiscoveredSkillsIntoImmutableSessionSnapshotAndPreservesIdempotentReplay() {
        var harness = mock(HarnessConnector.class);
        when(harness.supportsSessionSkills()).thenReturn(true);
        when(harness.isWorkspaceFilesAvailable()).thenReturn(true);

        var discovered = new AtomicReference<List<Map<String, Object>>>(List.of(
                Map.of("name", "review", "description", "Review PRs", "body", "Initial body",
                        "base_directory", ".qwen/skills/review"),
                Map.of("name", "internal-only", "description", "Hidden from menu", "body", "Model only",
                        "user_invocable", false)));
        WorkspaceSkillDiscovery discovery = (t, w) -> discovered.get();

        var service = new ManagedAgentService(
                store, new RequestDigests(), mock(HarnessCoordinator.class), harness, registry, new SdkHarnessRules());
        service.configureWorkspaceSkills(properties);
        service.configureWorkspaceSkillDiscovery(discovery);

        var first = service.createWorkspaceSession(
                tenant, "actor", "idem-create-1", "qwen-code", null, null, null,
                List.of(), new WorkspaceSelection("ws", "."));
        assertThat(first.replayed()).isFalse();

        // Snapshot is pinned immutably on creation and surfaced by ManagedSkillCatalogService.
        var pinned = creationSkills.snapshot(tenant, first.sessionId());
        assertThat(pinned).extracting(skill -> skill.get("name"))
                .containsExactly("review", "internal-only");

        var catalog = new ManagedSkillCatalogService(
                service, creationSkills, resources, mock(ExtensionPackageRepository.class),
                mock(DisabledSkillsStore.class), json);
        assertThat(catalog.get(tenant, "actor", first.sessionId()).skills())
                .containsExactly(new WebShellSkill("review", "Review PRs"));

        // Mutating workspace skills on disk does not break idempotent replay or alter the pinned snapshot.
        discovered.set(List.of(
                Map.of("name", "review", "description", "Changed after create", "body", "New body",
                        "base_directory", ".qwen/skills/review")));
        var replay = service.createWorkspaceSession(
                tenant, "actor", "idem-create-1", "qwen-code", null, null, null,
                List.of(), new WorkspaceSelection("ws", "."));
        assertThat(replay.replayed()).isTrue();
        assertThat(replay.sessionId()).isEqualTo(first.sessionId());
        assertThat(creationSkills.snapshot(tenant, first.sessionId()))
                .first()
                .extracting(skill -> skill.get("body"))
                .isEqualTo("Initial body");
    }
}
