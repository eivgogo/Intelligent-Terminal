"use strict";

/**
 * Pi coding-agent turn runner — JSON mode.
 *
 * Spawns the system `pi` binary (earendil-works/pi-coding-agent) with
 * `--mode json` and translates the JSONL session-event stream into the
 * canonical Intelligent Terminal emitter shapes:
 *   https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md
 *
 * JSON mode is one process per turn: prompts go in argv, events stream on
 * stdout, and the process exits when the run settles. Multi-turn continuity
 * relies on Pi's own persisted sessions (`--session-id <id>`), which keeps
 * renderer history replay unnecessary once an id is known.
 *
 * Intelligent Terminal MCP is injected by merging a project-scoped
 * `.pi/mcp.json` `mcpServers` entry (restored after the turn) and trusting the
 * project for that run (`--approve`), matching the Cursor CLI workspace MCP
 * merge pattern.
 */
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const fs = require("node:fs");
const path = require("node:path");
const { prepareCommandForSpawn } = require("../../ai/shellUtils.cjs");
const { mcpEnvPairsToObject } = require("./injectMcp.cjs");
const { iterateAgentWorkspaceCandidates, resolveAgentWorkspaceCwd } = require("./agentWorkspaceCwd.cjs");

const INTELLIGENT_TERMINAL_MCP_NAME = "intelligent-terminal-remote-hosts";
const PI_ABORT_GRACE_MS = 1_500;
const MAX_PI_STDERR_CHARS = 64 * 1024;
const MAX_PI_MODEL_STDOUT_CHARS = 1024 * 1024;
const MAX_PI_LINE_BYTES = 10 * 1024 * 1024;

/** Thinking levels accepted by `pi --thinking`. */
const PI_THINKING_LEVELS = Object.freeze([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** Default Pi thinking level used when a model advertises thinking support. */
const PI_DEFAULT_THINKING_LEVEL = "medium";

/**
 * Built-in tools kept when the turn must stay read-only (Observer mode).
 * Pi's defaults are read/bash/edit/write; a plain `--tools` list replaces them.
 */
const PI_READ_ONLY_TOOLS = Object.freeze(["read"]);

/** Tools whose successful execution mutated a file on disk. */
const PI_FILE_TOOLS = new Set(["write", "edit"]);

function resolvePiSpawnSpec(cliPath, args) {
  return prepareCommandForSpawn(String(cliPath || "").trim(), Array.isArray(args) ? args : []);
}

function spawnPiProcess(spawnImpl, cliPath, args, options = {}) {
  const spawnFn = spawnImpl || spawn;
  const spec = resolvePiSpawnSpec(cliPath, args);
  return spawnFn(spec.command, spec.args, {
    ...options,
    ...(spec.shell ? { shell: spec.shell } : {}),
  });
}

function signalPiProcessTree(child, signal, forceKillImpl) {
  if (!child) return;
  if (typeof forceKillImpl === "function") {
    try { forceKillImpl(child, signal); } catch { /* ignore */ }
    return;
  }
  if (process.platform === "win32" && signal === "SIGKILL" && child.pid) {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => {});
      killer.unref?.();
      return;
    } catch {
      // Fall through to ChildProcess.kill below.
    }
  }
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The child may not be a process-group leader (injected tests).
    }
  }
  try { child.kill(signal); } catch { /* ignore */ }
}

/**
 * Split a composer model selection into Pi's `--model` and `--thinking` parts.
 *
 * The composer stores thinking as `<presetId>/<level>`, and Pi model ids are
 * already `provider/model` (they contain a slash), so only a known level
 * suffix may be peeled off. `provider/id:level` is accepted as well because
 * that is Pi's own compact notation.
 */
function parsePiModelSelection(model) {
  const raw = String(model || "").trim();
  if (!raw) return { model: null, thinking: null };

  const colon = raw.match(/^(.+):([A-Za-z]+)$/);
  if (colon) {
    const level = colon[2].toLowerCase();
    if (PI_THINKING_LEVELS.includes(level)) {
      return { model: colon[1], thinking: level };
    }
  }

  const slash = raw.lastIndexOf("/");
  if (slash > 0) {
    const suffix = raw.slice(slash + 1).toLowerCase();
    if (PI_THINKING_LEVELS.includes(suffix)) {
      return { model: raw.slice(0, slash), thinking: suffix };
    }
  }

  return { model: raw, thinking: null };
}

