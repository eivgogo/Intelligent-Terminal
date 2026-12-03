const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  PI_THINKING_LEVELS,
  buildPiArgs,
  createLineBuffer,
  listPiModels,
  mergeWorkspacePiMcpJson,
  parsePiListModelsOutput,
  parsePiModelSelection,
  resetPiMcpMergeRefcountsForTests,
  runPiTurn,
  translatePiEvent,
} = require("./piDriver.cjs");

function makeEmitter() {
  const calls = [];
  return {
    calls,
    text: (value) => calls.push(["text", value]),
    reasoning: (value) => calls.push(["reasoning", value]),
    reasoningEnd: () => calls.push(["reasoningEnd"]),
    toolCall: (name, args, id) => calls.push(["toolCall", name, args, id]),
    toolResult: (id, result, name) => calls.push(["toolResult", id, result, name]),
    // Pi's file-change / warning / status / usage are part of the shared
    // event protocol; capture them so the assertions can see that shape.
    fileChange: (id, changes, status) => calls.push(["fileChange", id, changes, status]),
    warning: (id, message) => calls.push(["warning", id, message]),
    status: (message) => calls.push(["status", message]),
    usage: (usage) => calls.push(["usage", usage]),
    sessionId: (id) => calls.push(["sessionId", id]),
    emitDone: () => calls.push(["done"]),
    emitError: (message) => calls.push(["error", message]),
  };
}

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    queueMicrotask(() => child.emit("close", 143));
  };
  return child;
}

function recordLine(value) {
  return `${JSON.stringify(value)}\n`;
}

test("parsePiModelSelection splits only known thinking-level suffixes", () => {
  assert.deepEqual(parsePiModelSelection(undefined), { model: null, thinking: null });
  assert.deepEqual(parsePiModelSelection("magpie/group/deepseek-v4-1-flash"), {
    model: "magpie/group/deepseek-v4-1-flash",
    thinking: null,
  });
  assert.deepEqual(parsePiModelSelection("magpie/group/deepseek-v4-1-flash/high"), {
    model: "magpie/group/deepseek-v4-1-flash",
    thinking: "high",
  });
  assert.deepEqual(parsePiModelSelection("anthropic/claude-sonnet-4:max"), {
    model: "anthropic/claude-sonnet-4",
    thinking: "max",
  });
  // "group" is not a thinking level, so the slash stays part of the model id.
  assert.deepEqual(parsePiModelSelection("magpie/group"), {
    model: "magpie/group",
    thinking: null,
  });
});

test("buildPiArgs maps permission mode, trust, resume, and prompt placement", () => {
  assert.deepEqual(
    buildPiArgs({
      prompt: "hi",
      model: "magpie/group/deepseek-v4-1-flash/high",
      permissionMode: "confirm",
      trustProjectFiles: false,
    }),
    [
      "--mode", "json",
      "--model", "magpie/group/deepseek-v4-1-flash",
      "--thinking", "high",
      "--no-approve",
      "--", "hi",
    ],
  );

  assert.deepEqual(
    buildPiArgs({
      prompt: "-starts-with-dash",
      permissionMode: "observer",
      resumeSessionId: "sess-1",
      trustProjectFiles: true,
    }),
    [
      "--mode", "json",
      "--session-id", "sess-1",
      "--tools", "read",
      "--approve",
      "--", "-starts-with-dash",
    ],
  );
});

test("createLineBuffer splits only on LF and strips a trailing CR", () => {
  const lines = [];
  const buffer = createLineBuffer((line) => lines.push(line));
  buffer.push(Buffer.from('{"a":1}\r\n{"b":"line\u2028separator"}\n'));
  buffer.push(Buffer.from("{\"c\":3}"));
  buffer.flush();
  assert.deepEqual(lines, ['{"a":1}', '{"b":"line\u2028separator"}', '{"c":3}']);
});

