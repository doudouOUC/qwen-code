package com.alibaba.qwen.code.managedagent.persistence;

import com.alibaba.qwen.code.managedagent.contracts.catalog.AgentDefinitionExtensions;
import com.alibaba.qwen.code.managedagent.contracts.instructions.WorkspaceSkillFiles;
import org.apache.commons.lang3.StringUtils;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Safely reads instruction-only {@code SKILL.md} files from a server-configured
 * {@code worker-home/skills} directory without following symbolic links.
 */
final class WorkerHomeSkillsReader {
    private static final int MAX_DIR_ENTRIES = 512;
    private static final Pattern TRANSIENT_DIR = Pattern.compile(".*\\.(?:backup|installing)-\\d+-\\d+$");

    private WorkerHomeSkillsReader() {
    }

    static List<Map<String, Object>> read(String configuredDirectory) {
        if (StringUtils.isBlank(configuredDirectory)) {
            return List.of();
        }
        Path root;
        try {
            root = Path.of(configuredDirectory);
        } catch (InvalidPathException invalid) {
            return List.of();
        }
        if (!root.isAbsolute() || Files.isSymbolicLink(root)
                || !Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS)) {
            return List.of();
        }
        Path realRoot;
        try {
            realRoot = root.toRealPath();
        } catch (IOException error) {
            return List.of();
        }
        List<Path> children = listChildDirectories(realRoot);
        List<Map<String, Object>> discovered = new ArrayList<>();
        Set<String> seenNames = new HashSet<>();
        for (Path child : children) {
            if (discovered.size() >= WorkspaceSkillFiles.MAX_SKILLS) {
                break;
            }
            Path manifest = resolveSafeManifest(realRoot, child);
            if (manifest == null) {
                continue;
            }
            String text = readBoundedUtf8(manifest);
            if (text == null) {
                continue;
            }
            var parsed = ManagedSkillMarkdownParser.parse(text, null);
            if (parsed.isEmpty()) {
                continue;
            }
            Map<String, Object> skill = parsed.get();
            String name = (String) skill.get("name");
            if (seenNames.contains(name)) {
                continue;
            }
            List<Map<String, Object>> candidate = new ArrayList<>(discovered);
            candidate.add(skill);
            if (AgentDefinitionExtensions.skillsBytes(candidate).length > WorkspaceSkillFiles.MAX_TOTAL_BYTES) {
                break;
            }
            seenNames.add(name);
            discovered.add(skill);
        }
        return List.copyOf(discovered);
    }

    private static List<Path> listChildDirectories(Path realRoot) {
        List<Path> children = new ArrayList<>();
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(realRoot)) {
            int scanned = 0;
            for (Path entry : stream) {
                if (++scanned > MAX_DIR_ENTRIES) {
                    break;
                }
                Path fileName = entry.getFileName();
                if (fileName == null) {
                    continue;
                }
                String name = fileName.toString();
                if (name.startsWith(".") || TRANSIENT_DIR.matcher(name).matches()) {
                    continue;
                }
                if (Files.isSymbolicLink(entry) || !Files.isDirectory(entry, LinkOption.NOFOLLOW_LINKS)) {
                    continue;
                }
                children.add(entry);
            }
        } catch (IOException error) {
            return List.of();
        }
        children.sort(Comparator.comparing(path -> path.getFileName().toString()));
        return children;
    }

    private static Path resolveSafeManifest(Path realRoot, Path child) {
        try {
            Path realChild = child.toRealPath();
            if (!realRoot.equals(realChild.getParent())) {
                return null;
            }
            Path manifest = realChild.resolve("SKILL.md");
            if (Files.isSymbolicLink(manifest) || !Files.isRegularFile(manifest, LinkOption.NOFOLLOW_LINKS)) {
                return null;
            }
            Path realManifest = manifest.toRealPath();
            if (!realChild.equals(realManifest.getParent())) {
                return null;
            }
            return realManifest;
        } catch (IOException error) {
            return null;
        }
    }

    private static String readBoundedUtf8(Path file) {
        try {
            if (Files.size(file) > WorkspaceSkillFiles.MAX_FILE_BYTES) {
                return null;
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            try (InputStream in = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    if (out.size() + read > WorkspaceSkillFiles.MAX_FILE_BYTES) {
                        return null;
                    }
                    out.write(buffer, 0, read);
                }
            }
            String text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(out.toByteArray()))
                    .toString();
            return text.indexOf('\0') >= 0 ? null : text;
        } catch (CharacterCodingException error) {
            return null;
        } catch (IOException error) {
            return null;
        }
    }
}