function isPiReadOnlyMode(permissionMode) {
  return String(permissionMode || "confirm").toLowerCase() === "observer";
}

/**
 * Build the argv for one Pi JSON-mode turn.
 *
 * `trustProjectFiles` controls Pi's project-trust decision; JSON mode cannot
 * show the interactive prompt, so the caller must decide explicitly.
 */
function buildPiArgs({
  prompt,
  model,
  thinking,
  resumeSessionId,
  permissionMode,
  trustProjectFiles,
} = {}) {
  const selected = parsePiModelSelection(model);
  const effectiveThinking = thinking || selected.thinking;
  const args = ["--mode", "json"];

  if (selected.model) args.push("--model", selected.model);
  if (effectiveThinking) args.push("--thinking", effectiveThinking);
  if (resumeSessionId) args.push("--session-id", String(resumeSessionId));
  if (isPiReadOnlyMode(permissionMode)) args.push("--tools", PI_READ_ONLY_TOOLS.join(","));
  if (trustProjectFiles === true) args.push("--approve");
  else if (trustProjectFiles === false) args.push("--no-approve");

  // `--` ends option parsing so a prompt that starts with "-" stays a message.
  args.push("--", String(prompt || ""));
  return args;
}

function mcpConfigToPiMcpEntry(cfg) {
  if (!cfg || !cfg.name || !cfg.command) return null;
  const entry = {
    command: cfg.command,
    args: Array.isArray(cfg.args) ? cfg.args : [],
    // Pi routes MCP tools through `codemode` scripts by default, which makes
    // the model write JavaScript just to call a tool. Declare Intelligent
    // Terminal's tools directly so they behave like the built-in agent tools
    // (and like they do for Claude Code, Codex, and the rest). See
    // docs/mcp.md "Control tool exposure".
    exposure: "direct",
    description: "Intelligent Terminal session tools: terminals, SFTP, vault hosts/keys, snippets, and port forwards for the hosts open in the app.",
  };
  const env = mcpEnvPairsToObject(cfg.env);
  if (env && Object.keys(env).length > 0) entry.env = env;
  return { name: cfg.name, entry };
}

// Per-path refcount so concurrent Pi turns share one original snapshot and only
// the last restorer writes the pre-merge file back (same pattern as Cursor CLI).
const mcpMergeRefcounts = new Map();