test("createLineBuffer rejects an unterminated oversized message", () => {
  const lines = [];
  const buffer = createLineBuffer((line) => lines.push(line), 8);
  buffer.push(Buffer.from("12345678"));
  assert.throws(
    () => buffer.push(Buffer.from("9")),
    (error) => error?.code === "PI_LINE_LIMIT",
  );
  buffer.flush();
  assert.deepEqual(lines, []);
});

test("translatePiEvent forwards session id, text, thinking, and usage", () => {
  const emitter = makeEmitter();
  const state = {};

  translatePiEvent({ type: "session", version: 3, id: "sess-42", cwd: "/repo" }, emitter, state);
  translatePiEvent({ type: "message_start", message: { role: "assistant", content: [] } }, emitter, state);
  translatePiEvent({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "pondering" },
  }, emitter, state);
  translatePiEvent({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hello" },
  }, emitter, state);
  translatePiEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "Hello" }],
      stopReason: "stop",
      usage: { input: 100, output: 20, cacheRead: 40, cacheWrite: 0, totalTokens: 160 },
    },
  }, emitter, state);

  assert.equal(state.sessionId, "sess-42");
  assert.deepEqual(emitter.calls, [
    ["sessionId", "sess-42"],
    ["reasoning", "pondering"],
    ["reasoningEnd"],
    ["text", "Hello"],
    ["usage", {
      inputTokens: 100,
      cachedInputTokens: 40,
      outputTokens: 20,
      reasoningTokens: 0,
      totalTokens: 160,
    }],
  ]);
});

test("translatePiEvent accumulates usage across a multi-call turn", () => {
  const emitter = makeEmitter();
  const state = {};

  translatePiEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      stopReason: "toolUse",
      usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110 },
    },
  }, emitter, state);
  translatePiEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      stopReason: "stop",
      usage: { input: 20, output: 5, cacheRead: 40, cacheWrite: 0, totalTokens: 65 },
    },
  }, emitter, state);

  const usages = emitter.calls.filter((call) => call[0] === "usage").map((call) => call[1]);
  assert.deepEqual(usages, [
    { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, reasoningTokens: 0, totalTokens: 110 },
    { inputTokens: 120, cachedInputTokens: 40, outputTokens: 15, reasoningTokens: 0, totalTokens: 175 },
  ]);
});

test("translatePiEvent emits text from message_end when no deltas streamed", () => {
  const emitter = makeEmitter();
  const state = { assistantTextEmitted: false };
  translatePiEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "non-streamed" }],
      stopReason: "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
    },
  }, emitter, state);
  assert.ok(emitter.calls.some((call) => call[0] === "text" && call[1] === "non-streamed"));
});

test("translatePiEvent maps toolcall blocks and tool execution to call + result once", () => {
  const emitter = makeEmitter();
  const state = {};

  translatePiEvent({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, id: "call-1", toolName: "write" },
  }, emitter, state);
  translatePiEvent({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"path":"/repo/a.txt",' },
  }, emitter, state);
  translatePiEvent({
    type: "message_update",
    assistantMessageEvent: {
      type: "toolcall_end",
      contentIndex: 1,
      toolCall: { type: "toolCall", id: "call-1", name: "write", arguments: { path: "/repo/a.txt", content: "x" } },
    },
  }, emitter, state);
  // The execution events repeat the same id and must not duplicate the call.
  translatePiEvent({
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "write",
    args: { path: "/repo/a.txt", content: "x" },
  }, emitter, state);
  translatePiEvent({
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "write",
    args: { path: "/repo/a.txt", content: "x" },
    result: { content: [{ type: "text", text: "Wrote 1 line" }] },
    isError: false,
  }, emitter, state);

  const toolCalls = emitter.calls.filter((call) => call[0] === "toolCall");
  assert.deepEqual(toolCalls, [
    ["toolCall", "write", { path: "/repo/a.txt", content: "x" }, "call-1"],
  ]);
  assert.deepEqual(emitter.calls.filter((call) => call[0] === "toolResult"), [
    ["toolResult", "call-1", "Wrote 1 line", "write"],
  ]);
  assert.deepEqual(emitter.calls.filter((call) => call[0] === "fileChange"), [
    ["fileChange", "call-1", [{ path: "/repo/a.txt", kind: "update" }], "completed"],
  ]);
});

