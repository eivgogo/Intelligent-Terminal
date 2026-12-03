"use strict";

/**
 * Resolve the per-chat workspace an external agent CLI runs in.
 *
 * Several CLIs discover Intelligent Terminal's injected MCP servers through a
 * project-scoped config file (`{cwd}/.pi/mcp.json`, `{cwd}/.cursor/mcp.json`).
 * Chats without a local project run with the Electron process cwd, which is "/"
 * for a Finder/Dock launch; "/" is read-only on macOS, so the merge fails and
 * the agent would otherwise have nowhere writable to work.
 *
 * Candidates, in order:
 *   1. <Documents>/Intelligent Terminal/workspace/<chatId>  — persistent, so a
 *      chat's files survive turns and restarts (the default location).
 *   2. <Intelligent Terminal temp dir>/<kind>/<chatId>      — last resort; the
 *      OS may clean it up.
 *   3. The caller's preferred cwd                           — may fail loudly.
 *
 * The id is sanitized because it is a directory name derived from a chat id.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Neutral product directory: not tied to one agent CLI. */
const WORKSPACE_DIR_NAME = "Intelligent Terminal";
const WORKSPACE_SUBDIR = "workspace";
const WRITE_PROBE_NAME = ".intelligent-terminal-write-probe";

function sanitizeWorkspaceId(chatSessionId) {
  return String(chatSessionId || "default")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 80) || "default";
}

/**
 * Documents folder of the current user. Electron's `app.getPath("documents")`
 * respects a relocated/iCloud Documents folder; `~/Documents` is the fallback
 * for unit tests and CLI helpers that run outside Electron.
 */
function defaultDocumentsDir() {
  try {
    // eslint-disable-next-line global-require
    const electron = require("electron");
    const documents = electron?.app?.getPath?.("documents");
    if (documents) return documents;
  } catch {
    /* not running under Electron */
  }
  try {
    return path.join(os.homedir(), "Documents");
  } catch {
    return null;
  }
}

function defaultTempDir() {
  try {
    // eslint-disable-next-line global-require
    return require("../../tempDirBridge.cjs").getTempDir();
  } catch {
    return null;
  }
}

/**
 * macOS TCC can let `mkdir`/`stat` succeed while every real write still fails,
 * so probe with an actual file instead of `fs.access`.
 */
function probeWritable(dir, { writeFileSync, unlinkSync } = {}) {
  const write = writeFileSync || fs.writeFileSync;
  const unlink = unlinkSync || ((target) => fs.unlinkSync(target));
  const probePath = path.join(dir, WRITE_PROBE_NAME);
  write(probePath, "", "utf8");
  try {
    unlink(probePath);
  } catch {
    /* best effort: the probe is empty and hidden */
  }
}

/**
 * Every workspace directory that could host the MCP config, best first.
 * Directories are created on demand, one candidate at a time, so a caller that
 * only needs the first writable location does not create the others. A
 * candidate whose directory cannot be created or written is skipped instead of
 * throwing.
 *
 * @returns {Generator<{ cwd: string, source: "documents"|"temp", root?: string }>}
 */
function* iterateAgentWorkspaceCandidates({
  chatSessionId,
  kind = "agent",
  getDocumentsDir,
  getTempDir,
  mkdirSync,
  writeFileSync,
  unlinkSync,
} = {}) {
  const mkdir = mkdirSync || fs.mkdirSync;
  const safeId = sanitizeWorkspaceId(chatSessionId);
  const fsHooks = { writeFileSync, unlinkSync };

  try {
    const documentsDir = String(
      (typeof getDocumentsDir === "function" ? getDocumentsDir() : defaultDocumentsDir()) || "",
    ).trim();
    if (documentsDir) {
      const root = path.join(documentsDir, WORKSPACE_DIR_NAME, WORKSPACE_SUBDIR);
      const dir = path.join(root, safeId);
      mkdir(dir, { recursive: true });
      probeWritable(dir, fsHooks);
      yield { cwd: dir, source: "documents", root };
    }
  } catch {
    /* TCC denial or read-only home: try the temp workspace instead */
  }

  try {
    const tempRoot = String(
      (typeof getTempDir === "function" ? getTempDir() : defaultTempDir()) || "",
    ).trim();
    if (tempRoot) {
      const dir = path.join(tempRoot, kind, safeId);
      mkdir(dir, { recursive: true });
      probeWritable(dir, fsHooks);
      yield { cwd: dir, source: "temp" };
    }
  } catch {
    /* no usable temp root */
  }
}

/** Materialized form of `iterateAgentWorkspaceCandidates` (tests, diagnostics). */
function listAgentWorkspaceCandidates(options = {}) {
  return [...iterateAgentWorkspaceCandidates(options)];
}

/**
 * Single best workspace, or the preferred cwd when nothing else is writable.
 * Callers that must try more than one location use
 * `iterateAgentWorkspaceCandidates` directly.
 */
function resolveAgentWorkspaceCwd(options = {}) {
  for (const candidate of iterateAgentWorkspaceCandidates(options)) {
    return candidate;
  }
  const preferred = String(options.preferredCwd || process.cwd() || "").trim() || process.cwd();
  return { cwd: preferred, source: "preferred" };
}

module.exports = {
  WORKSPACE_DIR_NAME,
  WORKSPACE_SUBDIR,
  WRITE_PROBE_NAME,
  iterateAgentWorkspaceCandidates,
  listAgentWorkspaceCandidates,
  resolveAgentWorkspaceCwd,
  sanitizeWorkspaceId,
};