function mergeWorkspacePiMcpJson(cwd, injectedMcpServers, { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } = {}) {
  const read = readFileSync || fs.readFileSync;
  const write = writeFileSync || fs.writeFileSync;
  const mkdir = mkdirSync || fs.mkdirSync;
  const exists = existsSync || fs.existsSync;
  const unlink = unlinkSync || ((p) => fs.unlinkSync(p));

  const piDir = path.join(cwd || process.cwd(), ".pi");
  const mcpPath = path.join(piDir, "mcp.json");

  let state = mcpMergeRefcounts.get(mcpPath);
  if (!state) {
    let previousRaw = null;
    let previousExisted = false;
    if (exists(mcpPath)) {
      previousExisted = true;
      previousRaw = read(mcpPath, "utf8");
    }
    state = { refCount: 0, previousRaw, previousExisted, dirExisted: exists(piDir) };
    mcpMergeRefcounts.set(mcpPath, state);
  }
  state.refCount += 1;

  let doc = { mcpServers: {} };
  const seedRaw = exists(mcpPath)
    ? read(mcpPath, "utf8")
    : (state.previousExisted ? state.previousRaw : null);
  if (seedRaw) {
    try {
      const parsed = JSON.parse(seedRaw);
      if (parsed && typeof parsed === "object") {
        doc = parsed;
        if (!doc.mcpServers || typeof doc.mcpServers !== "object") doc.mcpServers = {};
      }
    } catch {
      doc = { mcpServers: {} };
    }
  }

  for (const cfg of injectedMcpServers || []) {
    const mapped = mcpConfigToPiMcpEntry(cfg);
    if (!mapped) continue;
    doc.mcpServers[mapped.name] = mapped.entry;
  }

  try {
    if (!exists(piDir)) mkdir(piDir, { recursive: true });
    write(mcpPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  } catch (err) {
    state.refCount = Math.max(0, state.refCount - 1);
    if (state.refCount === 0) mcpMergeRefcounts.delete(mcpPath);
    throw err;
  }

  let restored = false;
  return {
    mcpPath,
    restore() {
      if (restored) return;
      restored = true;
      const current = mcpMergeRefcounts.get(mcpPath);
      if (!current) return;
      current.refCount = Math.max(0, current.refCount - 1);
      if (current.refCount > 0) return;
      mcpMergeRefcounts.delete(mcpPath);
      try {
        if (current.previousExisted) write(mcpPath, current.previousRaw, "utf8");
        else if (exists(mcpPath)) unlink(mcpPath);
        if (!current.dirExisted && exists(piDir)) {
          // Only remove the directory when the merge created it.
          try { fs.rmdirSync(piDir); } catch { /* not empty: leave it */ }
        }
      } catch {
        /* best effort */
      }
    },
  };
}

/**
 * Fallback workspace for turns whose preferred cwd cannot host a project
 * `.pi/mcp.json` (chats with no local project run with cwd "/"). The chat gets
 * a persistent folder under Documents — `<Documents>/Intelligent Terminal/
 * workspace/<chatId>` — and only falls back to the temp workspace when that is
 * unavailable (TCC denial, read-only home).
 */
function resolvePiWorkspaceCwd({
  preferredCwd,
  chatSessionId,
  getTempDir,
  getDocumentsDir,
  mkdirSync,
} = {}) {
  return resolveAgentWorkspaceCwd({
    preferredCwd,
    chatSessionId,
    kind: "pi-mcp",
    getTempDir,
    getDocumentsDir,
    mkdirSync,
  }).cwd;
}

// chatSessionId -> workspace already announced, so the notice shows once per
// conversation instead of on every turn.
const relocatedWorkspaceNotices = new Map();

/**
 * The persistent workspace under Documents is the expected home for a chat
 * without a local project, so it is used silently. Only the degraded temp
 * fallback is worth a warning, and only once per conversation.
 */
function announcePiWorkspace(emitter, chatSessionId, candidate, preferredCwd) {
  if (candidate.source !== "temp") return;
  const noticeKey = String(chatSessionId || "default");
  if (relocatedWorkspaceNotices.get(noticeKey) === candidate.cwd) return;
  relocatedWorkspaceNotices.set(noticeKey, candidate.cwd);
  emitter.warning(
    "pi-mcp-workspace-relocated",
    `Pi works in a temporary workspace (${candidate.cwd}) because `
    + `${preferredCwd} cannot host Intelligent Terminal's MCP config. `
    + "File changes land in that folder and the system may clean it up.",
  );
}

/** Test helper: clear MCP merge refcount / notice state between unit tests. */
function resetPiMcpMergeRefcountsForTests() {
  mcpMergeRefcounts.clear();
  relocatedWorkspaceNotices.clear();
}

/**
 * Strict JSONL framing helper. Pi documents that Node's `readline` must not be
 * used because it also splits on U+2028/U+2029, which are valid inside JSON
 * strings. Split on LF only and strip one trailing CR.
 */
function createLineBuffer(onLine, maxBufferBytes = MAX_PI_LINE_BYTES) {
  let buffer = "";
  let bufferedBytes = 0;
  let overflowed = false;
  const decoder = new StringDecoder("utf8");
  return {
    push(chunk) {
      if (overflowed) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ""));
      bufferedBytes += bytes.length;
      buffer += decoder.write(bytes);
      let idx;
      let consumedLine = false;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        let line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        consumedLine = true;
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line) onLine(line);
      }
      if (consumedLine) bufferedBytes = Buffer.byteLength(buffer, "utf8") + decoder.lastNeed;
      if (bufferedBytes > maxBufferBytes) {
        overflowed = true;
        buffer = "";
        const error = new Error(`Pi message exceeded ${maxBufferBytes} bytes`);
        error.code = "PI_LINE_LIMIT";
        throw error;
      }
    },
    flush() {
      if (overflowed) return;
      buffer += decoder.end();
      let line = buffer;
      buffer = "";
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line) onLine(line);
    },
  };
}

function closeReasoning(state, emitter) {
  if (state?.reasoningOpen) {
    emitter.reasoningEnd?.();
    state.reasoningOpen = false;
  }
}