test("translatePiEvent remembers tool args for the end-of-execution file change", () => {
  const emitter = makeEmitter();
  const state = {};

  translatePiEvent({
    type: "tool_execution_start",
    toolCallId: "call-9",
    toolName: "edit",
    args: { path: "/repo/b.txt", oldText: "a", newText: "b" },
  }, emitter, state);
  translatePiEvent({
    type: "tool_execution_end",
    toolCallId: "call-9",
    toolName: "edit",
    result: { content: [{ type: "text", text: "Edited b.txt" }] },
    isError: false,
  }, emitter, state);

  assert.deepEqual(emitter.calls.filter((call) => call[0] === "fileChange"), [
    ["fileChange", "call-9", [{ path: "/repo/b.txt", kind: "update" }], "completed"],
  ]);
  assert.deepEqual(emitter.calls.filter((call) => call[0] === "toolCall"), [
    ["toolCall", "edit", { path: "/repo/b.txt", oldText: "a", newText: "b" }, "call-9"],
  ]);
});

test("translatePiEvent treats assistant error stops as fatal and reports retries", () => {
  const emitter = makeEmitter();
  const state = {};

  translatePiEvent({
    type: "auto_retry_start",
    attempt: 1,
    maxAttempts: 3,
    errorMessage: "529 overloaded",
  }, emitter, state);
  const fatal = translatePiEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "401 unauthorized",
      usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1 },
    },
  }, emitter, state);

  assert.equal(fatal, true);
  assert.equal(state.failed, true);
  assert.ok(emitter.calls.some((call) => call[0] === "warning"));
  assert.ok(emitter.calls.some(
    (call) => call[0] === "error" && /pi auth login/i.test(call[1]),
  ));
});

test("translatePiEvent marks aborted runs and settles", () => {
  const emitter = makeEmitter();
  const state = {};
  translatePiEvent({ type: "agent_settled", aborted: true }, emitter, state);
  assert.equal(state.aborted, true);
  assert.equal(state.settled, true);
  assert.deepEqual(emitter.calls, []);
});

test("runPiTurn streams a JSON-mode run and returns the Pi session id", async () => {
  const emitter = makeEmitter();
  const fakeChild = makeFakeChild();
  const observed = {};

  const result = await runPiTurn({
    prompt: "hello",
    binPath: "/usr/local/bin/pi",
    cwd: "/repo",
    model: "magpie/group/deepseek-v4-1-flash/medium",
    env: { PATH: "/bin" },
    permissionMode: "confirm",
    injectedMcpServers: [],
    emitter,
    spawnImpl: (command, args, options) => {
      observed.command = command;
      observed.args = args;
      observed.cwd = options.cwd;
      queueMicrotask(() => {
        fakeChild.stdout.emit("data", recordLine({
          type: "session", version: 3, id: "sess-json", cwd: "/repo",
        }));
        fakeChild.stdout.emit("data", recordLine({ type: "agent_start" }));
        fakeChild.stdout.emit("data", recordLine({ type: "turn_start" }));
        fakeChild.stdout.emit("data", recordLine({ type: "message_start", message: { role: "assistant", content: [] } }));
        fakeChild.stdout.emit("data", recordLine({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "PONG" },
        }));
        fakeChild.stdout.emit("data", recordLine({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "PONG" }],
            stopReason: "stop",
            usage: { input: 5, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 7 },
          },
        }));
        fakeChild.stdout.emit("data", recordLine({ type: "turn_end", message: {}, toolResults: [] }));
        fakeChild.stdout.emit("data", recordLine({ type: "agent_end", messages: [], willRetry: false }));
        fakeChild.stdout.emit("data", recordLine({ type: "agent_settled", aborted: false }));
        fakeChild.emit("close", 0);
      });
      return fakeChild;
    },
  });

  assert.equal(observed.command, "/usr/local/bin/pi");
  assert.equal(observed.cwd, "/repo");
  assert.deepEqual(observed.args, [
    "--mode", "json",
    "--model", "magpie/group/deepseek-v4-1-flash",
    "--thinking", "medium",
    "--no-approve",
    "--", "hello",
  ]);
  assert.equal(result.sessionId, "sess-json");
  assert.deepEqual(emitter.calls, [
    ["sessionId", "sess-json"],
    ["text", "PONG"],
    ["usage", {
      inputTokens: 5,
      cachedInputTokens: 0,
      outputTokens: 2,
      reasoningTokens: 0,
      totalTokens: 7,
    }],
    ["done"],
  ]);
});

