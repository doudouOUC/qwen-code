-- Managed Agent schema V34 (backward-compatible): workspace-scoped session groups and session organization state.

CREATE TABLE ma_session_group (
    tenant_id VARCHAR(36) NOT NULL COMMENT 'Tenant identity used for isolation.',
    workspace_id VARCHAR(128) NOT NULL COMMENT 'Workspace identity owning this custom session group.',
    group_id VARCHAR(64) NOT NULL COMMENT 'Stable public identifier of the session group.',
    name VARCHAR(64) NOT NULL COMMENT 'User-visible trimmed group name.',
    name_normalized VARCHAR(64) NOT NULL COMMENT 'Case-folded trimmed group name enforcing case-insensitive uniqueness.',
    color VARCHAR(16) NOT NULL COMMENT 'Preset color token or lowercase #rrggbb hex color.',
    sort_order BIGINT NOT NULL DEFAULT 0 COMMENT 'User-defined display ordering integer.',
    gmt_create BIGINT UNSIGNED NOT NULL COMMENT 'Record creation time in Unix epoch milliseconds.',
    gmt_modified BIGINT UNSIGNED NOT NULL COMMENT 'Last record update time in Unix epoch milliseconds.',
    CONSTRAINT uk_ma_session_group_business_key UNIQUE (tenant_id, group_id),
    CONSTRAINT uk_ma_session_group_name UNIQUE (tenant_id, workspace_id, name_normalized),
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Database-generated identity of this row.',
    CONSTRAINT pk_ma_session_group_id PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin COMMENT='Workspace-scoped custom session groups for Managed Agent session organization.';

CREATE INDEX idx_ma_session_group_workspace ON ma_session_group (tenant_id, workspace_id, sort_order, name, group_id);

CREATE TABLE ma_session_organization (
    tenant_id VARCHAR(36) NOT NULL COMMENT 'Tenant identity used for isolation.',
    session_id VARCHAR(64) NOT NULL COMMENT 'Managed Session identity.',
    workspace_id VARCHAR(128) NULL COMMENT 'Workspace identity copied from the Session binding for scoped queries, or NULL when unbound.',
    is_pinned TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Whether the Session is pinned.',
    pinned_at BIGINT UNSIGNED NULL COMMENT 'Timestamp when the Session was pinned in Unix epoch milliseconds.',
    group_id VARCHAR(64) NULL COMMENT 'Assigned custom group identifier within the Session Workspace, or NULL when ungrouped.',
    color VARCHAR(16) NULL COMMENT 'Optional preset color tag token, or NULL when unset.',
    gmt_create BIGINT UNSIGNED NOT NULL COMMENT 'Record creation time in Unix epoch milliseconds.',
    gmt_modified BIGINT UNSIGNED NOT NULL COMMENT 'Last organization update time in Unix epoch milliseconds.',
    CONSTRAINT uk_ma_session_organization_business_key UNIQUE (tenant_id, session_id),
    CONSTRAINT ck_ma_session_organization_boolean_values CHECK (is_pinned >= 0 AND is_pinned <= 1),
    CONSTRAINT ck_ma_session_organization_pinned CHECK ((is_pinned = 0 AND pinned_at IS NULL) OR (is_pinned = 1 AND pinned_at IS NOT NULL)),
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Database-generated identity of this row.',
    CONSTRAINT pk_ma_session_organization_id PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin COMMENT='Session pinning, quick color tag, and custom group assignment independent of Session activity time.';

CREATE INDEX idx_ma_session_organization_pinned ON ma_session_organization (tenant_id, is_pinned, pinned_at, session_id);

CREATE INDEX idx_ma_session_organization_group ON ma_session_organization (tenant_id, group_id, session_id);