function parseJsonObject(value) {
  if (value && typeof value === "object") return value;
  const text = String(value || "").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return text ? { value: text } : {};
  }
}

function resultToText(result) {
  if (result == null) return "";
  if (typeof result === "string") return result;
  if (typeof result === "number" || typeof result === "boolean") return String(result);
  if (typeof result === "object") {
    const blocks = Array.isArray(result.content) ? result.content : null;
    if (blocks) {
      const text = blocks
        .map((block) => (block && typeof block.text === "string" ? block.text : ""))
        .filter(Boolean)
        .join("\n");
      if (text) return text;
    }
    if (typeof result.text === "string") return result.text;
    try { return JSON.stringify(result); } catch { return String(result); }
  }
  return String(result);
}

function formatPiErrorForUser(message) {
  const text = String(message || "").trim();
  if (
    /no api key|missing api key|api key not|not logged in|not authenticated|unauthorized|401/i.test(text)
  ) {
    return "Pi is not signed in for the selected model. Run `pi auth login <provider>` in a terminal, then retry.";
  }
  return text || "Pi turn failed";
}

/**
 * Sum one assistant message's usage into the turn total. Pi reports usage per
 * assistant message (one per model call), while the renderer stores a single
 * usage record per turn and replaces it on every `usage` event, so the driver
 * emits the running total.
 */
function accumulatePiUsage(state, usage) {
  const previous = state.usageTotal || {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };
  const next = {
    inputTokens: previous.inputTokens + usage.inputTokens,
    cachedInputTokens: previous.cachedInputTokens + usage.cachedInputTokens,
    outputTokens: previous.outputTokens + usage.outputTokens,
    reasoningTokens: 0,
    totalTokens: previous.totalTokens + usage.totalTokens,
  };
  state.usageTotal = next;
  return next;
}

function usageFromPi(usage) {
  if (!usage || typeof usage !== "object") return null;
  const inputTokens = Number(usage.input) || 0;
  const cachedInputTokens = Number(usage.cacheRead) || 0;
  const outputTokens = Number(usage.output) || 0;
  const totalTokens = Number(usage.totalTokens) || inputTokens + cachedInputTokens + outputTokens;
  if (!inputTokens && !outputTokens && !totalTokens) return null;
  return { inputTokens, cachedInputTokens, outputTokens, reasoningTokens: 0, totalTokens };
}

function emitToolCallOnce(emitter, state, toolCallId, toolName, args) {
  if (!toolCallId) return;
  if (!state.emittedToolCalls) state.emittedToolCalls = new Set();
  if (state.emittedToolCalls.has(toolCallId)) return;
  state.emittedToolCalls.add(toolCallId);
  closeReasoning(state, emitter);
  emitter.toolCall(toolName || "tool", args && typeof args === "object" ? args : {}, toolCallId);
}

function emitToolResultOnce(emitter, state, toolCallId, output, toolName, isError) {
  if (!toolCallId) return;
  if (!state.emittedToolResults) state.emittedToolResults = new Set();
  if (state.emittedToolResults.has(toolCallId)) return;
  state.emittedToolResults.add(toolCallId);
  closeReasoning(state, emitter);
  emitter.toolResult(toolCallId, output, toolName || "tool");
  if (isError && output) {
    emitter.warning(toolCallId, String(output).slice(0, 500));
  }
}

/**
 * Emit a file-change activity for Pi's write/edit tools so the transcript shows
 * touched files the same way the Codex driver does.
 */
function emitPiFileChange(emitter, state, toolCallId, toolName, args, isError) {
  if (!PI_FILE_TOOLS.has(String(toolName || ""))) return;
  const targetPath = args?.path || args?.file_path || args?.filePath;
  if (!targetPath) return;
  if (!state.fileChanges) state.fileChanges = new Set();
  if (state.fileChanges.has(toolCallId)) return;
  state.fileChanges.add(toolCallId);
  emitter.fileChange(toolCallId, [{ path: String(targetPath), kind: "update" }], isError ? "failed" : "completed");
}

/**
 * Translate one Pi JSON-mode record. Returns true when the record is a fatal
 * error that already reached the renderer.
 */