test("runPiTurn resumes with --session-id and trusts the project when MCP is injected", async () => {
  const emitter = makeEmitter();
  const fakeChild = makeFakeChild();
  const observed = { args: null, mergeCwd: null, restored: false };

  const result = await runPiTurn({
    prompt: "next",
    binPath: "/usr/local/bin/pi",
    cwd: "/repo",
    env: {},
    permissionMode: "confirm",
    resumeSessionId: "sess-existing",
    injectedMcpServers: [{ name: "intelligent-terminal-remote-hosts", command: "node", args: ["server.cjs"], env: [] }],
    emitter,
    spawnImpl: (command, args) => {
      observed.args = args;
      queueMicrotask(() => {
        fakeChild.stdout.emit("data", recordLine({ type: "session", version: 3, id: "sess-existing", cwd: "/repo" }));
        fakeChild.stdout.emit("data", recordLine({ type: "agent_settled", aborted: false }));
        fakeChild.emit("close", 0);
      });
      return fakeChild;
    },
    mergeMcp: (cwd, servers) => {
      observed.mergeCwd = cwd;
      observed.serverCount = servers.length;
      return { restore() { observed.restored = true; } };
    },
  });

  assert.equal(observed.mergeCwd, "/repo");
  assert.equal(observed.serverCount, 1);
  assert.equal(observed.restored, true);
  assert.deepEqual(observed.args, [
    "--mode", "json",
    "--session-id", "sess-existing",
    "--approve",
    "--", "next",
  ]);
  assert.equal(result.sessionId, "sess-existing");
  assert.ok(emitter.calls.some((call) => call[0] === "done"));
});

test("runPiTurn degrades to built-in tools when the MCP workspace is unwritable", async () => {
  const emitter = makeEmitter();
  const fakeChild = makeFakeChild();
  const observed = { args: null };

  const result = await runPiTurn({
    prompt: "hi",
    binPath: "/usr/local/bin/pi",
    cwd: "/",
    env: {},
    permissionMode: "confirm",
    injectedMcpServers: [{ name: "intelligent-terminal-remote-hosts", command: "node", args: [], env: [] }],
    getTempDir: () => null,
    getDocumentsDir: () => null,
    emitter,
    spawnImpl: (command, args) => {
      observed.args = args;
      queueMicrotask(() => {
        fakeChild.stdout.emit("data", recordLine({ type: "session", version: 3, id: "sess-root", cwd: "/" }));
        fakeChild.stdout.emit("data", recordLine({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "ok" },
        }));
        fakeChild.stdout.emit("data", recordLine({ type: "agent_settled", aborted: false }));
        fakeChild.emit("close", 0);
      });
      return fakeChild;
    },
    mergeMcp: () => {
      const error = new Error("ENOENT: no such file or directory, mkdir '/.pi'");
      error.code = "ENOENT";
      throw error;
    },
  });

  assert.equal(result.sessionId, "sess-root");
  // The turn still streams instead of failing with a hard error.
  assert.deepEqual(emitter.calls.filter((call) => call[0] === "error"), []);
  assert.ok(emitter.calls.some((call) => call[0] === "text" && call[1] === "ok"));
  assert.ok(emitter.calls.some((call) => call[0] === "done"));
  const warning = emitter.calls.find((call) => call[0] === "warning");
  assert.ok(warning);
  assert.match(warning[2], /Intelligent Terminal MCP is unavailable/);
  assert.match(warning[2], /\/\.pi\/mcp\.json/);
  // No MCP merge happened, so the run must not claim project trust.
  assert.deepEqual(observed.args, ["--mode", "json", "--no-approve", "--", "hi"]);
});

