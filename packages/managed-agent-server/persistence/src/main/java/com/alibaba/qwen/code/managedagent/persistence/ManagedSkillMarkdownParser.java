package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.contracts.catalog.AgentDefinitionExtensions;
import com.alibaba.qwen.code.managedagent.contracts.instructions.WorkspaceSkillFiles;
import com.alibaba.qwen.code.managedagent.exception.ManagedAgentException;
import org.yaml.snakeyaml.DumperOptions;
import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;
import org.yaml.snakeyaml.error.YAMLException;
import org.yaml.snakeyaml.nodes.Tag;
import org.yaml.snakeyaml.representer.Representer;
import org.yaml.snakeyaml.resolver.Resolver;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Parses a {@code SKILL.md} file into a validated, strictly instruction-only Hosted Session Skill entry.
 * Strips {@code allowedTools} and rejects unsupported frontmatter ({@code hooks}, {@code paths},
 * {@code arguments}, {@code args-file}, or non-{@code inherit} {@code model}).
 */
final class ManagedSkillMarkdownParser {
    private static final Pattern FRONTMATTER = Pattern.compile(
            "^---\\n([\\s\\S]*?)\\n---(?:\\n|$)([\\s\\S]*)$");
    private static final Set<String> UNSUPPORTED_KEYS = Set.of("hooks", "paths", "arguments", "args-file");

    private ManagedSkillMarkdownParser() {
    }

    static Optional<Map<String, Object>> parse(String content, String baseDirectory) {
        if (content == null || content.indexOf('\0') >= 0
                || content.getBytes(StandardCharsets.UTF_8).length > WorkspaceSkillFiles.MAX_FILE_BYTES) {
            return Optional.empty();
        }
        String normalized = normalizeContent(content);
        Matcher matcher = FRONTMATTER.matcher(normalized);
        if (!matcher.matches()) {
            return Optional.empty();
        }
        Object loaded;
        try {
            loaded = safeYaml().load(matcher.group(1));
        } catch (YAMLException | IllegalArgumentException error) {
            return Optional.empty();
        }
        if (!(loaded instanceof Map<?, ?> frontmatter)) {
            return Optional.empty();
        }
        for (Object key : frontmatter.keySet()) {
            if (!(key instanceof String)) {
                return Optional.empty();
            }
        }
        for (String unsupported : UNSUPPORTED_KEYS) {
            if (frontmatter.containsKey(unsupported)) {
                return Optional.empty();
            }
        }
        if (frontmatter.containsKey("model") && !"inherit".equals(frontmatter.get("model"))) {
            return Optional.empty();
        }
        String name = scalarText(frontmatter.get("name"));
        String description = scalarText(frontmatter.get("description"));
        String body = matcher.group(2).trim();
        if (name == null || description == null || body.isEmpty()) {
            return Optional.empty();
        }
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("name", name);
        entry.put("description", description);
        entry.put("body", body);
        if (baseDirectory != null) {
            entry.put("base_directory", baseDirectory);
        }
        if (isTrueFlag(frontmatter.get("disable-model-invocation"))) {
            entry.put("model_invocable", false);
        }
        if (isFalseFlag(frontmatter.get("user-invocable"))) {
            entry.put("user_invocable", false);
        }
        try {
            var validated = AgentDefinitionExtensions.sessionSkills(List.of(entry));
            return validated.isEmpty() ? Optional.empty() : Optional.of(Collections.unmodifiableMap(validated.getFirst()));
        } catch (ManagedAgentException invalid) {
            return Optional.empty();
        }
    }

    private static String normalizeContent(String content) {
        String stripped = !content.isEmpty() && content.charAt(0) == '\uFEFF' ? content.substring(1) : content;
        return stripped.replace("\r\n", "\n").replace('\r', '\n');
    }

    private static String scalarText(Object value) {
        if (value == null || value instanceof Map<?, ?> || value instanceof Iterable<?>) {
            return null;
        }
        String text = String.valueOf(value);
        return text.isBlank() ? null : text;
    }

    private static boolean isTrueFlag(Object value) {
        return Boolean.TRUE.equals(value) || "true".equals(value);
    }

    private static boolean isFalseFlag(Object value) {
        return Boolean.FALSE.equals(value) || "false".equals(value);
    }

    private static Yaml safeYaml() {
        LoaderOptions options = new LoaderOptions();
        options.setAllowDuplicateKeys(false);
        options.setMaxAliasesForCollections(0);
        options.setNestingDepthLimit(8);
        options.setCodePointLimit(WorkspaceSkillFiles.MAX_FILE_BYTES);
        options.setProcessComments(false);
        DumperOptions dumper = new DumperOptions();
        return new Yaml(new SafeConstructor(options), new Representer(dumper), dumper, options, new Resolver() {
            @Override
            public void addImplicitResolver(Tag tag, Pattern regexp, String first, int limit) {
                if (tag != Tag.TIMESTAMP) {
                    super.addImplicitResolver(tag, regexp, first, limit);
                }
            }
        });
    }
}