function translatePiEvent(record, emitter, state = {}) {
  if (!record || typeof record !== "object") return false;

  switch (record.type) {
    case "session": {
      if (record.id) {
        state.sessionId = String(record.id);
        emitter.sessionId?.(state.sessionId);
      }
      return false;
    }

    case "message_start": {
      if (record.message?.role === "assistant") {
        state.assistantTextEmitted = false;
      }
      return false;
    }

    case "message_update": {
      const event = record.assistantMessageEvent || {};
      switch (event.type) {
        case "text_delta":
          if (event.delta) {
            closeReasoning(state, emitter);
            emitter.text(String(event.delta));
            state.assistantTextEmitted = true;
          }
          return false;
        case "text_start":
          return false;
        case "text_end":
          closeReasoning(state, emitter);
          return false;
        case "thinking_delta":
          if (event.delta) {
            emitter.reasoning(String(event.delta));
            state.reasoningOpen = true;
          }
          return false;
        case "thinking_end":
          closeReasoning(state, emitter);
          return false;
        case "toolcall_start": {
          if (!state.pendingToolCalls) state.pendingToolCalls = new Map();
          state.pendingToolCalls.set(event.contentIndex ?? 0, {
            id: event.id || null,
            toolName: event.toolName || "tool",
            rawArgs: "",
          });
          return false;
        }
        case "toolcall_delta": {
          const pending = state.pendingToolCalls?.get(event.contentIndex ?? 0);
          if (pending) pending.rawArgs += String(event.delta || "");
          return false;
        }
        case "toolcall_end": {
          const index = event.contentIndex ?? 0;
          const pending = state.pendingToolCalls?.get(index);
          const call = event.toolCall || {};
          const toolName = call.name || pending?.toolName || "tool";
          const toolCallId = call.id || pending?.id || `pi-call-${state.toolCallSeq = (state.toolCallSeq || 0) + 1}`;
          const args = call.arguments != null ? parseJsonObject(call.arguments) : parseJsonObject(pending?.rawArgs);
          state.pendingToolCalls?.delete(index);
          emitToolCallOnce(emitter, state, toolCallId, toolName, args);
          return false;
        }
        case "error": {
          if (state.aborted) return false;
          state.failed = true;
          const message = event.error?.message || event.error || event.reason || "Pi turn failed";
          emitter.emitError(formatPiErrorForUser(message));
          return true;
        }
        case "start":
        case "done":
        default:
          return false;
      }
    }

    case "message_end": {
      const message = record.message;
      if (!message) return false;
      closeReasoning(state, emitter);

      if (message.role === "assistant") {
        const usage = usageFromPi(message.usage);
        if (usage) emitter.usage(accumulatePiUsage(state, usage));

        if (!state.assistantTextEmitted && Array.isArray(message.content)) {
          const text = message.content
            .map((block) => (block && block.type === "text" ? block.text : ""))
            .filter(Boolean)
            .join("");
          if (text) {
            emitter.text(text);
            state.assistantTextEmitted = true;
          }
        }
        const stopReason = String(message.stopReason || "");
        if (stopReason === "error") {
          if (state.aborted) return false;
          state.failed = true;
          emitter.emitError(formatPiErrorForUser(message.errorMessage || "Pi turn failed"));
          return true;
        }
        if (stopReason === "aborted") {
          state.aborted = true;
          return false;
        }
        if (stopReason === "length") {
          emitter.warning(message.id || "pi-length", "Pi stopped at the model output-token limit; the response is partial.");
        }
      }
      return false;
    }

    case "tool_execution_start": {
      // `tool_execution_end` does not repeat the arguments, so keep them keyed
      // by call id for the result-side file-change activity.
      const args = parseJsonObject(record.args);
      if (!state.toolArgs) state.toolArgs = new Map();
      state.toolArgs.set(record.toolCallId, args);
      emitToolCallOnce(emitter, state, record.toolCallId, record.toolName, args);
      return false;
    }

    case "tool_execution_end": {
      const isError = Boolean(record.isError);
      const args = state.toolArgs?.get(record.toolCallId) ?? parseJsonObject(record.args);
      state.toolArgs?.delete(record.toolCallId);
      emitToolCallOnce(emitter, state, record.toolCallId, record.toolName, args);
      emitToolResultOnce(
        emitter,
        state,
        record.toolCallId,
        resultToText(record.result),
        record.toolName,
        isError,
      );
      emitPiFileChange(emitter, state, record.toolCallId, record.toolName, args, isError);
      return false;
    }

    case "auto_retry_start": {
      const attempt = Number(record.attempt) || 0;
      const maxAttempts = Number(record.maxAttempts) || 0;
      const reason = record.errorMessage ? `: ${truncateText(record.errorMessage, 200)}` : "";
      emitter.warning(
        `pi-retry-${attempt}`,
        `Pi is retrying after an error (attempt ${attempt}${maxAttempts ? `/${maxAttempts}` : ""})${reason}`,
      );
      return false;
    }

    case "auto_retry_end": {
      if (record.success === false && record.finalError) {
        if (state.aborted) return false;
        state.failed = true;
        emitter.emitError(formatPiErrorForUser(record.finalError));
        return true;
      }
      return false;
    }

    case "compaction_start": {
      emitter.status(`Pi is compacting the conversation (${record.reason || "threshold"})...`);
      return false;
    }

    case "compaction_end": {
      if (record.errorMessage) {
        emitter.warning("pi-compaction", `Pi compaction failed: ${truncateText(record.errorMessage, 300)}`);
      } else if (record.result) {
        emitter.status("Pi conversation compacted.");
      }
      return false;
    }

    case "agent_end": {
      if (record.willRetry) emitter.status("Pi is retrying the run...");
      return false;
    }

    case "agent_settled": {
      if (record.aborted) state.aborted = true;
      state.settled = true;
      return false;
    }

    case "error": {
      if (state.aborted) return false;
      state.failed = true;
      emitter.emitError(formatPiErrorForUser(record.message || record.error || "Pi turn failed"));
      return true;
    }

    default:
      return false;
  }
}