test("runPiTurn relocates to the chat's persistent workspace when the project cwd cannot host MCP", async () => {
  const emitter = makeEmitter();
  const fakeChild = makeFakeChild();
  const observed = { args: null, cwd: null, mergeCwds: [] };
  const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-docs-"));
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ws-"));

  try {
    const result = await runPiTurn({
      prompt: "hi",
      binPath: "/usr/local/bin/pi",
      cwd: "/",
      chatSessionId: "chat-42",
      env: {},
      permissionMode: "confirm",
      injectedMcpServers: [{ name: "intelligent-terminal-remote-hosts", command: "node", args: [], env: [] }],
      getDocumentsDir: () => docsRoot,
      getTempDir: () => tempRoot,
      emitter,
      spawnImpl: (command, args, options) => {
        observed.args = args;
        observed.cwd = options.cwd;
        queueMicrotask(() => {
          fakeChild.stdout.emit("data", recordLine({ type: "session", version: 3, id: "sess-persistent", cwd: options.cwd }));
          fakeChild.stdout.emit("data", recordLine({ type: "agent_settled", aborted: false }));
          fakeChild.emit("close", 0);
        });
        return fakeChild;
      },
      mergeMcp: (cwd) => {
        observed.mergeCwds.push(cwd);
        if (cwd === "/") throw new Error("ENOENT: no such file or directory, mkdir '/.pi'");
        return { restore() {} };
      },
    });

    const expectedWorkspace = path.join(docsRoot, "Intelligent Terminal", "workspace", "chat-42");
    assert.deepEqual(observed.mergeCwds, ["/", expectedWorkspace]);
    assert.equal(observed.cwd, expectedWorkspace);
    assert.ok(fs.existsSync(expectedWorkspace));
    // The persistent workspace wins over the temp fallback.
    assert.equal(observed.cwd.startsWith(tempRoot), false);
    assert.equal(result.sessionId, "sess-persistent");
    assert.deepEqual(observed.args, ["--mode", "json", "--approve", "--", "hi"]);
    // The persistent workspace is the expected home: no warning is raised.
    assert.deepEqual(emitter.calls.filter((call) => call[0] === "warning"), []);
    assert.ok(emitter.calls.some((call) => call[0] === "done"));
  } finally {
    fs.rmSync(docsRoot, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("runPiTurn falls back to the temp workspace when Documents is unavailable", async () => {
  const emitter = makeEmitter();
  const fakeChild = makeFakeChild();
  const observed = { cwd: null, mergeCwds: [] };
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ws-"));

  try {
    await runPiTurn({
      prompt: "hi",
      binPath: "/usr/local/bin/pi",
      cwd: "/",
      chatSessionId: "chat-temp",
      env: {},
      permissionMode: "confirm",
      injectedMcpServers: [{ name: "intelligent-terminal-remote-hosts", command: "node", args: [], env: [] }],
      // Simulates a denied/relocated Documents folder (macOS TCC).
      getDocumentsDir: () => null,
      getTempDir: () => tempRoot,
      emitter,
      spawnImpl: (command, args, options) => {
        observed.cwd = options.cwd;
        queueMicrotask(() => {
          fakeChild.stdout.emit("data", recordLine({ type: "agent_settled", aborted: false }));
          fakeChild.emit("close", 0);
        });
        return fakeChild;
      },
      mergeMcp: (cwd) => {
        observed.mergeCwds.push(cwd);
        if (cwd === "/") throw new Error("ENOENT: no such file or directory, mkdir '/.pi'");
        return { restore() {} };
      },
    });

    const expectedWorkspace = path.join(tempRoot, "pi-mcp", "chat-temp");
    assert.deepEqual(observed.mergeCwds, ["/", expectedWorkspace]);
    assert.equal(observed.cwd, expectedWorkspace);
    const warnings = emitter.calls.filter((call) => call[0] === "warning");
    assert.ok(warnings.some((call) => /temporary workspace/.test(call[2])));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("runPiTurn announces the temp fallback workspace once per chat session", async () => {
  resetPiMcpMergeRefcountsForTests();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ws-"));
  const runOnce = async () => {
    const emitter = makeEmitter();
    const fakeChild = makeFakeChild();
    await runPiTurn({
      prompt: "hi",
      binPath: "/usr/local/bin/pi",
      cwd: "/",
      chatSessionId: "chat-notice",
      env: {},
      permissionMode: "confirm",
      injectedMcpServers: [{ name: "intelligent-terminal-remote-hosts", command: "node", args: [], env: [] }],
      getDocumentsDir: () => null,
      getTempDir: () => tempRoot,
      emitter,
      spawnImpl: () => {
        queueMicrotask(() => {
          fakeChild.stdout.emit("data", recordLine({ type: "agent_settled", aborted: false }));
          fakeChild.emit("close", 0);
        });
        return fakeChild;
      },
      mergeMcp: (mergeCwd) => {
        if (mergeCwd === "/") throw new Error("ENOENT: mkdir '/.pi'");
        return { restore() {} };
      },
    });
    return emitter.calls.filter((call) => call[0] === "warning");
  };

  try {
    const first = await runOnce();
    const second = await runOnce();
    assert.equal(first.filter((call) => /temporary workspace/.test(call[2])).length, 1);
    assert.equal(second.filter((call) => /temporary workspace/.test(call[2])).length, 0);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    resetPiMcpMergeRefcountsForTests();
  }
});

test("runPiTurn writes and restores .pi/mcp.json inside the persistent workspace", async () => {
  resetPiMcpMergeRefcountsForTests();
  const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-docs-"));
  const fakeChild = makeFakeChild();
  const observed = { cwd: null, mcpDuringTurn: null };

  try {
    await runPiTurn({
      prompt: "hi",
      binPath: "/usr/local/bin/pi",
      cwd: "/",
      chatSessionId: "chat-merge",
      env: {},
      permissionMode: "confirm",
      injectedMcpServers: [{ name: "intelligent-terminal-remote-hosts", command: "node", args: [], env: [] }],
      getDocumentsDir: () => docsRoot,
      getTempDir: () => null,
      emitter: makeEmitter(),
      // Real merge (no mergeMcp override): the config must land in the workspace.
      spawnImpl: (command, args, options) => {
        observed.cwd = options.cwd;
        observed.mcpDuringTurn = fs.readFileSync(path.join(options.cwd, ".pi", "mcp.json"), "utf8");
        queueMicrotask(() => {
          fakeChild.stdout.emit("data", recordLine({ type: "agent_settled", aborted: false }));
          fakeChild.emit("close", 0);
        });
        return fakeChild;
      },
    });

    const expectedWorkspace = path.join(docsRoot, "Intelligent Terminal", "workspace", "chat-merge");
    assert.equal(observed.cwd, expectedWorkspace);
    const parsed = JSON.parse(observed.mcpDuringTurn);
    assert.ok(parsed.mcpServers["intelligent-terminal-remote-hosts"]);
    // The injected config is removed again once the turn settles.
    assert.equal(fs.existsSync(path.join(expectedWorkspace, ".pi", "mcp.json")), false);
    assert.equal(fs.existsSync(expectedWorkspace), true);
  } finally {
    fs.rmSync(docsRoot, { recursive: true, force: true });
    resetPiMcpMergeRefcountsForTests();
  }
});

test("runPiTurn suppresses done and errors after Stop", async () => {
  const emitter = makeEmitter();
  const controller = new AbortController();
  const fakeChild = makeFakeChild();

  await runPiTurn({
    prompt: "hi",
    binPath: "/usr/local/bin/pi",
    cwd: "/repo",
    env: {},
    permissionMode: "confirm",
    injectedMcpServers: [],
    emitter,
    signal: controller.signal,
    spawnImpl: () => {
      queueMicrotask(() => {
        fakeChild.stdout.emit("data", recordLine({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial" },
        }));
        controller.abort();
      });
      return fakeChild;
    },
  });

  assert.ok(fakeChild.killed);
  assert.deepEqual(emitter.calls, [["text", "partial"]]);
});

test("runPiTurn reports a nonzero exit with stderr", async () => {
  const emitter = makeEmitter();
  const fakeChild = makeFakeChild();

  await runPiTurn({
    prompt: "hi",
    binPath: "/usr/local/bin/pi",
    cwd: "/repo",
    env: {},
    permissionMode: "confirm",
    injectedMcpServers: [],
    emitter,
    spawnImpl: () => {
      queueMicrotask(() => {
        fakeChild.stderr.emit("data", Buffer.from("Error: model not found\n", "utf8"));
        fakeChild.emit("close", 2);
      });
      return fakeChild;
    },
  });

  assert.deepEqual(emitter.calls, [["error", "Error: model not found"]]);
});

test("runPiTurn preserves Chinese text split across UTF-8 chunks", async () => {
  const emitter = makeEmitter();
  const fakeChild = makeFakeChild();

  await runPiTurn({
    prompt: "hi",
    binPath: "/usr/local/bin/pi",
    cwd: "/repo",
    env: {},
    permissionMode: "confirm",
    injectedMcpServers: [],
    emitter,
    spawnImpl: () => {
      queueMicrotask(() => {
        const line = Buffer.from(recordLine({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "中文回复" },
        }), "utf8");
        const split = line.indexOf(Buffer.from("中", "utf8")) + 2;
        fakeChild.stdout.emit("data", line.subarray(0, split));
        fakeChild.stdout.emit("data", line.subarray(split));
        fakeChild.emit("close", 0);
      });
      return fakeChild;
    },
  });

  assert.ok(emitter.calls.some((call) => call[0] === "text" && call[1] === "中文回复"));
});

test("runPiTurn surfaces a missing CLI without spawning", async () => {
  const emitter = makeEmitter();
  const result = await runPiTurn({
    prompt: "hi",
    binPath: "",
    emitter,
    spawnImpl: () => {
      throw new Error("must not spawn");
    },
  });
  assert.equal(result.sessionId, null);
  assert.ok(emitter.calls.some((call) => call[0] === "error" && /Pi CLI not found/.test(call[1])));
});

test("parsePiListModelsOutput reads the --list-models table", () => {
  const models = parsePiListModelsOutput(
    [
      "provider  model                      context  max-out  thinking  images",
      "magpie    group/deepseek-v4-1-flash  1.0M     328K     yes       yes",
      "openai    gpt-5.1                    400K     128K     no        no",
      "",
      "No more models",
    ].join("\n"),
  );

  assert.deepEqual(models.map((model) => model.id), [
    "magpie/group/deepseek-v4-1-flash",
    "openai/gpt-5.1",
  ]);
  assert.deepEqual(models[0].thinkingLevels, [...PI_THINKING_LEVELS]);
  assert.equal(models[0].defaultThinkingLevel, "medium");
  assert.equal(models[0].description, "magpie");
  assert.equal(models[1].thinkingLevels, undefined);
});

test("listPiModels spawns --list-models and resolves the catalog", async () => {
  const fakeChild = makeFakeChild();
  const observed = { args: null };

  const result = await listPiModels({
    binPath: "/usr/local/bin/pi",
    env: {},
    spawnImpl: (command, args) => {
      observed.command = command;
      observed.args = args;
      queueMicrotask(() => {
        fakeChild.stdout.emit("data", Buffer.from(
          "provider  model       context  max-out  thinking  images\n"
          + "magpie    deepseek-v4  1.0M     328K     yes       yes\n",
          "utf8",
        ));
        fakeChild.emit("close", 0);
      });
      return fakeChild;
    },
  });

  assert.deepEqual(observed.args, ["--list-models"]);
  assert.deepEqual(result.models.map((model) => model.id), ["magpie/deepseek-v4"]);
  assert.equal(result.currentModelId, null);
});

test("listPiModels returns an empty catalog without a CLI path", async () => {
  assert.deepEqual(await listPiModels({ binPath: "" }), { currentModelId: null, models: [] });
});

test("mergeWorkspacePiMcpJson writes .pi/mcp.json and restores the previous state", () => {
  resetPiMcpMergeRefcountsForTests();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mcp-"));

  try {
    const handle = mergeWorkspacePiMcpJson(cwd, [{
      name: "intelligent-terminal-remote-hosts",
      command: "node",
      args: ["server.cjs"],
      env: [{ name: "X", value: "1" }],
    }]);
    const mcpPath = path.join(cwd, ".pi", "mcp.json");
    assert.equal(handle.mcpPath, mcpPath);
    const written = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
    const entry = written.mcpServers["intelligent-terminal-remote-hosts"];
    assert.equal(entry.command, "node");
    assert.deepEqual(entry.args, ["server.cjs"]);
    assert.deepEqual(entry.env, { X: "1" });
    // Pi routes MCP tools through codemode scripts by default; Intelligent
    // Terminal declares them directly instead.
    assert.equal(entry.exposure, "direct");
    assert.match(entry.description, /Intelligent Terminal session tools/);

    handle.restore();
    assert.equal(fs.existsSync(mcpPath), false);
    assert.equal(fs.existsSync(path.join(cwd, ".pi")), false);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
    resetPiMcpMergeRefcountsForTests();
  }
});

test("mergeWorkspacePiMcpJson keeps a pre-existing project config intact", () => {
  resetPiMcpMergeRefcountsForTests();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mcp-"));

  try {
    const piDir = path.join(cwd, ".pi");
    fs.mkdirSync(piDir, { recursive: true });
    const mcpPath = path.join(piDir, "mcp.json");
    const original = `${JSON.stringify({ mcpServers: { filesystem: { command: "npx", args: ["-y", "fs"] } } }, null, 2)}\n`;
    fs.writeFileSync(mcpPath, original, "utf8");

    const first = mergeWorkspacePiMcpJson(cwd, [{
      name: "intelligent-terminal-remote-hosts", command: "node", args: [], env: [],
    }]);
    const second = mergeWorkspacePiMcpJson(cwd, [{
      name: "intelligent-terminal-remote-hosts", command: "node", args: [], env: [],
    }]);
    const merged = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
    assert.ok(merged.mcpServers.filesystem);
    assert.ok(merged.mcpServers["intelligent-terminal-remote-hosts"]);

    first.restore();
    // Refcount still held by the second turn: the merge must stay in place.
    assert.ok(fs.existsSync(mcpPath));
    second.restore();
    assert.equal(fs.readFileSync(mcpPath, "utf8"), original);
    assert.equal(fs.existsSync(piDir), true);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
    resetPiMcpMergeRefcountsForTests();
  }
});
