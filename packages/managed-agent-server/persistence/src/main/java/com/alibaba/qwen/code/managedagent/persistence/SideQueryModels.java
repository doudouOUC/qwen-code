package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.contracts.sidequery.ManagedSideQueryModels;
import com.alibaba.qwen.code.managedagent.contracts.sidequery.ManagedSideQueryModels.FrozenInput;
import com.alibaba.qwen.code.managedagent.contracts.sidequery.ManagedSideQueryModels.Pair;
import com.alibaba.qwen.code.managedagent.contracts.sidequery.ManagedSideQueryModels.Query;
import com.alibaba.qwen.code.managedagent.exception.ManagedAgentException;
import com.alibaba.qwen.code.managedagent.model.StoreModels.SessionRecord;
import com.alibaba.qwen.code.managedagent.model.StoreModels.TurnModelSelection;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.commons.lang3.StringUtils;
import org.springframework.jdbc.core.JdbcTemplate;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Resolves explicit or catalog/default model identity for side-queries without
 * adding schema columns: catalog/default Sessions receive a deterministic
 * {@code sha256:} digest over their actor-validated, catalog-refreshed selection
 * so recap reuse stays scoped to the active model and invalidates on model or
 * catalog changes.
 */
final class SideQueryModels {
    static final String RESOLUTION_EXPLICIT = "explicit";
    static final String RESOLUTION_CATALOG = "catalog";

    private SideQueryModels() {}

    record ResolvedModel(String digest, String resolution, Map<String, Object> selection) {}

    static boolean available(String tenant, String actor, String session, SessionRecord visible,
            ManagedSessionModelConfigs models, AgentSessionQueries sessionQueries, JdbcTemplate jdbc,
            boolean catalogModelsEnabled, ObjectMapper json) {
        if (models.digest(tenant, session) != null) {
            return true;
        }
        if (!catalogModelsEnabled) {
            return false;
        }
        try {
            return resolve(tenant, actor, session, visible, models, sessionQueries, jdbc, true, json) != null;
        } catch (ManagedAgentException unavailable) {
            if ("model_unavailable".equals(unavailable.getCode())) {
                return false;
            }
            throw unavailable;
        }
    }

    static String requireDigest(String tenant, String actor, String session, SessionRecord visible,
            ManagedSessionModelConfigs models, AgentSessionQueries sessionQueries, JdbcTemplate jdbc,
            boolean catalogModelsEnabled, ObjectMapper json) {
        ResolvedModel resolved = resolve(tenant, actor, session, visible, models, sessionQueries, jdbc,
                catalogModelsEnabled, json);
        if (resolved == null) {
            throw ManagedSideQueryStore.error(409, "explicit_model_config_required");
        }
        return resolved.digest();
    }

    static FrozenInput frozenInput(String tenant, String actor, String session, SessionRecord visible, String workspace,
            Query query, List<Pair> history, String expectedDigest, String inputId, String inputDigest,
            ManagedSessionModelConfigs models, AgentSessionQueries sessionQueries, JdbcTemplate jdbc,
            boolean catalogModelsEnabled, ObjectMapper json) {
        ResolvedModel resolved = resolveFrozen(tenant, actor, session, visible, expectedDigest, models,
                sessionQueries, jdbc, catalogModelsEnabled, json);
        return new FrozenInput(query.queryId(), tenant, session, workspace, query.kind(), query.question(),
                query.source(), history, ManagedSideQueryModels.PROCESSING_VERSION, expectedDigest,
                query.deadlineAt(), inputId, inputDigest, resolved.resolution(), resolved.selection());
    }

