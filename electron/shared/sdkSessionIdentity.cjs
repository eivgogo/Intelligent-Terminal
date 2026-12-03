"use strict";

const SDK_SESSION_ID_PREFIX = "intelligent-terminal-sdk-session:";

function normalizeCursorAuthMode(authMode) {
  return authMode === "cli-login" ? "cli-login" : authMode === "api-key" ? "api-key" : undefined;
}

function normalizeCursorCliMode(cliMode) {
  return cliMode === "ask" ? "ask" : cliMode === "agent" ? "agent" : undefined;
}

/**
 * Codex app-server | Grok acp/streaming-json | OpenCode http-v2 | default sdk.
 * OpenCode 1.x and 2.x must never share a resume id: the v2 server stores its
 * sessions in a different shape and rejects v1 ids (and vice versa).
 */
function normalizeSdkRuntime(runtime) {
  const raw = String(runtime || "").trim().toLowerCase();
  if (raw === "app-server") return "app-server";
  if (raw === "acp") return "acp";
  if (raw === "streaming-json" || raw === "cli" || raw === "headless") return "streaming-json";
  if (raw === "http-v2" || raw === "opencode-v2" || raw === "v2") return "http-v2";
  return "sdk";
}

function encodeSdkSessionIdentity(sessionId, sdkBackend, binPath, runtime = "sdk", authMode, cliMode) {
  if (!sessionId || !sdkBackend) return sessionId;
  const payload = {
    v: 1,
    id: sessionId,
    backend: sdkBackend,
    binPath: binPath || "",
    runtime: normalizeSdkRuntime(runtime),
  };
  const normalizedAuthMode = normalizeCursorAuthMode(authMode);
  if (normalizedAuthMode) payload.authMode = normalizedAuthMode;
  const normalizedCliMode = normalizeCursorCliMode(cliMode);
  if (normalizedCliMode) payload.cliMode = normalizedCliMode;
  return `${SDK_SESSION_ID_PREFIX}${encodeURIComponent(JSON.stringify(payload))}`;
}

function parseSdkSessionIdentity(value) {
  const raw = String(value || "").trim();
  if (!raw.startsWith(SDK_SESSION_ID_PREFIX)) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(raw.slice(SDK_SESSION_ID_PREFIX.length)));
    if (!parsed || parsed.v !== 1 || !parsed.id || !parsed.backend) return null;
    const authMode = normalizeCursorAuthMode(parsed.authMode);
    const cliMode = normalizeCursorCliMode(parsed.cliMode);
    return {
      ...parsed,
      runtime: normalizeSdkRuntime(parsed.runtime),
      ...(authMode ? { authMode } : {}),
      ...(cliMode ? { cliMode } : {}),
    };
  } catch {
    return null;
  }
}

module.exports = {
  SDK_SESSION_ID_PREFIX,
  encodeSdkSessionIdentity,
  normalizeCursorAuthMode,
  normalizeCursorCliMode,
  normalizeSdkRuntime,
  parseSdkSessionIdentity,
};
