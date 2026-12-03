const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  WORKSPACE_DIR_NAME,
  WRITE_PROBE_NAME,
  listAgentWorkspaceCandidates,
  resolveAgentWorkspaceCwd,
  sanitizeWorkspaceId,
} = require("./agentWorkspaceCwd.cjs");

function makeRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("resolveAgentWorkspaceCwd prefers the persistent Documents workspace", () => {
  const docsRoot = makeRoot("ws-docs-");
  const tempRoot = makeRoot("ws-temp-");
  try {
    const resolved = resolveAgentWorkspaceCwd({
      preferredCwd: "/",
      chatSessionId: "chat-1",
      kind: "pi-mcp",
      getDocumentsDir: () => docsRoot,
      getTempDir: () => tempRoot,
    });

    const expected = path.join(docsRoot, WORKSPACE_DIR_NAME, "workspace", "chat-1");
    assert.equal(resolved.cwd, expected);
    assert.equal(resolved.source, "documents");
    assert.equal(resolved.root, path.join(docsRoot, WORKSPACE_DIR_NAME, "workspace"));
    assert.ok(fs.statSync(expected).isDirectory());
    // No temp workspace is created when the persistent one works.
    assert.equal(fs.existsSync(path.join(tempRoot, "pi-mcp")), false);
    // The writability probe must not linger in the chat folder.
    assert.equal(fs.existsSync(path.join(expected, WRITE_PROBE_NAME)), false);
  } finally {
    fs.rmSync(docsRoot, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("resolveAgentWorkspaceCwd falls back to temp when Documents cannot host the workspace", () => {
  const tempRoot = makeRoot("ws-temp-");
  try {
    const resolved = resolveAgentWorkspaceCwd({
      preferredCwd: "/",
      chatSessionId: "chat-2",
      kind: "pi-mcp",
      // Simulates macOS TCC denying Documents access.
      getDocumentsDir: () => {
        throw new Error("EPERM: operation not permitted, mkdir '~/Documents'");
      },
      getTempDir: () => tempRoot,
    });

    assert.equal(resolved.cwd, path.join(tempRoot, "pi-mcp", "chat-2"));
    assert.equal(resolved.source, "temp");
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("resolveAgentWorkspaceCwd falls back to temp when the Documents write probe fails", () => {
  const docsRoot = makeRoot("ws-docs-");
  const tempRoot = makeRoot("ws-temp-");
  try {
    const resolved = resolveAgentWorkspaceCwd({
      preferredCwd: "/",
      chatSessionId: "chat-3",
      kind: "pi-mcp",
      getDocumentsDir: () => docsRoot,
      getTempDir: () => tempRoot,
      // mkdir can succeed under TCC while the first real write still fails.
      writeFileSync: (target, ...rest) => {
        if (String(target).startsWith(docsRoot)) {
          throw new Error("EPERM: operation not permitted, open 'probe'");
        }
        return fs.writeFileSync(target, ...rest);
      },
    });

    assert.equal(resolved.cwd, path.join(tempRoot, "pi-mcp", "chat-3"));
    assert.equal(resolved.source, "temp");
  } finally {
    fs.rmSync(docsRoot, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("resolveAgentWorkspaceCwd returns the preferred cwd when nothing else is writable", () => {
  const resolved = resolveAgentWorkspaceCwd({
    preferredCwd: "/repo",
    chatSessionId: "chat-4",
    getDocumentsDir: () => null,
    getTempDir: () => null,
  });

  assert.deepEqual(resolved, { cwd: "/repo", source: "preferred" });
});

test("listAgentWorkspaceCandidates orders persistent before temp and skips duplicates", () => {
  const docsRoot = makeRoot("ws-docs-");
  const tempRoot = makeRoot("ws-temp-");
  try {
    const candidates = listAgentWorkspaceCandidates({
      chatSessionId: "chat-5",
      kind: "pi-mcp",
      getDocumentsDir: () => docsRoot,
      getTempDir: () => tempRoot,
    });

    assert.deepEqual(
      candidates.map((candidate) => [candidate.source, candidate.cwd]),
      [
        ["documents", path.join(docsRoot, WORKSPACE_DIR_NAME, "workspace", "chat-5")],
        ["temp", path.join(tempRoot, "pi-mcp", "chat-5")],
      ],
    );
  } finally {
    fs.rmSync(docsRoot, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("sanitizeWorkspaceId keeps chat ids usable as directory names", () => {
  assert.equal(sanitizeWorkspaceId("ai_1796280820784_pmkt3e"), "ai_1796280820784_pmkt3e");
  assert.equal(sanitizeWorkspaceId("../../etc/passwd"), ".._.._etc_passwd");
  assert.equal(sanitizeWorkspaceId("chat:with spaces"), "chat_with_spaces");
  assert.equal(sanitizeWorkspaceId(""), "default");
  assert.equal(sanitizeWorkspaceId(undefined), "default");
  assert.equal(sanitizeWorkspaceId("x".repeat(200)).length, 80);
});