function truncateText(value, limit) {
  const text = String(value || "");
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

async function runPiTurn({
  prompt,
  binPath,
  cwd,
  model,
  env,
  permissionMode,
  resumeSessionId,
  injectedMcpServers,
  chatSessionId,
  getTempDir,
  getDocumentsDir,
  emitter,
  signal,
  spawnImpl,
  mergeMcp,
  abortGraceMs = PI_ABORT_GRACE_MS,
  forceKillImpl,
}) {
  const cliPath = String(binPath || "").trim();
  if (!cliPath) {
    emitter.emitError("Pi CLI not found. Install `pi` (@earendil-works/pi-coding-agent) and ensure it is on PATH.");
    return { sessionId: resumeSessionId || null };
  }

  const state = {
    sessionId: resumeSessionId || null,
    reasoningOpen: false,
    assistantTextEmitted: false,
    failed: false,
    aborted: false,
    settled: false,
  };

  const hasInjectedMcp = Array.isArray(injectedMcpServers) && injectedMcpServers.length > 0;
  const preferredCwd = cwd || process.cwd();
  let effectiveCwd = preferredCwd;
  let mcpHandle = null;
  if (hasInjectedMcp) {
    const doMerge = mergeMcp || mergeWorkspacePiMcpJson;
    try {
      mcpHandle = doMerge(effectiveCwd, injectedMcpServers);
    } catch (firstErr) {
      // The preferred directory cannot host a project `.pi/mcp.json` (chats with
      // no local project run with cwd "/"; a checkout can be read-only). Retry
      // in the chat's own workspace — persistent under Documents first, the temp
      // workspace only as a last resort — so terminal tools stay available.
      let relocated = null;
      try {
        relocated = iterateAgentWorkspaceCandidates({
          chatSessionId,
          kind: "pi-mcp",
          getTempDir: typeof getTempDir === "function" ? getTempDir : undefined,
          getDocumentsDir: typeof getDocumentsDir === "function" ? getDocumentsDir : undefined,
        });
      } catch {
        relocated = null;
      }
      for (const candidate of relocated || []) {
        if (!candidate.cwd || candidate.cwd === effectiveCwd) continue;
        try {
          mcpHandle = doMerge(candidate.cwd, injectedMcpServers);
          effectiveCwd = candidate.cwd;
          announcePiWorkspace(emitter, chatSessionId, candidate, preferredCwd);
          break;
        } catch {
          mcpHandle = null;
        }
      }
      if (!mcpHandle) {
        // Last resort: keep Pi's built-in tools instead of failing the turn.
        const mcpPath = path.join(preferredCwd, ".pi", "mcp.json");
        emitter.warning(
          "pi-mcp-workspace",
          "Intelligent Terminal MCP is unavailable for this chat: "
          + `cannot write ${mcpPath} (${firstErr?.message || firstErr}). `
          + "Pi still runs with its built-in read/bash/edit/write tools; open this chat against a "
          + "writable project folder to enable Intelligent Terminal terminal tools.",
        );
      }
    }
  }

  // Project trust: JSON mode cannot prompt, so decide explicitly. Injected MCP
  // lives in the project `.pi/mcp.json`, which requires trust to load.
  const trustProjectFiles = mcpHandle
    ? true
    : (String(permissionMode || "confirm").toLowerCase() === "auto");

  const args = buildPiArgs({
    prompt,
    model,
    resumeSessionId,
    permissionMode,
    trustProjectFiles,
  });

  let child = null;
  let settled = false;
  const cleanup = () => {
    try { mcpHandle?.restore?.(); } catch { /* ignore */ }
  };

  try {
    child = spawnPiProcess(spawnImpl, cliPath, args, {
      cwd: effectiveCwd,
      env: env || process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
  } catch (err) {
    cleanup();
    emitter.emitError(formatPiErrorForUser(err?.message || String(err)));
    return { sessionId: state.sessionId };
  }

  const handleLine = (line) => {
    if (signal?.aborted) return;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    const fatal = translatePiEvent(record, emitter, state);
    if (fatal) state.failed = true;
  };

  const stdoutBuffer = createLineBuffer(handleLine);
  let stderrText = "";
  let stderrBytes = 0;
  let stderrTruncated = false;
  let stderrEnded = false;
  const stderrDecoder = new StringDecoder("utf8");

  child.stdout?.on("data", (chunk) => {
    if (signal?.aborted) return;
    try {
      stdoutBuffer.push(chunk);
    } catch (error) {
      if (!state.failed) {
        state.failed = true;
        emitter.emitError(formatPiErrorForUser(error?.message || String(error)));
      }
      signalPiProcessTree(child, "SIGKILL", forceKillImpl);
    }
  });
  child.stderr?.on("data", (chunk) => {
    if (signal?.aborted) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    const remaining = Math.max(0, MAX_PI_STDERR_CHARS - stderrBytes);
    const accepted = buffer.length <= remaining ? buffer : buffer.subarray(0, remaining);
    if (accepted.length > 0) stderrText += stderrDecoder.write(accepted);
    stderrBytes += accepted.length;
    if (accepted.length < buffer.length) stderrTruncated = true;
  });

  let abortHandler = null;
  let forceKillTimer = null;
  await new Promise((resolve) => {
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceKillTimer);
      if (!signal?.aborted) stdoutBuffer.flush();
      resolve();
    };
    child.on("error", (err) => {
      if (!state.failed && !signal?.aborted) {
        state.failed = true;
        emitter.emitError(formatPiErrorForUser(err?.message || String(err)));
      }
      finish();
    });
    child.on("close", (code) => {
      if (!stderrEnded) {
        stderrEnded = true;
        if (!stderrTruncated || stderrDecoder.lastNeed === 0) stderrText += stderrDecoder.end();
      }
      // Pi exits 0 for failed or aborted assistant responses; a nonzero exit
      // means the invocation itself threw, so surface stderr in that case.
      if (!state.failed && !signal?.aborted && code && code !== 0) {
        const stderr = stderrText.trim();
        state.failed = true;
        emitter.emitError(formatPiErrorForUser(stderr || `Pi exited with code ${code}`));
      }
      finish();
    });

    let terminationStarted = false;
    abortHandler = () => {
      if (settled || terminationStarted) return;
      terminationStarted = true;
      state.aborted = true;
      forceKillTimer = setTimeout(() => {
        if (settled) return;
        signalPiProcessTree(child, "SIGKILL", forceKillImpl);
        finish();
      }, Math.max(0, abortGraceMs));
      forceKillTimer.unref?.();
      signalPiProcessTree(child, "SIGTERM", forceKillImpl);
    };
    if (signal) {
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }
  });

  if (signal) signal.removeEventListener("abort", abortHandler);
  cleanup();
  closeReasoning(state, emitter);

  if (!state.failed && !state.aborted && !signal?.aborted) {
    emitter.emitDone();
  }

  return { sessionId: state.sessionId };
}

/**
 * Parse `pi --list-models` output. Columns are provider, model, context,
 * max-out, thinking, images, separated by two or more spaces.
 */
function parsePiListModelsOutput(stdout) {
  const models = [];
  const seen = new Set();
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^provider\s+model\b/i.test(trimmed)) continue;
    const columns = trimmed.split(/\s{2,}/);
    if (columns.length < 2) continue;
    const provider = columns[0].trim();
    const model = columns[1].trim();
    if (!provider || !model || /\s/.test(provider)) continue;
    const id = `${provider}/${model}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const thinking = /^yes$/i.test(columns[4] || "");
    models.push({
      id,
      name: model,
      description: provider,
      ...(thinking
        ? {
          thinkingLevels: [...PI_THINKING_LEVELS],
          defaultThinkingLevel: PI_DEFAULT_THINKING_LEVEL,
        }
        : {}),
    });
  }
  return models;
}

async function listPiModels({
  binPath,
  env,
  spawnImpl,
  abortController,
  signal,
  abortGraceMs = PI_ABORT_GRACE_MS,
  forceKillImpl,
} = {}) {
  const cliPath = String(binPath || "").trim();
  if (!cliPath) return { currentModelId: null, models: [] };
  const abortSignal = signal || abortController?.signal;
  if (abortSignal?.aborted) return { currentModelId: null, models: [] };

  return await new Promise((resolve) => {
    let stdout = "";
    let stdoutBytes = 0;
    let stdoutTruncated = false;
    let stdoutEnded = false;
    const stdoutDecoder = new StringDecoder("utf8");
    let settled = false;
    let abortHandler = null;
    let forceKillTimer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(forceKillTimer);
      if (abortSignal && abortHandler) abortSignal.removeEventListener("abort", abortHandler);
      resolve(value);
    };

    let child;
    try {
      child = spawnPiProcess(spawnImpl, cliPath, ["--list-models"], {
        env: env || process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch {
      finish({ currentModelId: null, models: [] });
      return;
    }

    child.stdout?.on("data", (chunk) => {
      if (abortSignal?.aborted) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const remaining = Math.max(0, MAX_PI_MODEL_STDOUT_CHARS - stdoutBytes);
      const accepted = buffer.length <= remaining ? buffer : buffer.subarray(0, remaining);
      if (accepted.length > 0) stdout += stdoutDecoder.write(accepted);
      stdoutBytes += accepted.length;
      if (accepted.length < buffer.length) stdoutTruncated = true;
    });
    child.on("error", () => finish({ currentModelId: null, models: [] }));
    child.on("close", () => {
      if (!stdoutEnded) {
        stdoutEnded = true;
        if (!stdoutTruncated || stdoutDecoder.lastNeed === 0) stdout += stdoutDecoder.end();
      }
      finish({ currentModelId: null, models: parsePiListModelsOutput(stdout) });
    });

    abortHandler = () => {
      if (settled) return;
      forceKillTimer = setTimeout(() => {
        if (settled) return;
        signalPiProcessTree(child, "SIGKILL", forceKillImpl);
        finish({ currentModelId: null, models: [] });
      }, Math.max(0, abortGraceMs));
      forceKillTimer.unref?.();
      signalPiProcessTree(child, "SIGTERM", forceKillImpl);
    };
    if (abortSignal) {
      if (abortSignal.aborted) abortHandler();
      else abortSignal.addEventListener("abort", abortHandler, { once: true });
    }
  });
}

module.exports = {
  MAX_PI_LINE_BYTES,
  INTELLIGENT_TERMINAL_MCP_NAME,
  PI_DEFAULT_THINKING_LEVEL,
  PI_READ_ONLY_TOOLS,
  PI_THINKING_LEVELS,
  buildPiArgs,
  createLineBuffer,
  formatPiErrorForUser,
  listPiModels,
  mergeWorkspacePiMcpJson,
  parsePiListModelsOutput,
  parsePiModelSelection,
  resetPiMcpMergeRefcountsForTests,
  resolvePiSpawnSpec,
  resolvePiWorkspaceCwd,
  runPiTurn,
  signalPiProcessTree,
  spawnPiProcess,
  translatePiEvent,
};