    static ResolvedModel resolve(String tenant, String actor, String session, SessionRecord visible,
            ManagedSessionModelConfigs models, AgentSessionQueries sessionQueries, JdbcTemplate jdbc,
            boolean catalogModelsEnabled, ObjectMapper json) {
        String explicit = models.digest(tenant, session);
        if (explicit != null) {
            return new ResolvedModel(explicit, RESOLUTION_EXPLICIT, null);
        }
        if (!catalogModelsEnabled) {
            return null;
        }
        ManagedModelCatalogStore catalog = models.catalogStore();
        TurnModelSelection selection = catalog != null
                ? catalog.validateSessionSelectionForReadOnlyWork(tenant, actor, session)
                : sessionQueries.findSessionModelSnapshot(tenant, session);
        Map<String, Object> wireSelection = selection != null
                ? ManagedSessionModelConfigs.selectionPayload(selection)
                : definitionModelSelection(jdbc, tenant, visible, json);
        String digest = catalogDigest(visible, wireSelection, json);
        return new ResolvedModel(digest, RESOLUTION_CATALOG, wireSelection);
    }

    static ResolvedModel resolveFrozen(String tenant, String actor, String session, SessionRecord visible,
            String expectedDigest, ManagedSessionModelConfigs models, AgentSessionQueries sessionQueries,
            JdbcTemplate jdbc, boolean catalogModelsEnabled, ObjectMapper json) {
        String explicit = models.digest(tenant, session);
        if (explicit != null) {
            if (!explicit.equals(expectedDigest)) {
                throw ManagedSideQueryStore.error(409, "model_config_unavailable");
            }
            return new ResolvedModel(explicit, RESOLUTION_EXPLICIT, null);
        }
        if (!catalogModelsEnabled) {
            throw ManagedSideQueryStore.error(409, "model_config_unavailable");
        }
        ResolvedModel current;
        try {
            current = resolve(tenant, actor, session, visible, models, sessionQueries, jdbc, true, json);
        } catch (ManagedAgentException unavailable) {
            if ("model_unavailable".equals(unavailable.getCode())) {
                throw ManagedSideQueryStore.error(409, "model_config_unavailable");
            }
            throw unavailable;
        }
        if (current == null || !expectedDigest.equals(current.digest())) {
            throw ManagedSideQueryStore.error(409, "model_config_unavailable");
        }
        return current;
    }

    private static Map<String, Object> definitionModelSelection(JdbcTemplate jdbc, String tenant,
            SessionRecord visible, ObjectMapper json) {
        if (visible == null || StringUtils.isBlank(visible.agentDefinitionDigest())
                || StringUtils.isBlank(visible.agentId())) {
            return null;
        }
        var rows = jdbc.queryForList("SELECT definition_json FROM ma_agent_definition"
                        + " WHERE tenant_id=? AND agent_id=? AND digest=? ORDER BY revision DESC LIMIT 1",
                String.class, tenant, visible.agentId(), visible.agentDefinitionDigest());
        if (rows.isEmpty() || StringUtils.isBlank(rows.getFirst())) {
            return null;
        }
        try {
            JsonNode root = json.readTree(rows.getFirst());
            JsonNode modelNode = root.path("model");
            String modelId = modelNode.isTextual()
                    ? modelNode.asText()
                    : modelNode.path("id").asText(null);
            if (StringUtils.isBlank(modelId)) {
                return null;
            }
            return ManagedSessionModelConfigs.selectionPayload(modelId.trim(), 1L, null);
        } catch (IOException ignored) {
            return null;
        }
    }

    private static String catalogDigest(SessionRecord visible, Map<String, Object> wireSelection,
            ObjectMapper json) {
        Map<String, Object> canonical = new LinkedHashMap<>();
        canonical.put("resolution", RESOLUTION_CATALOG);
        canonical.put("agentId", visible == null ? null : visible.agentId());
        canonical.put("agentDefinitionDigest", visible == null ? null : visible.agentDefinitionDigest());
        canonical.put("modelSelection", wireSelection);
        try {
            return "sha256:" + JournalStoreRows.sha256(json.writeValueAsBytes(canonical));
        } catch (JsonProcessingException error) {
            throw new IllegalStateException(error);
        }
    }
}
