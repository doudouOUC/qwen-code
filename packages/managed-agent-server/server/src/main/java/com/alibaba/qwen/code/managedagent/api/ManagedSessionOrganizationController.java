package com.alibaba.qwen.code.managedagent.api;

import com.alibaba.qwen.code.managedagent.exception.ManagedAgentException;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionGroupCatalogResponse;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionGroupDeleteResponse;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionGroupSingleResponse;
import com.alibaba.qwen.code.managedagent.model.ApiModels.SessionOrganizationResponse;
import com.alibaba.qwen.code.managedagent.model.TenantContext;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionGroupUpdatePatch;
import com.alibaba.qwen.code.managedagent.repository.ManagedSessionOrganizationStore.SessionOrganizationPatch;
import com.alibaba.qwen.code.managedagent.session.ManagedSessionOrganizationService;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.apache.commons.lang3.StringUtils;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.Iterator;
import java.util.Set;

/**
 * WebShell RPC and Public REST endpoints for Managed Agent session pinning,
 * color tags, and workspace-scoped custom session groups.
 */
@RestController
public class ManagedSessionOrganizationController {
    private static final Set<String> WEBSHELL_ORG_FIELDS =
            Set.of("sessionId", "isPinned", "groupId", "color", "requestId");
    private static final Set<String> PUBLIC_ORG_FIELDS =
            Set.of("isPinned", "groupId", "color");
    private static final Set<String> WEBSHELL_GROUP_LIST_FIELDS = Set.of("workspaceId");
    private static final Set<String> WEBSHELL_GROUP_CREATE_FIELDS =
            Set.of("workspaceId", "name", "color", "requestId");
    private static final Set<String> PUBLIC_GROUP_CREATE_FIELDS = Set.of("name", "color");
    private static final Set<String> WEBSHELL_GROUP_UPDATE_FIELDS =
            Set.of("workspaceId", "groupId", "name", "color", "order", "requestId");
    private static final Set<String> PUBLIC_GROUP_UPDATE_FIELDS = Set.of("name", "color", "order");
    private static final Set<String> WEBSHELL_GROUP_DELETE_FIELDS =
            Set.of("workspaceId", "groupId", "requestId");

    private final ManagedSessionOrganizationService service;

    public ManagedSessionOrganizationController(ManagedSessionOrganizationService service) {
        this.service = service;
    }

    @PostMapping("/api/agent/web-shell/v1/sessions/organization/update")
    public ResponseEntity<SessionOrganizationResponse> webShellUpdateOrganization(
            TenantContext tenant,
            @RequestBody JsonNode body,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {
        requireObject(body, WEBSHELL_ORG_FIELDS);
        applyRequestId(body, httpRequest, httpResponse);
        String sessionId = requireNonBlankString(body, "sessionId");
        SessionOrganizationPatch patch = parseSessionPatch(body);
        return noStore(service.updateSessionOrganization(tenant.tenantId(), tenant.actorId(), sessionId, patch));
    }

    @PatchMapping("/v1/agents/sessions/{sessionId}/organization")
    public ResponseEntity<SessionOrganizationResponse> publicUpdateOrganization(
            TenantContext tenant,
            @PathVariable String sessionId,
            @RequestBody JsonNode body) {
        requireObject(body, PUBLIC_ORG_FIELDS);
        SessionOrganizationPatch patch = parseSessionPatch(body);
        return noStore(service.updateSessionOrganization(tenant.tenantId(), tenant.actorId(), sessionId, patch));
    }

    @PostMapping("/api/agent/web-shell/v1/workspaces/session-groups/query")
    public ResponseEntity<SessionGroupCatalogResponse> webShellListGroups(
            TenantContext tenant,
            @RequestBody JsonNode body) {
        requireObject(body, WEBSHELL_GROUP_LIST_FIELDS);
        String workspaceId = requireNonBlankString(body, "workspaceId");
        return noStore(service.listGroups(tenant.tenantId(), tenant.actorId(), workspaceId));
    }

    @GetMapping("/v1/agents/workspaces/{workspaceId}/session-groups")
    public ResponseEntity<SessionGroupCatalogResponse> publicListGroups(
            TenantContext tenant,
            @PathVariable String workspaceId) {
        return noStore(service.listGroups(tenant.tenantId(), tenant.actorId(), workspaceId));
    }

    @PostMapping("/api/agent/web-shell/v1/workspaces/session-groups/create")
    public ResponseEntity<SessionGroupSingleResponse> webShellCreateGroup(
            TenantContext tenant,
            @RequestBody JsonNode body,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {
        requireObject(body, WEBSHELL_GROUP_CREATE_FIELDS);
        applyRequestId(body, httpRequest, httpResponse);
        String workspaceId = requireNonBlankString(body, "workspaceId");
        String name = readGroupNameField(body);
        String color = readGroupColorField(body);
        return noStore(service.createGroup(tenant.tenantId(), tenant.actorId(), workspaceId, name, color));
    }

    @PostMapping("/v1/agents/workspaces/{workspaceId}/session-groups")
    public ResponseEntity<SessionGroupSingleResponse> publicCreateGroup(
            TenantContext tenant,
            @PathVariable String workspaceId,
            @RequestBody JsonNode body) {
        requireObject(body, PUBLIC_GROUP_CREATE_FIELDS);
        String name = readGroupNameField(body);
        String color = readGroupColorField(body);
        return ResponseEntity.status(HttpStatus.CREATED)
                .cacheControl(CacheControl.noStore())
                .body(service.createGroup(tenant.tenantId(), tenant.actorId(), workspaceId, name, color));
    }

    @PostMapping("/api/agent/web-shell/v1/workspaces/session-groups/update")
    public ResponseEntity<SessionGroupSingleResponse> webShellUpdateGroup(
            TenantContext tenant,
            @RequestBody JsonNode body,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {
        requireObject(body, WEBSHELL_GROUP_UPDATE_FIELDS);
        applyRequestId(body, httpRequest, httpResponse);
        String workspaceId = requireNonBlankString(body, "workspaceId");
        String groupId = requireNonBlankString(body, "groupId");
        SessionGroupUpdatePatch patch = parseGroupPatch(body);
        return noStore(service.updateGroup(tenant.tenantId(), tenant.actorId(), workspaceId, groupId, patch));
    }

    @PatchMapping("/v1/agents/workspaces/{workspaceId}/session-groups/{groupId}")
    public ResponseEntity<SessionGroupSingleResponse> publicUpdateGroup(
            TenantContext tenant,
            @PathVariable String workspaceId,
            @PathVariable String groupId,
            @RequestBody JsonNode body) {
        requireObject(body, PUBLIC_GROUP_UPDATE_FIELDS);
        SessionGroupUpdatePatch patch = parseGroupPatch(body);
        return noStore(service.updateGroup(tenant.tenantId(), tenant.actorId(), workspaceId, groupId, patch));
    }

    @PostMapping("/api/agent/web-shell/v1/workspaces/session-groups/delete")
    public ResponseEntity<SessionGroupDeleteResponse> webShellDeleteGroup(
            TenantContext tenant,
            @RequestBody JsonNode body,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {
        requireObject(body, WEBSHELL_GROUP_DELETE_FIELDS);
        applyRequestId(body, httpRequest, httpResponse);
        String workspaceId = requireNonBlankString(body, "workspaceId");
        String groupId = requireNonBlankString(body, "groupId");
        return noStore(service.deleteGroup(tenant.tenantId(), tenant.actorId(), workspaceId, groupId));
    }

    @DeleteMapping("/v1/agents/workspaces/{workspaceId}/session-groups/{groupId}")
    public ResponseEntity<SessionGroupDeleteResponse> publicDeleteGroup(
            TenantContext tenant,
            @PathVariable String workspaceId,
            @PathVariable String groupId) {
        return noStore(service.deleteGroup(tenant.tenantId(), tenant.actorId(), workspaceId, groupId));
    }

    private static SessionOrganizationPatch parseSessionPatch(JsonNode body) {
        boolean hasIsPinned = body.has("isPinned");
        Boolean isPinned = null;
        if (hasIsPinned) {
            JsonNode node = body.get("isPinned");
            if (!node.isBoolean()) {
                throw new ManagedAgentException(400, "invalid_session_organization",
                        "`isPinned` must be a boolean.");
            }
            isPinned = node.booleanValue();
        }
        boolean hasGroupId = body.has("groupId");
        String groupId = null;
        if (hasGroupId) {
            JsonNode node = body.get("groupId");
            if (!node.isNull() && !node.isTextual()) {
                throw new ManagedAgentException(400, "invalid_session_organization",
                        "`groupId` must be a string or null.");
            }
            groupId = node.isNull() ? null : node.textValue();
        }
        boolean hasColor = body.has("color");
        String color = null;
        if (hasColor) {
            JsonNode node = body.get("color");
            if (!node.isNull() && !node.isTextual()) {
                throw new ManagedAgentException(400, "invalid_group_color",
                        "`color` must be one of the supported color options or null.");
            }
            color = node.isNull() ? null : node.textValue();
            if (color != null && !ManagedSessionOrganizationStore.COLOR_OPTIONS.contains(color)) {
                throw new ManagedAgentException(400, "invalid_group_color",
                        "`color` must be one of the supported color options.");
            }
        }
        return new SessionOrganizationPatch(hasIsPinned, isPinned, hasGroupId, groupId, hasColor, color);
    }

    private static SessionGroupUpdatePatch parseGroupPatch(JsonNode body) {
        boolean hasName = body.has("name");
        String name = null;
        if (hasName) {
            JsonNode node = body.get("name");
            if (!node.isTextual()) {
                throw new ManagedAgentException(400, "invalid_group_name",
                        "`name` must be a string.");
            }
            name = node.textValue();
        }
        boolean hasColor = body.has("color");
        String color = null;
        if (hasColor) {
            JsonNode node = body.get("color");
            if (!node.isTextual()) {
                throw new ManagedAgentException(400, "invalid_group_color",
                        "`color` must be a supported preset or a #RRGGBB hex value.");
            }
            color = node.textValue();
        }
        boolean hasOrder = body.has("order");
        Long order = null;
        if (hasOrder) {
            JsonNode node = body.get("order");
            if (!node.isIntegralNumber() || !node.canConvertToLong()) {
                throw new ManagedAgentException(400, "invalid_group_order",
                        "`order` must be a safe integer.");
            }
            order = node.longValue();
        }
        return new SessionGroupUpdatePatch(hasName, name, hasColor, color, hasOrder, order);
    }

    private static String readGroupNameField(JsonNode body) {
        JsonNode node = body.get("name");
        if (node == null || !node.isTextual()) {
            throw new ManagedAgentException(400, "invalid_group_name",
                    "`name` must be a string.");
        }
        return node.textValue();
    }

    private static String readGroupColorField(JsonNode body) {
        JsonNode node = body.get("color");
        if (node == null || !node.isTextual()) {
            throw new ManagedAgentException(400, "invalid_group_color",
                    "`color` must be a supported preset or a #RRGGBB hex value.");
        }
        return node.textValue();
    }

    private static void requireObject(JsonNode body, Set<String> allowed) {
        if (body == null || !body.isObject()) {
            throw invalid("Request body must be a JSON object.");
        }
        Iterator<String> names = body.fieldNames();
        while (names.hasNext()) {
            String field = names.next();
            if (!allowed.contains(field)) {
                throw invalid("Unsupported field: " + field);
            }
        }
    }

    private static void applyRequestId(JsonNode body, HttpServletRequest request, HttpServletResponse response) {
        if (!body.has("requestId") || body.get("requestId").isNull()) {
            return;
        }
        JsonNode node = body.get("requestId");
        if (!node.isTextual() || node.textValue().length() > 128) {
            throw invalid("requestId must be a string of at most 128 characters.");
        }
        RequestIdFilter.useClientId(request, response, node.textValue());
    }

    private static String requireNonBlankString(JsonNode body, String field) {
        JsonNode node = body.get(field);
        if (node == null || !node.isTextual() || StringUtils.isBlank(node.textValue())) {
            throw invalid(field + " is required.");
        }
        return node.textValue();
    }

    private static ManagedAgentException invalid(String message) {
        return new ManagedAgentException(400, "invalid_request", message);
    }

    private static <T> ResponseEntity<T> noStore(T body) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(body);
    }
}
