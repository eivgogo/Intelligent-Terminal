const {
  clearTerminalDataSession,
  hasPluginPipelineIngressMarker,
} = require("./terminalDataBacklog.cjs");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { stageRendererFileToTemp } = require("./stageUploadFile.cjs");

function createPreloadApi(ctx) {
  const terminalDataBacklog = ctx.terminalDataBacklog || null;
  const displayDataListeners = ctx.displayDataListeners || new Map();
  const closedTerminalDataSessions = ctx.closedTerminalDataSessions || null;
  const globalSftpTransferListeners = ctx.globalSftpTransferListeners || new Set();
  const pluginContributionsChangedListeners = ctx.pluginContributionsChangedListeners || new Set();
  const uploadStageControllers = new Map();
  // Lightweight test contexts may omit this map; default so closeSession never throws.
  if (!ctx.moshSessionReadyListeners) {
    ctx.moshSessionReadyListeners = new Map();
  }
  const markTerminalDataSessionOpen = (sessionId) => {
    if (!sessionId) return;
    closedTerminalDataSessions?.delete?.(sessionId);
  };
  const markRequestedTerminalDataSessionOpen = (options) => {
    markTerminalDataSessionOpen(options?.sessionId);
  };
  const markTerminalDataSessionClosed = (sessionId) => {
    if (!sessionId) return;
    closedTerminalDataSessions?.add?.(sessionId);
    ctx.clearTerminalOutputSessionState?.(sessionId);
    clearTerminalDataSession({
      dataListeners: ctx.dataListeners,
      displayDataListeners,
      terminalDataBacklog,
    }, sessionId);
    ctx.terminalOutputPorts?.closeSession?.(sessionId);
  };
  const removeSessionListener = (listeners, sessionId, cb) => {
    const set = listeners?.get?.(sessionId);
    set?.delete(cb);
    if (set?.size === 0) listeners.delete(sessionId);
  };
  const clearSessionScopedTerminalListeners = (sessionId) => {
    ctx.telnetAutoLoginCompleteListeners?.delete?.(sessionId);
    ctx.telnetAutoLoginCancelledListeners?.delete?.(sessionId);
    ctx.moshSessionReadyListeners?.delete?.(sessionId);
    ctx.telnetEchoModeListeners?.delete?.(sessionId);
    ctx.authFailedListeners?.delete?.(sessionId);
  };
  const sanitizeInterruptTrace = (trace) => {
    if (!trace || typeof trace !== "object") return undefined;
    const priority = trace.rendererPriority && typeof trace.rendererPriority === "object"
      ? {
          sessionId: typeof trace.rendererPriority.sessionId === "string" ? trace.rendererPriority.sessionId : null,
          backlogBytes: Number(trace.rendererPriority.backlogBytes) || 0,
          writeQueueDepth: Number(trace.rendererPriority.writeQueueDepth) || 0,
          deferredAckBytes: Number(trace.rendererPriority.deferredAckBytes) || 0,
          ackAfterInputBytes: Number(trace.rendererPriority.ackAfterInputBytes) || 0,
          scheduledBackendResume: Boolean(trace.rendererPriority.scheduledBackendResume),
          skippedReason: typeof trace.rendererPriority.skippedReason === "string" ? trace.rendererPriority.skippedReason : undefined,
        }
      : undefined;
    return {
      debug: trace.debug === true,
      traceId: typeof trace.traceId === "string" ? trace.traceId.slice(0, 128) : undefined,
      source: typeof trace.source === "string" ? trace.source.slice(0, 80) : undefined,
      sessionId: typeof trace.sessionId === "string" ? trace.sessionId : undefined,
      rendererKeyAt: Number.isFinite(trace.rendererKeyAt) ? trace.rendererKeyAt : undefined,
      rendererSendAt: Number.isFinite(trace.rendererSendAt) ? trace.rendererSendAt : undefined,
      rendererStatus: typeof trace.rendererStatus === "string" ? trace.rendererStatus.slice(0, 40) : undefined,
      rendererHasSelection: trace.rendererHasSelection === true,
      rendererPriority: priority,
    };
  };
  const sanitizeKittyKeyboardModeState = (value) => {
    if (!value || typeof value !== "object") return undefined;
    const flags = (input) => Number.isFinite(input) ? Math.max(0, Math.floor(input)) & 31 : 0;
    const stack = (input) => Array.isArray(input)
      ? input.slice(-32).map(flags)
      : [];
    return {
      mainFlags: flags(value.mainFlags),
      alternateFlags: flags(value.alternateFlags),
      mainStack: stack(value.mainStack),
      alternateStack: stack(value.alternateStack),
      alternateScreenActive: value.alternateScreenActive === true,
    };
  };
  with (ctx) {
    return {
  getPluginRuntimeStatus: () => ipcRenderer.invoke("intelligent-terminal:plugins:status"),
  listPlugins: () => ipcRenderer.invoke("intelligent-terminal:plugins:list"),
  installPluginPackage: (archivePath, options) => ipcRenderer.invoke("intelligent-terminal:plugins:install", {
    archivePath,
    enable: options?.enable === true,
  }),
  setPluginEnabled: (pluginId, enabled) => ipcRenderer.invoke("intelligent-terminal:plugins:set-enabled", {
    pluginId,
    enabled: enabled === true,
  }),
  restartPlugin: (pluginId) => ipcRenderer.invoke("intelligent-terminal:plugins:restart", { pluginId }),
  uninstallPlugin: (pluginId) => ipcRenderer.invoke("intelligent-terminal:plugins:uninstall", { pluginId }),
  getPluginContributions: (options) => ipcRenderer.invoke("intelligent-terminal:plugins:contributions", options ?? {}),
  getPluginContributionIcon: (pluginId, icon) => ipcRenderer.invoke("intelligent-terminal:plugins:contribution-icon", { pluginId, icon }),
  executePluginCommand: (command, args, context) => ipcRenderer.invoke("intelligent-terminal:plugins:execute-command", {
    command,
    ...(args === undefined ? {} : { args }),
    ...(context === undefined ? {} : { context }),
  }),
  updatePluginSetting: (pluginId, settingId, value, scopeId) => ipcRenderer.invoke(
    "intelligent-terminal:plugins:update-setting",
    { pluginId, settingId, value, ...(scopeId === undefined ? {} : { scopeId }) },
  ),
  resetPluginSetting: (pluginId, settingId, scopeId) => ipcRenderer.invoke(
    "intelligent-terminal:plugins:reset-setting",
    { pluginId, settingId, ...(scopeId === undefined ? {} : { scopeId }) },
  ),
  setPluginEnvironment: (environment) => ipcRenderer.invoke("intelligent-terminal:plugins:set-environment", environment),
  listPluginTerminalProviders: (options) => ipcRenderer.invoke("intelligent-terminal:plugins:terminal-providers", options ?? {}),
  providePluginTerminal: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:terminal-provide", request),
  cancelPluginTerminalRequest: (requestId) => ipcRenderer.invoke("intelligent-terminal:plugins:terminal-cancel", { requestId }),
  publishPluginTerminalSessionEvent: (event) => ipcRenderer.invoke("intelligent-terminal:plugins:terminal-session-event", event),
  listPluginExtensionProviders: (options) => ipcRenderer.invoke("intelligent-terminal:plugins:extension-providers", options ?? {}),
  updatePluginCredentialCatalog: (entries) => ipcRenderer.invoke(
    "intelligent-terminal:plugins:credential-catalog-update",
    { entries },
  ),
  invokePluginExtensionProvider: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:extension-invoke", {
    requestId: request?.requestId ?? randomUUID(),
    ...request,
  }),
  cancelPluginExtensionRequest: (requestId) => ipcRenderer.invoke("intelligent-terminal:plugins:extension-cancel", { requestId }),
  pluginSyncConnect: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-connect", { ...request, requestId });
  },
  pluginSyncDisconnect: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-disconnect", { ...request, requestId });
  },
  pluginSyncGetAccount: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-get-account", { ...request, requestId });
  },
  pluginSyncGetCapabilities: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-get-capabilities", { ...request, requestId });
  },
  pluginSyncReadObject: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-read-object", { ...request, requestId });
  },
  pluginSyncReadChunk: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:sync-read-chunk", request),
  pluginSyncWriteObject: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-write-object", { ...request, requestId });
  },
  pluginSyncWriteBegin: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-write-begin", { ...request, requestId });
  },
  pluginSyncWriteChunk: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:sync-write-chunk", request),
  pluginSyncWriteCommit: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:sync-write-commit", request),
  pluginSyncDeleteObject: (request) => {
    const requestId = typeof request?.requestId === "string" && request.requestId
      ? request.requestId
      : randomUUID();
    return ipcRenderer.invoke("intelligent-terminal:plugins:sync-delete-object", { ...request, requestId });
  },
  pluginSyncPutSecret: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:sync-put-secret", request ?? {}),
  pluginSyncDeleteSecrets: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:sync-delete-secrets", request ?? {}),
  pluginSyncRestoreSecrets: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:sync-restore-secrets", request ?? {}),
  collectPluginSyncSidecars: () => ipcRenderer.invoke("intelligent-terminal:plugins:sync-sidecars-collect", {}),
  applyPluginSyncSidecars: (bundle) => ipcRenderer.invoke("intelligent-terminal:plugins:sync-sidecars-apply", bundle ?? { version: 1, entries: [] }),
  /** True only when the main-process plugin host wired a sidecar service. */
  pluginHostReady: () => {
    try {
      return ipcRenderer.sendSync("intelligent-terminal:plugins:host-available-sync") === true;
    } catch {
      return false;
    }
  },
  startPluginConnection: async (request) => {
    markRequestedTerminalDataSessionOpen(request);
    const result = await ipcRenderer.invoke("intelligent-terminal:plugins:connection-start", {
      requestId: request?.requestId ?? randomUUID(),
      ...request,
    });
    markTerminalDataSessionOpen(result?.sessionId);
    return result;
  },
  writePluginConnection: (sessionId, data) => ipcRenderer.invoke("intelligent-terminal:plugins:connection-write", { sessionId, data }),
  controlPluginConnection: (sessionId, operation, payload) => ipcRenderer.invoke(
    "intelligent-terminal:plugins:connection-control",
    { sessionId, operation, payload: payload ?? {} },
  ),
  detectPluginImporter: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:importer-detect", {
    requestId: request?.requestId ?? randomUUID(),
    ...request,
  }),
  selectPluginImporterFile: () => ipcRenderer.invoke("intelligent-terminal:plugins:importer-select-file", {}),
  releasePluginImporterFile: (selectionToken) => ipcRenderer.invoke(
    "intelligent-terminal:plugins:importer-release-file",
    { selectionToken },
  ),
  parsePluginImporterFile: (request) => ipcRenderer.invoke("intelligent-terminal:plugins:importer-parse-file", {
    requestId: request?.requestId ?? randomUUID(),
    ...request,
  }),
  onPluginImporterProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:plugins:importer-progress", listener);
    return () => ipcRenderer.removeListener("intelligent-terminal:plugins:importer-progress", listener);
  },
  respondPluginAuthenticationChallenge: (response) => ipcRenderer.invoke(
    "intelligent-terminal:plugins:authentication-respond",
    response,
  ),
  onPluginAuthenticationChallenge: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:plugins:authentication-challenge", listener);
    return () => ipcRenderer.removeListener("intelligent-terminal:plugins:authentication-challenge", listener);
  },
  onPluginConnectionData: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:plugins:connection-data", listener);
    return () => ipcRenderer.removeListener("intelligent-terminal:plugins:connection-data", listener);
  },
  onPluginConnectionClosed: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:plugins:connection-closed", listener);
    return () => ipcRenderer.removeListener("intelligent-terminal:plugins:connection-closed", listener);
  },
  openPluginView: (payload) => ipcRenderer.invoke("intelligent-terminal:plugins:open-view", payload),
  closePluginView: (instanceId) => ipcRenderer.invoke("intelligent-terminal:plugins:close-view", { instanceId }),
  setPluginViewBounds: (instanceId, bounds) => ipcRenderer.invoke("intelligent-terminal:plugins:set-view-bounds", { instanceId, bounds }),
  setPluginViewVisibility: (instanceId, visible) => ipcRenderer.invoke("intelligent-terminal:plugins:set-view-visibility", {
    instanceId,
    visible: visible === true,
  }),
  postPluginViewMessage: (instanceId, message) => ipcRenderer.invoke("intelligent-terminal:plugins:view-message", { instanceId, message }),
  onPluginContributionsChanged: (callback) => {
    pluginContributionsChangedListeners.add(callback);
    return () => pluginContributionsChangedListeners.delete(callback);
  },
  onPluginViewMessage: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:plugins:view-message-posted", listener);
    return () => ipcRenderer.removeListener("intelligent-terminal:plugins:view-message-posted", listener);
  },
  onPluginViewClosed: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:plugins:view-closed", listener);
    return () => ipcRenderer.removeListener("intelligent-terminal:plugins:view-closed", listener);
  },
  getPluginScopeCatalog: () => ipcRenderer.invoke("intelligent-terminal:plugins:get-scope-catalog"),
  setPluginScopeCatalog: (catalog) => ipcRenderer.invoke("intelligent-terminal:plugins:set-scope-catalog", catalog),
  onPluginScopeCatalogChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:plugins:scope-catalog-changed", listener);
    return () => ipcRenderer.removeListener("intelligent-terminal:plugins:scope-catalog-changed", listener);
  },
  getWindowsPtyInfo: () => {
    if (process.platform !== "win32") {
      return null;
    }

    const releaseParts = os.release().split(".");
    const buildNumber = Number.parseInt(releaseParts[2] || "", 10);
    const hasBuildNumber = Number.isFinite(buildNumber);
    const backend =
      hasBuildNumber && buildNumber < 18309 ? "winpty" : "conpty";

    return hasBuildNumber ? { backend, buildNumber } : { backend };
  },
  startSSHSession: async (options) => {
    markRequestedTerminalDataSessionOpen(options);
    const result = await ipcRenderer.invoke("intelligent-terminal:start", options);
    markTerminalDataSessionOpen(result?.sessionId);
    return result.sessionId;
  },
  startTelnetSession: async (options) => {
    markRequestedTerminalDataSessionOpen(options);
    const result = await ipcRenderer.invoke("intelligent-terminal:telnet:start", options);
    markTerminalDataSessionOpen(result?.sessionId);
    return result.sessionId;
  },
  startMoshSession: async (options) => {
    markRequestedTerminalDataSessionOpen(options);
    const result = await ipcRenderer.invoke("intelligent-terminal:mosh:start", options);
    markTerminalDataSessionOpen(result?.sessionId);
    return result.sessionId;
  },
  startEtSession: async (options) => {
    markRequestedTerminalDataSessionOpen(options);
    const result = await ipcRenderer.invoke("intelligent-terminal:et:start", options);
    markTerminalDataSessionOpen(result?.sessionId);
    return result.sessionId;
  },
  startLocalSession: async (options) => {
    markRequestedTerminalDataSessionOpen(options);
    const result = await ipcRenderer.invoke("intelligent-terminal:local:start", options || {});
    markTerminalDataSessionOpen(result?.sessionId);
    return result.sessionId;
  },
  startSerialSession: async (options) => {
    markRequestedTerminalDataSessionOpen(options);
    const result = await ipcRenderer.invoke("intelligent-terminal:serial:start", options);
    markTerminalDataSessionOpen(result?.sessionId);
    return result.sessionId;
  },
  listSerialPorts: async () => {
    return ipcRenderer.invoke("intelligent-terminal:serial:list");
  },
  sendSerialYmodem: async (sessionId, filePath) => {
    return ipcRenderer.invoke("intelligent-terminal:serial:ymodem-send", { sessionId, filePath });
  },
  receiveSerialYmodem: async (sessionId, destinationDir) => {
    return ipcRenderer.invoke("intelligent-terminal:serial:ymodem-receive", { sessionId, destinationDir });
  },
  getDefaultShell: async () => {
    return ipcRenderer.invoke("intelligent-terminal:local:defaultShell");
  },
  discoverShells: () => ipcRenderer.invoke("intelligent-terminal:shells:discover"),
  validatePath: async (path, type) => {
    return ipcRenderer.invoke("intelligent-terminal:local:validatePath", { path, type });
  },
  writeToSession: (sessionId, data, options) => {
    const lineDelayMs = Number(options?.lineDelayMs);
    ipcRenderer.send("intelligent-terminal:write", {
      sessionId,
      data,
      automated: Boolean(options?.automated),
      sensitive: options?.sensitive === true,
      lineDelayMs: Number.isFinite(lineDelayMs) && lineDelayMs > 0 ? lineDelayMs : undefined,
      logRewrite: options?.logRewrite && typeof options.logRewrite === "object"
        ? {
            sentCommand: String(options.logRewrite.sentCommand ?? ""),
            displayCommand: String(options.logRewrite.displayCommand ?? ""),
          }
        : undefined,
    });
  },
  interruptSession: (sessionId, trace) => {
    const sanitizedTrace = sanitizeInterruptTrace(trace);
    if (ctx.terminalUrgentInputPorts?.postInterrupt?.(sessionId, sanitizedTrace)) {
      return;
    }
    ipcRenderer.send("intelligent-terminal:interrupt", { sessionId, trace: sanitizedTrace });
  },
  execCommand: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:exec", options);
  },
  getSessionPwd: async (sessionId, options) => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:pwd", {
      sessionId,
      allowHomeFallback: options?.allowHomeFallback,
      allowLoginShellFallback: options?.allowLoginShellFallback,
      timeoutMs: options?.timeoutMs,
    });
  },
  getSessionRemoteInfo: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:remoteInfo", { sessionId });
  },
  getSessionDistroInfo: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:distroInfo", { sessionId });
  },
  getServerStats: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:stats", { sessionId });
  },
  probeSystemCapabilities: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:probeCapabilities", { sessionId });
  },
  listSystemProcesses: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listProcesses", { sessionId });
  },
  signalSystemProcess: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:signalProcess", options);
  },
  setupOsc7Tracking: async (sessionId, command) => {
    return ipcRenderer.invoke("intelligent-terminal:system:setupOsc7Tracking", { sessionId, command });
  },
  listTmuxSessions: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listTmuxSessions", { sessionId });
  },
  createTmuxSession: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:createTmuxSession", options);
  },
  listTmuxWindows: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listTmuxWindows", options);
  },
  listTmuxPanes: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listTmuxPanes", options);
  },
  listTmuxClients: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listTmuxClients", options);
  },
  tmuxAction: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:tmuxAction", options);
  },
  listDockerContainers: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listDockerContainers", { sessionId });
  },
  listDockerImages: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listDockerImages", { sessionId });
  },
  getDockerStats: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:dockerStats", options);
  },
  listAccelerators: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listAccelerators", { sessionId });
  },
  listListeningPorts: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listListeningPorts", { sessionId });
  },
  listSystemServices: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:system:listSystemServices", { sessionId });
  },
  systemServiceAction: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:systemServiceAction", options);
  },
  dockerInspect: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:dockerInspect", options);
  },
  dockerImageInspect: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:dockerImageInspect", options);
  },
  dockerAction: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:dockerAction", options);
  },
  dockerImageAction: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:system:dockerImageAction", options);
  },
  openTerminalPopup: async (payload) => {
    return ipcRenderer.invoke("intelligent-terminal:window:openTerminalPopup", payload);
  },
  logDiagnostic: async (payload) => {
    return ipcRenderer.invoke("intelligent-terminal:diagnostics:log", payload);
  },
  onTerminalPopupConfig: (cb) => {
    terminalPopupConfigState.listeners.add(cb);
    const replay = terminalPopupConfigState.pending ?? terminalPopupConfigState.lastPayload;
    if (replay) {
      // Drain the one-shot pending slot once a live subscriber exists, but keep
      // lastPayload so remounts (AppLockGate delay, StrictMode) can resubscribe
      // and still receive the one-shot main post-loadURL payload.
      terminalPopupConfigState.pending = null;
      queueMicrotask(() => {
        try {
          cb(replay);
        } catch (err) {
          console.error("Terminal popup config callback failed", err);
        }
      });
    }
    return () => terminalPopupConfigState.listeners.delete(cb);
  },
  readRemoteHistory: async (sessionId, limit) => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:readRemoteHistory", { sessionId, limit });
  },
  generateKeyPair: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:key:generate", options);
  },
  checkSshAgent: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:check-agent", options);
  },
  getDefaultKeys: async () => {
    return ipcRenderer.invoke("intelligent-terminal:ssh:get-default-keys");
  },
  resizeSession: (sessionId, cols, rows) => {
    ipcRenderer.send("intelligent-terminal:resize", { sessionId, cols, rows });
  },
  clearSessionPtyBuffer: (sessionId) => {
    if (!sessionId) return;
    ipcRenderer.send("intelligent-terminal:pty:clear", { sessionId });
  },
  setSessionFlowPaused: (sessionId, paused) => {
    ipcRenderer.send("intelligent-terminal:flow", { sessionId, paused: Boolean(paused) });
  },
  setSessionFlowPausedAndWait: (sessionId, paused) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:setFlowPausedAndWait", {
      sessionId,
      paused: Boolean(paused),
    }),
  acquireSessionFlowPauseLease: (sessionId) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:acquireFlowPauseLease", { sessionId }),
  waitSessionFlowPauseLease: (sessionId, leaseId) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:waitFlowPauseLease", { sessionId, leaseId }),
  releaseSessionFlowPauseLease: (sessionId, leaseId, options) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:releaseFlowPauseLease", {
      sessionId,
      leaseId,
      keepPaused: options?.keepPaused === true,
    }),
  onTerminalOutputDrainRequest: (sessionId, cb) => {
    const listeners = ctx.terminalOutputDrainListeners;
    if (!listeners.has(sessionId)) listeners.set(sessionId, new Set());
    listeners.get(sessionId).add(cb);
    return () => {
      const set = listeners.get(sessionId);
      set?.delete(cb);
      if (set?.size === 0) listeners.delete(sessionId);
    };
  },
  respondTerminalOutputDrain: (requestId) => {
    ipcRenderer.send("intelligent-terminal:terminal:output-drain-response", { requestId });
  },
  notifyTerminalSessionDisplayReady: (sessionId) => {
    ipcRenderer.send("intelligent-terminal:terminal:display-ready", { sessionId });
  },
  ackSessionFlow: (sessionId, bytes) => {
    if (!sessionId || !Number.isFinite(bytes) || bytes <= 0) return;
    ipcRenderer.send("intelligent-terminal:flow:ack", { sessionId, bytes });
  },
  closeSession: async (sessionId, options) => {
    const payload = {
      sessionId,
      ...(Number.isFinite(options?.bootEpoch) ? { bootEpoch: Number(options.bootEpoch) } : {}),
      ...(options?.retainOwnership === true ? { retainOwnership: true } : {}),
    };
    const epochScoped = Number.isFinite(options?.bootEpoch);
    // Unscoped closes keep the historical sync listener teardown so reconnect
    // paths that fire-and-forget closeSession still drop stale handlers.
    // Epoch-scoped closes are only used to dispose a superseded backend owner;
    // they must never clear preload listeners for the shared sessionId, because
    // a replacement boot may already have registered readiness/auto-login hooks.
    if (!epochScoped) {
      markTerminalDataSessionClosed(sessionId);
      clearSessionScopedTerminalListeners(sessionId);
    }
    try {
      await ipcRenderer.invoke("intelligent-terminal:close:await", payload);
    } catch {
      ipcRenderer.send("intelligent-terminal:close", payload);
    }
  },
  rebindTerminalSessionOutput: (sessionId, authorization) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:rebindOutput", { sessionId, authorization }),
  restoreTerminalSessionOutput: (sessionId, webContentsId, authorization) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:restoreOutput", { sessionId, webContentsId, authorization }),
  requestTerminalSessionSnapshot: (sessionId, authorization) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:requestSnapshot", { sessionId, authorization }),
  onTerminalSessionSnapshotRequest: (cb) => {
    const handler = (_event, payload) => {
      try {
        cb?.(payload);
      } catch {
        // Provider failures must not break the main process request.
      }
    };
    ipcRenderer.on("intelligent-terminal:terminal:snapshot-request", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:terminal:snapshot-request", handler);
  },
  respondTerminalSessionSnapshot: (
    requestId,
    snapshot,
    kittyKeyboardModeState,
    kittyKeyboardProtocolEnabled,
    passwordPromptActive,
    cwd,
    title,
  ) => {
    ipcRenderer.send("intelligent-terminal:terminal:snapshot-response", {
      requestId,
      snapshot: typeof snapshot === "string" ? snapshot : "",
      kittyKeyboardModeState: sanitizeKittyKeyboardModeState(kittyKeyboardModeState),
      kittyKeyboardProtocolEnabled: typeof kittyKeyboardProtocolEnabled === "boolean"
        ? kittyKeyboardProtocolEnabled
        : undefined,
      passwordPromptActive: typeof passwordPromptActive === "boolean"
        ? passwordPromptActive
        : undefined,
      cwd: cwd === null ? null : typeof cwd === "string" ? cwd : undefined,
      title: title === null ? null : typeof title === "string" ? title : undefined,
    });
  },
  applyTerminalSessionSnapshot: (sessionId, snapshot, context, authorization) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:applySnapshot", {
      sessionId,
      snapshot: typeof snapshot === "string" ? snapshot : "",
      contextSnapshot: typeof context?.contextSnapshot === "string" ? context.contextSnapshot : "",
      contextViewportSnapshot: typeof context?.contextViewportSnapshot === "string"
        ? context.contextViewportSnapshot
        : "",
      contextScrollbackSnapshot: typeof context?.contextScrollbackSnapshot === "string"
        ? context.contextScrollbackSnapshot
        : "",
      alternateScreen: context?.alternateScreen === true,
      kittyKeyboardModeState: sanitizeKittyKeyboardModeState(context?.kittyKeyboardModeState),
      kittyKeyboardProtocolEnabled: typeof context?.kittyKeyboardProtocolEnabled === "boolean"
        ? context.kittyKeyboardProtocolEnabled
        : undefined,
      passwordPromptActive: typeof context?.passwordPromptActive === "boolean"
        ? context.passwordPromptActive
        : undefined,
      cwd: context?.cwd === null ? null : typeof context?.cwd === "string" ? context.cwd : undefined,
      title: context?.title === null ? null : typeof context?.title === "string" ? context.title : undefined,
      authorization,
    }),
  markAttachPopupClosePrepared: (sessionId, authorization) =>
    ipcRenderer.invoke("intelligent-terminal:terminal:markAttachClosePrepared", { sessionId, authorization }),
  onTerminalPopupPrepareClose: (cb) => {
    const handler = (_event, payload) => cb?.(payload);
    ipcRenderer.on("intelligent-terminal:terminal-popup:prepare-close", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:terminal-popup:prepare-close", handler);
  },
  onTerminalSessionApplySnapshot: (cb) => {
    const handler = (_event, payload) => {
      Promise.resolve().then(() => cb?.(payload)).then(
        (handled) => {
          if (handled !== true) return;
          ipcRenderer.send("intelligent-terminal:terminal:apply-snapshot-response", {
            requestId: payload?.requestId,
            success: true,
          });
        },
        (err) => ipcRenderer.send("intelligent-terminal:terminal:apply-snapshot-response", {
          requestId: payload?.requestId,
          success: false,
          error: err?.message || String(err),
        }),
      );
    };
    ipcRenderer.on("intelligent-terminal:terminal:apply-snapshot", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:terminal:apply-snapshot", handler);
  },
  setSessionEncoding: async (sessionId, encoding) => {
    // Try the SSH handler first; it returns { ok: false } for non-SSH
    // sessions (no session.stream). Telnet and serial sessions fall
    // through to terminalBridge's handler.
    const ssh = await ipcRenderer.invoke("intelligent-terminal:ssh:setEncoding", { sessionId, encoding });
    if (ssh?.ok) return ssh;
    return ipcRenderer.invoke("intelligent-terminal:terminal:setEncoding", { sessionId, encoding });
  },
  onZmodemEvent: (sessionId, cb) => {
    if (!zmodemListeners.has(sessionId)) zmodemListeners.set(sessionId, new Set());
    zmodemListeners.get(sessionId).add(cb);
    return () => {
      const set = zmodemListeners.get(sessionId);
      if (!set) return;
      set.delete(cb);
      if (set.size === 0) zmodemListeners.delete(sessionId);
    };
  },
  cancelZmodem: (sessionId, options) => {
    ipcRenderer.send("intelligent-terminal:zmodem:cancel", { sessionId, options });
  },
  startZmodemDragDropUpload: (sessionId, files, uploadCommand) => {
    return ipcRenderer.invoke("intelligent-terminal:zmodem:drag-drop-upload", {
      sessionId,
      files,
      uploadCommand,
    });
  },
  onZmodemOverwriteRequest: (sessionId, cb) => {
    if (!zmodemOverwriteListeners.has(sessionId)) zmodemOverwriteListeners.set(sessionId, new Set());
    zmodemOverwriteListeners.get(sessionId).add(cb);
    return () => {
      const set = zmodemOverwriteListeners.get(sessionId);
      if (!set) return;
      set.delete(cb);
      if (set.size === 0) zmodemOverwriteListeners.delete(sessionId);
    };
  },
  respondZmodemOverwrite: (payload) => {
    ipcRenderer.send("intelligent-terminal:zmodem:overwrite-response", payload);
  },
  onSessionData: (sessionId, cb, options) => {
    const replayBacklog = options?.replayBacklog === true;
    if (!dataListeners.has(sessionId)) dataListeners.set(sessionId, new Set());
    dataListeners.get(sessionId).add(cb);
    if (replayBacklog) {
      if (!displayDataListeners.has(sessionId)) displayDataListeners.set(sessionId, new Set());
      displayDataListeners.get(sessionId).add(cb);
      const pendingEntry = terminalDataBacklog?.takeEntry?.(sessionId)
        ?? { data: terminalDataBacklog?.take?.(sessionId) || "", meta: undefined };
      if (pendingEntry.data || hasPluginPipelineIngressMarker(pendingEntry.meta)) {
        try {
          cb(pendingEntry.data, pendingEntry.meta);
        } catch (err) {
          console.error("Data callback failed", err);
        }
      }
    }
    return () => {
      const dataSet = dataListeners.get(sessionId);
      dataSet?.delete(cb);
      if (dataSet?.size === 0) dataListeners.delete(sessionId);

      if (!replayBacklog) return;
      const displaySet = displayDataListeners.get(sessionId);
      displaySet?.delete(cb);
      if (displaySet?.size === 0) displayDataListeners.delete(sessionId);
    };
  },
  onSessionExit: (sessionId, cb) => {
    if (!exitListeners.has(sessionId)) exitListeners.set(sessionId, new Set());
    exitListeners.get(sessionId).add(cb);
    return () => {
      const set = exitListeners.get(sessionId);
      set?.delete(cb);
      if (set?.size === 0) exitListeners.delete(sessionId);
    };
  },
  onTelnetAutoLoginComplete: (sessionId, cb) => {
    if (!telnetAutoLoginCompleteListeners.has(sessionId)) {
      telnetAutoLoginCompleteListeners.set(sessionId, new Set());
    }
    telnetAutoLoginCompleteListeners.get(sessionId).add(cb);
    return () => removeSessionListener(telnetAutoLoginCompleteListeners, sessionId, cb);
  },
  onTelnetAutoLoginCancelled: (sessionId, cb) => {
    if (!telnetAutoLoginCancelledListeners.has(sessionId)) {
      telnetAutoLoginCancelledListeners.set(sessionId, new Set());
    }
    telnetAutoLoginCancelledListeners.get(sessionId).add(cb);
    return () => removeSessionListener(telnetAutoLoginCancelledListeners, sessionId, cb);
  },
  onMoshSessionReady: (sessionId, cb) => {
    if (!moshSessionReadyListeners.has(sessionId)) {
      moshSessionReadyListeners.set(sessionId, new Set());
    }
    moshSessionReadyListeners.get(sessionId).add(cb);
    return () => removeSessionListener(moshSessionReadyListeners, sessionId, cb);
  },
  onTelnetEchoMode: (sessionId, cb) => {
    if (!telnetEchoModeListeners.has(sessionId)) {
      telnetEchoModeListeners.set(sessionId, new Set());
    }
    telnetEchoModeListeners.get(sessionId).add(cb);
    return () => removeSessionListener(telnetEchoModeListeners, sessionId, cb);
  },
  getTelnetEchoMode: (sessionId) =>
    ipcRenderer.invoke("intelligent-terminal:telnet:getEchoMode", { sessionId }),
  onAuthFailed: (sessionId, cb) => {
    if (!authFailedListeners.has(sessionId)) authFailedListeners.set(sessionId, new Set());
    authFailedListeners.get(sessionId).add(cb);
    return () => removeSessionListener(authFailedListeners, sessionId, cb);
  },
  // Keyboard-interactive authentication (2FA/MFA)
  onKeyboardInteractive: (cb) => {
    keyboardInteractiveListeners.add(cb);
    return () => keyboardInteractiveListeners.delete(cb);
  },
  onKeyboardInteractiveCancelled: (cb) => {
    keyboardInteractiveCancelledListeners.add(cb);
    return () => keyboardInteractiveCancelledListeners.delete(cb);
  },
  respondKeyboardInteractive: async (requestId, responses, cancelled = false) => {
    return ipcRenderer.invoke("intelligent-terminal:keyboard-interactive:respond", {
      requestId,
      responses,
      cancelled,
    });
  },
  onHostKeyVerification: (cb) => {
    hostKeyVerificationListeners.add(cb);
    return () => hostKeyVerificationListeners.delete(cb);
  },
  respondHostKeyVerification: async (requestId, accept, addToKnownHosts = false) => {
    return ipcRenderer.invoke("intelligent-terminal:host-key:respond", {
      requestId,
      accept,
      addToKnownHosts,
    });
  },
  // Passphrase request for encrypted SSH keys
  onPassphraseRequest: (cb) => {
    passphraseListeners.add(cb);
    return () => passphraseListeners.delete(cb);
  },
  respondPassphrase: async (requestId, passphrase, cancelled = false) => {
    return ipcRenderer.invoke("intelligent-terminal:passphrase:respond", {
      requestId,
      passphrase,
      cancelled,
    });
  },
  respondPassphraseSkip: async (requestId) => {
    return ipcRenderer.invoke("intelligent-terminal:passphrase:respond", {
      requestId,
      passphrase: '',
      skipped: true,
    });
  },
  onPassphraseTimeout: (cb) => {
    passphraseTimeoutListeners.add(cb);
    return () => passphraseTimeoutListeners.delete(cb);
  },
  onPassphraseCancelled: (cb) => {
    passphraseCancelledListeners.add(cb);
    return () => passphraseCancelledListeners.delete(cb);
  },
  onPassphraseAuthFailed: (cb) => {
    passphraseAuthFailedListeners.add(cb);
    return () => passphraseAuthFailedListeners.delete(cb);
  },
  openSftp: async (options) => {
      const result = await ipcRenderer.invoke("intelligent-terminal:sftp:open", options);
      return result.sftpId;
    },
  openSftpForSession: async (sessionId, options) => {
    const result = await ipcRenderer.invoke("intelligent-terminal:sftp:openForSession", {
      ...(options || {}),
      sessionId,
      expectedEndpoint: options,
    });
    return result.sftpId;
  },
  listSftp: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:list", { sftpId, path, encoding });
  },
  realpathSftp: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:realpath", { sftpId, path, encoding });
  },
  readSftp: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:read", { sftpId, path, encoding });
  },
  readSftpBinary: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:readBinary", { sftpId, path, encoding });
  },
  writeSftp: async (sftpId, path, content, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:write", { sftpId, path, content, encoding });
  },
  writeSftpBinary: async (sftpId, path, content, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:writeBinary", { sftpId, path, content, encoding });
  },
  closeSftp: async (sftpId) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:close", { sftpId });
  },
  retainSftpTransferSession: async (sftpId, leaseId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:retain-sftp-session", { sftpId, leaseId });
  },
  releaseSftpTransferSession: async (sftpId, leaseId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:release-sftp-session", { sftpId, leaseId });
  },
  mkdirSftp: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:mkdir", { sftpId, path, encoding });
  },
  deleteSftp: async (sftpId, path, encoding, expectedType) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:delete", { sftpId, path, encoding, expectedType });
  },
  renameSftp: async (sftpId, oldPath, newPath, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:rename", { sftpId, oldPath, newPath, encoding });
  },
  statSftp: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:stat", { sftpId, path, encoding });
  },
  lstatSftp: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:lstat", { sftpId, path, encoding });
  },
  chmodSftp: async (sftpId, path, mode, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:chmod", { sftpId, path, mode, encoding });
  },
  extractSftpArchive: async (sftpId, path, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:extract", { sftpId, path, encoding });
  },
  getSftpHomeDir: async (sftpId, encoding) => {
    return ipcRenderer.invoke("intelligent-terminal:sftp:homeDir", { sftpId, encoding });
  },
  // Local filesystem operations
  listLocalDir: async (path) => {
    return ipcRenderer.invoke("intelligent-terminal:local:list", { path });
  },
  readLocalFile: async (path, options) => {
    return ipcRenderer.invoke("intelligent-terminal:local:read", {
      path,
      maxBytes: options?.maxBytes,
    });
  },
  writeLocalFile: async (path, content) => {
    return ipcRenderer.invoke("intelligent-terminal:local:write", { path, content });
  },
  deleteLocalFile: async (path, expectedType) => {
    return ipcRenderer.invoke("intelligent-terminal:local:delete", { path, expectedType });
  },
  renameLocalFile: async (oldPath, newPath) => {
    return ipcRenderer.invoke("intelligent-terminal:local:rename", { oldPath, newPath });
  },
  extractLocalArchive: async (path) => {
    return ipcRenderer.invoke("intelligent-terminal:local:extract", { path });
  },
  mkdirLocal: async (path) => {
    return ipcRenderer.invoke("intelligent-terminal:local:mkdir", { path });
  },
  statLocal: async (path) => {
    return ipcRenderer.invoke("intelligent-terminal:local:stat", { path });
  },
  lstatLocal: async (path) => {
    return ipcRenderer.invoke("intelligent-terminal:local:lstat", { path });
  },
  listLocalTree: async (path, options = {}) => {
    const onProgress = typeof options?.onProgress === "function" ? options.onProgress : null;
    const onEntries = typeof options?.onEntries === "function" ? options.onEntries : null;
    const token = typeof options?.scanId === "string" && options.scanId
      ? options.scanId
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const progressChannel = onProgress
      ? `intelligent-terminal:local:tree-progress:${token}`
      : undefined;
    const entriesChannel = onEntries
      ? `intelligent-terminal:local:tree-entries:${token}`
      : undefined;
    const cancelChannel = `intelligent-terminal:local:tree-cancel:${token}`;
    const progressHandler = onProgress && progressChannel
      ? (_event, stats) => {
        try {
          onProgress(stats);
        } catch {
          // Ignore renderer progress handler errors so the scan can finish.
        }
      }
      : null;
    // Entry batches arrive on a different channel than the invoke reply. If we
    // tear down the listener when invoke resolves, nested-folder batches that
    // are still in the IPC queue are dropped (top-level files look fine).
    let settleEntriesStream = null;
    const entriesStreamDone = onEntries && entriesChannel
      ? new Promise((resolve) => {
        settleEntriesStream = resolve;
      })
      : null;
    const entriesHandler = onEntries && entriesChannel
      ? (_event, payload) => {
        if (payload && typeof payload === "object" && !Array.isArray(payload) && payload.type === "tree-end") {
          settleEntriesStream?.();
          return;
        }
        try {
          if (Array.isArray(payload)) onEntries(payload);
        } catch {
          // Ignore batch handler errors so the scan can finish.
        }
      }
      : null;
    if (progressHandler && progressChannel) {
      ipcRenderer.on(progressChannel, progressHandler);
    }
    if (entriesHandler && entriesChannel) {
      ipcRenderer.on(entriesChannel, entriesHandler);
    }
    try {
      const result = await ipcRenderer.invoke("intelligent-terminal:local:tree", {
        path,
        progressChannel,
        entriesChannel,
        cancelChannel,
        limits: options?.limits,
      });
      if (entriesStreamDone) {
        // Wait for the main-process end marker so late nested batches are not
        // lost. Fail the scan if the marker never arrives (do not pretend a
        // partial tree is complete).
        let timedOut = false;
        await Promise.race([
          entriesStreamDone,
          new Promise((resolve) => {
            setTimeout(() => {
              timedOut = true;
              resolve();
            }, 5_000);
          }),
        ]);
        if (timedOut) {
          throw new Error("Local tree scan ended without a completion marker");
        }
      }
      return result;
    } finally {
      settleEntriesStream?.();
      if (progressHandler && progressChannel) {
        ipcRenderer.removeListener(progressChannel, progressHandler);
      }
      if (entriesHandler && entriesChannel) {
        ipcRenderer.removeListener(entriesChannel, entriesHandler);
      }
    }
  },
  cancelLocalTreeScan: async (scanId) => {
    if (typeof scanId === "string" && scanId) {
      ipcRenderer.send(`intelligent-terminal:local:tree-cancel:${scanId}`);
    }
  },
  getHomeDir: async () => {
    return ipcRenderer.invoke("intelligent-terminal:local:homedir");
  },
  listDrives: async () => {
    return ipcRenderer.invoke("intelligent-terminal:local:drives");
  },
  getSystemInfo: async () => {
    return ipcRenderer.invoke("intelligent-terminal:system:info");
  },
  // Read system known_hosts file
  readKnownHosts: async () => {
    return ipcRenderer.invoke("intelligent-terminal:known-hosts:read");
  },
  setTheme: async (theme) => {
    return ipcRenderer.invoke("intelligent-terminal:setTheme", theme);
  },
  setBackgroundColor: async (color) => {
    return ipcRenderer.invoke("intelligent-terminal:setBackgroundColor", color);
  },
  setWindowOpacity: async (opacity) => {
    return ipcRenderer.invoke("intelligent-terminal:setWindowOpacity", opacity);
  },
  setLanguage: async (language) => {
    return ipcRenderer.invoke("intelligent-terminal:setLanguage", language);
  },
  onLanguageChanged: (cb) => {
    languageChangeListeners.add(cb);
    return () => languageChangeListeners.delete(cb);
  },
  // Transfer state is delivered only through onGlobalSftpTransferEvent.
  startStreamTransfer: async (options) => ipcRenderer.invoke("intelligent-terminal:transfer:start", options),
  cancelTransfer: async (transferId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:cancel", { transferId });
  },
  clearPendingTransferCancel: async (transferId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:clear-pending-cancel", { transferId });
  },
  pauseTransfer: async (transferId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:pause", { transferId });
  },
  resumeTransfer: async (transferId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:resume", { transferId });
  },
  prioritizeTransfer: async (transferId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:prioritize", { transferId });
  },
  setGlobalTransferConcurrency: async (limit) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:set-concurrency", { limit });
  },
  cleanupTransferArtifacts: async (payload) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:cleanup", payload);
  },
  onGlobalSftpTransferEvent: (callback) => {
    globalSftpTransferListeners.add(callback);
    return () => globalSftpTransferListeners.delete(callback);
  },
  sameHostCopyDirectory: async (sftpId, sourcePath, targetPath, encoding, transferId) => {
    return ipcRenderer.invoke("intelligent-terminal:transfer:same-host-copy-dir", { sftpId, sourcePath, targetPath, encoding, transferId });
  },
  // Compressed folder upload
  startCompressedUpload: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:compress:start", options);
  },
  cancelCompressedUpload: async (compressionId) => {
    return ipcRenderer.invoke("intelligent-terminal:compress:cancel", { compressionId });
  },
  pauseCompressedUpload: async (compressionId) => {
    return ipcRenderer.invoke("intelligent-terminal:compress:pause", { compressionId });
  },
  resumeCompressedUpload: async (compressionId) => {
    return ipcRenderer.invoke("intelligent-terminal:compress:resume", { compressionId });
  },
  checkCompressedUploadSupport: async (sftpId) => {
    return ipcRenderer.invoke("intelligent-terminal:compress:checkSupport", { sftpId });
  },
  // Window controls for custom title bar
  windowMinimize: () => ipcRenderer.invoke("intelligent-terminal:window:minimize"),
  windowMaximize: () => ipcRenderer.invoke("intelligent-terminal:window:maximize"),
  windowClose: () => ipcRenderer.invoke("intelligent-terminal:window:close"),
  windowIsMaximized: () => ipcRenderer.invoke("intelligent-terminal:window:isMaximized"),
  windowIsFullscreen: () => ipcRenderer.invoke("intelligent-terminal:window:isFullscreen"),
  windowFocus: () => ipcRenderer.invoke("intelligent-terminal:window:focus"),
  setTerminalKeyboardFocus: (focused) => ipcRenderer.send(
    "intelligent-terminal:window:set-terminal-keyboard-focus",
    { focused: focused === true },
  ),
  setWindowTitle: (title) => ipcRenderer.invoke("intelligent-terminal:window:setTitle", title),
  openSessionInNewWindow: (payload) => ipcRenderer.invoke("intelligent-terminal:window:openSession", payload),
  onOpenSessionInNewWindow: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:window:openSession", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:window:openSession", handler);
  },
  onWindowCommandCloseRequested: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("intelligent-terminal:window:command-close", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:window:command-close", handler);
  },
  onWindowFullScreenChanged: (cb) => {
    fullscreenChangeListeners.add(cb);
    return () => fullscreenChangeListeners.delete(cb);
  },
  onWindowShown: (cb) => {
    windowShownListeners.add(cb);
    return () => windowShownListeners.delete(cb);
  },
  onWindowFocusRequested: (cb) => {
    windowFocusRequestedListeners.add(cb);
    return () => windowFocusRequestedListeners.delete(cb);
  },
  onWindowWillHide: (cb) => {
    windowWillHideListeners.add(cb);
    return () => windowWillHideListeners.delete(cb);
  },
  
  // Settings window
  openSettingsWindow: () => ipcRenderer.invoke("intelligent-terminal:settings:open"),
  closeSettingsWindow: () => ipcRenderer.invoke("intelligent-terminal:settings:close"),

  // Cross-window settings sync
  notifySettingsChanged: (payload) => ipcRenderer.send("intelligent-terminal:settings:changed", payload),
  onSettingsChanged: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:settings:changed", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:settings:changed", handler);
  },
  getAppLockRuntimeState: () => ipcRenderer.invoke("intelligent-terminal:appLock:getRuntimeState"),
  getAppLockSettings: () => ipcRenderer.invoke("intelligent-terminal:appLock:getSettings"),
  setAppLockTimeoutMinutes: (timeoutMinutes) =>
    ipcRenderer.invoke("intelligent-terminal:appLock:setTimeoutMinutes", timeoutMinutes),
  requestAppLockEnable: () => ipcRenderer.invoke("intelligent-terminal:appLock:requestEnable"),
  requestAppLockDisable: (currentPassword) =>
    ipcRenderer.invoke("intelligent-terminal:appLock:requestDisable", currentPassword),
  requestAppLockReset: (currentPassword) =>
    ipcRenderer.invoke("intelligent-terminal:appLock:requestReset", currentPassword),
  requestAppLockPasswordChange: (input) =>
    ipcRenderer.invoke("intelligent-terminal:appLock:requestPasswordChange", input),
  setAppLockRuntimeLocked: (reason) =>
    ipcRenderer.invoke("intelligent-terminal:appLock:setLocked", reason),
  requestAppLockUnlock: (password) =>
    ipcRenderer.invoke("intelligent-terminal:appLock:requestUnlock", password),
  getAppLockSystemUnlockStatus: () =>
    ipcRenderer.invoke("intelligent-terminal:appLock:getSystemUnlockStatus"),
  setAppLockSystemUnlockEnabled: (input) =>
    ipcRenderer.invoke("intelligent-terminal:appLock:setSystemUnlockEnabled", input),
  requestAppLockSystemUnlock: () =>
    ipcRenderer.invoke("intelligent-terminal:appLock:requestSystemUnlock"),
  reportAppLockActivity: () =>
    ipcRenderer.invoke("intelligent-terminal:appLock:reportActivity"),
  onAppLockSettingsChanged: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:appLock:settingsChanged", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:appLock:settingsChanged", handler);
  },
  onAppLockRuntimeStateChanged: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:appLock:runtimeStateChanged", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:appLock:runtimeStateChanged", handler);
  },
  getSshDebugLogInfo: () => ipcRenderer.invoke("intelligent-terminal:sshDebugLog:info"),
  openSshDebugLogDir: () => ipcRenderer.invoke("intelligent-terminal:sshDebugLog:openDir"),

  // Cloud sync session (in-memory only, shared across windows)
  cloudSyncSetSessionPassword: (password) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:session:setPassword", password),
  cloudSyncGetSessionPassword: () =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:session:getPassword"),
  cloudSyncClearSessionPassword: () =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:session:clearPassword"),

  // Cloud sync network operations (proxied via main process)
  cloudSyncWebdavInitialize: (config) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:webdav:initialize", { config }),
  cloudSyncWebdavUpload: (config, syncedFile) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:webdav:upload", { config, syncedFile }),
  cloudSyncWebdavDownload: (config) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:webdav:download", { config }),
  cloudSyncWebdavDelete: (config) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:webdav:delete", { config }),

  cloudSyncS3Initialize: (config) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:s3:initialize", { config }),
  cloudSyncS3Upload: (config, syncedFile) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:s3:upload", { config, syncedFile }),
  cloudSyncS3Download: (config) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:s3:download", { config }),
  cloudSyncS3Delete: (config) =>
    ipcRenderer.invoke("intelligent-terminal:cloudSync:s3:delete", { config }),
  
  // Open URL in default browser
  openExternal: (url) => ipcRenderer.invoke("intelligent-terminal:openExternal", url),
  openPath: (path) => ipcRenderer.invoke("intelligent-terminal:openPath", path),

  // App info
  getAppInfo: () => ipcRenderer.invoke("intelligent-terminal:app:getInfo"),
  ptyGetChildProcesses: (sessionId) =>
    ipcRenderer.invoke("intelligent-terminal:pty:childProcesses", sessionId),
  confirmCloseBusy: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:dialog:confirmCloseBusy", payload),
  getVaultBackupCapabilities: () =>
    ipcRenderer.invoke("intelligent-terminal:vaultBackups:capabilities"),
  createVaultBackup: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:vaultBackups:create", payload),
  listVaultBackups: () =>
    ipcRenderer.invoke("intelligent-terminal:vaultBackups:list"),
  readVaultBackup: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:vaultBackups:read", payload),
  trimVaultBackups: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:vaultBackups:trim", payload),
  openVaultBackupDir: () =>
    ipcRenderer.invoke("intelligent-terminal:vaultBackups:openDir"),
  // Subscribe to cross-window "backups changed" events emitted by the
  // main process whenever a create/trim actually mutated the on-disk
  // set. Returns an unsubscribe function so React-style consumers can
  // release the listener on unmount without leaking IPC handlers.
  onVaultBackupsChanged: (handler) => {
    if (typeof handler !== "function") return () => {};
    const listener = () => {
      try { handler(); } catch (error) {
        console.warn("[preload] onVaultBackupsChanged handler threw:", error);
      }
    };
    ipcRenderer.on("intelligent-terminal:vaultBackups:changed", listener);
    return () => {
      try { ipcRenderer.removeListener("intelligent-terminal:vaultBackups:changed", listener); }
      catch { /* ignore */ }
    };
  },

  // Tell main process the renderer has mounted/painted (used to avoid initial blank screen).
  rendererReady: () => ipcRenderer.send("intelligent-terminal:renderer:ready"),

  onSshDeepLink: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:deepLink:ssh", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:deepLink:ssh", handler);
  },
  onTelnetDeepLink: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:deepLink:telnet", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:deepLink:telnet", handler);
  },
  onOpenTerminalPath: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:openTerminalPath", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:openTerminalPath", handler);
  },
  onColdStartIntentsSettled: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("intelligent-terminal:startup:coldStartIntentsSettled", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:startup:coldStartIntentsSettled", handler);
  },
  setSshDeepLinkEnabled: (enabled) =>
    ipcRenderer.invoke("intelligent-terminal:deepLink:ssh:setEnabled", { enabled }),
  getSshDeepLinkEnabled: () =>
    ipcRenderer.invoke("intelligent-terminal:deepLink:ssh:getEnabled"),

  onJmsDeepLink: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("intelligent-terminal:deepLink:jms", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:deepLink:jms", handler);
  },
  setJmsDeepLinkEnabled: (enabled) =>
    ipcRenderer.invoke("intelligent-terminal:deepLink:jms:setEnabled", { enabled }),
  getJmsDeepLinkEnabled: () =>
    ipcRenderer.invoke("intelligent-terminal:deepLink:jms:getEnabled"),

  setExplorerContextMenuEnabled: (enabled) =>
    ipcRenderer.invoke("intelligent-terminal:explorerContextMenu:setEnabled", { enabled }),
  getExplorerContextMenuEnabled: () =>
    ipcRenderer.invoke("intelligent-terminal:explorerContextMenu:getEnabled"),

  // Quit guard: main process asks whether any editor tabs have unsaved changes.
  // Returns an unsubscribe function so React effects can clean up on unmount.
  onCheckDirtyEditors: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("app:query-dirty-editors", handler);
    return () => ipcRenderer.removeListener("app:query-dirty-editors", handler);
  },
  // Renderer reports the dirty-check result back to the main process.
  reportDirtyEditorsResult: (hasDirty) => ipcRenderer.send("app:dirty-editors-result", { hasDirty }),
  
  // Port Forwarding API
  startPortForward: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:start", options);
  },
  stopPortForward: async (tunnelId) => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:stop", { tunnelId });
  },
  getPortForwardStatus: async (tunnelId) => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:status", { tunnelId });
  },
  subscribePortForward: async (tunnelId) => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:subscribe", { tunnelId });
  },
  listPortForwards: async () => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:list");
  },
  getPortForwardSnapshot: async () => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:snapshot");
  },
  subscribePortForwardRuntime: async () => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:subscribeRuntime");
  },
  unsubscribePortForwardRuntime: async () => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:unsubscribeRuntime");
  },
  stopAllPortForwards: async () => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:stopAll");
  },
  stopPortForwardByRuleId: async (ruleId) => {
    return ipcRenderer.invoke("intelligent-terminal:portforward:stopByRuleId", { ruleId });
  },
  onPortForwardStatus: (tunnelId, cb) => {
    if (!portForwardStatusListeners.has(tunnelId)) {
      portForwardStatusListeners.set(tunnelId, new Set());
    }
    portForwardStatusListeners.get(tunnelId).add(cb);
    return () => {
      portForwardStatusListeners.get(tunnelId)?.delete(cb);
      if (portForwardStatusListeners.get(tunnelId)?.size === 0) {
        portForwardStatusListeners.delete(tunnelId);
      }
    };
  },
  onPortForwardRuntime: (cb) => {
    portForwardRuntimeListeners.add(cb);
    return () => {
      portForwardRuntimeListeners.delete(cb);
    };
  },
  // Chain progress listener for jump host connections
  onChainProgress: (cb) => {
    const id = randomUUID();
    chainProgressListeners.set(id, cb);
    return () => {
      chainProgressListeners.delete(id);
    };
  },
  onConnectionReuseFallback: (cb) => {
    connectionReuseFallbackListeners.add(cb);
    return () => {
      connectionReuseFallbackListeners.delete(cb);
    };
  },
  // SFTP connection progress listener (auth method logs)
  onSftpConnectionProgress: (cb) => {
    sftpConnectionProgressListeners.add(cb);
    return () => {
      sftpConnectionProgressListeners.delete(cb);
    };
  },

  // OAuth callback server — two-step so the renderer can learn the bound
  // port (which may differ from the preferred 45678 if it was in use) and
  // embed it into the provider's redirect_uri before opening the browser.
  prepareOAuthCallback: () => ipcRenderer.invoke("oauth:prepareCallback"),
  awaitOAuthCallback: (expectedState, sessionId) =>
    ipcRenderer.invoke("oauth:awaitCallback", expectedState, sessionId),
  cancelOAuthCallback: (sessionId) => ipcRenderer.invoke("oauth:cancelCallback", sessionId),

  // GitHub Device Flow (proxied via main process to avoid CORS)
  githubStartDeviceFlow: (options) => ipcRenderer.invoke("intelligent-terminal:github:deviceFlow:start", options),
  githubPollDeviceFlowToken: (options) => ipcRenderer.invoke("intelligent-terminal:github:deviceFlow:poll", options),
  githubCancelDeviceFlowPoll: (pollId) => ipcRenderer.invoke("intelligent-terminal:github:deviceFlow:cancelPoll", pollId),
  githubDownloadGistRawContent: (options) => ipcRenderer.invoke("intelligent-terminal:github:gistRawContent", options),

  // Google OAuth (proxied via main process to avoid CORS)
  googleExchangeCodeForTokens: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:oauth:exchange", options),
  googleRefreshAccessToken: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:oauth:refresh", options),
  googleGetUserInfo: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:oauth:userinfo", options),

  // Google Drive API (proxied via main process to avoid CORS/COEP issues in renderer)
  googleDriveFindSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:drive:findSyncFile", options),
  googleDriveCreateSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:drive:createSyncFile", options),
  googleDriveUpdateSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:drive:updateSyncFile", options),
  googleDriveDownloadSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:drive:downloadSyncFile", options),
  googleDriveDeleteSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:google:drive:deleteSyncFile", options),

  // OneDrive OAuth + Graph (proxied via main process to avoid CORS)
  onedriveExchangeCodeForTokens: (options) =>
    ipcRenderer.invoke("intelligent-terminal:onedrive:oauth:exchange", options),
  onedriveRefreshAccessToken: (options) =>
    ipcRenderer.invoke("intelligent-terminal:onedrive:oauth:refresh", options),
  onedriveGetUserInfo: (options) =>
    ipcRenderer.invoke("intelligent-terminal:onedrive:oauth:userinfo", options),
  onedriveFindSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:onedrive:drive:findSyncFile", options),
  onedriveUploadSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:onedrive:drive:uploadSyncFile", options),
  onedriveDownloadSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:onedrive:drive:downloadSyncFile", options),
  onedriveDeleteSyncFile: (options) =>
    ipcRenderer.invoke("intelligent-terminal:onedrive:drive:deleteSyncFile", options),

  // File opener helpers (for "Open With" feature)
  selectApplication: () =>
    ipcRenderer.invoke("intelligent-terminal:selectApplication"),
  openWithApplication: (filePath, appPath) =>
    ipcRenderer.invoke("intelligent-terminal:openWithApplication", { filePath, appPath }),
  openWithSystemDefault: (filePath) =>
    ipcRenderer.invoke("intelligent-terminal:openWithSystemDefault", { filePath }),
  downloadSftpToTempWithProgress: (sftpId, remotePath, fileName, encoding, transferId) =>
    ipcRenderer.invoke("intelligent-terminal:sftp:downloadToTempWithProgress", {
      sftpId,
      remotePath,
      fileName,
      encoding,
      transferId,
    }),

  // Save dialog for file downloads
  showSaveDialog: (defaultPath, filters) =>
    ipcRenderer.invoke("intelligent-terminal:showSaveDialog", { defaultPath, filters }),
  selectDirectory: (title, defaultPath) =>
    ipcRenderer.invoke("intelligent-terminal:selectDirectory", { title, defaultPath }),
  selectFile: (title, defaultPath, filters) =>
    ipcRenderer.invoke("intelligent-terminal:selectFile", { title, defaultPath, filters }),

  // File watcher for auto-sync feature
  startFileWatch: (localPath, remotePath, sftpId, encoding) =>
    ipcRenderer.invoke("intelligent-terminal:filewatch:start", { localPath, remotePath, sftpId, encoding }),
  stopFileWatch: (watchId, cleanupTempFile = false) =>
    ipcRenderer.invoke("intelligent-terminal:filewatch:stop", { watchId, cleanupTempFile }),
  listFileWatches: () =>
    ipcRenderer.invoke("intelligent-terminal:filewatch:list"),
  registerTempFile: (sftpId, localPath) =>
    ipcRenderer.invoke("intelligent-terminal:filewatch:registerTempFile", { sftpId, localPath }),
  unregisterTempFile: (sftpId, localPath) =>
    ipcRenderer.invoke("intelligent-terminal:filewatch:unregisterTempFile", { sftpId, localPath }),
  onFileWatchSynced: (cb) => {
    fileWatchSyncedListeners.add(cb);
    return () => fileWatchSyncedListeners.delete(cb);
  },
  onFileWatchError: (cb) => {
    fileWatchErrorListeners.add(cb);
    return () => fileWatchErrorListeners.delete(cb);
  },
  onFileWatchStopped: (cb) => {
    fileWatchStoppedListeners.add(cb);
    return () => fileWatchStoppedListeners.delete(cb);
  },
  
  // Temp file cleanup
  deleteTempFile: (filePath) =>
    ipcRenderer.invoke("intelligent-terminal:deleteTempFile", { filePath }),
  
  // Temp directory management
  getTempDirInfo: () =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:getInfo"),
  clearTempDir: () =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:clear"),
  getTempDirPath: () =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:getPath"),
  openTempDir: () =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:open"),
  getToolOutputPersistenceStatus: () =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputPersistenceStatus"),
  writeToolOutputTemp: (record, content) =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputWrite", { record, content }),
  restoreToolOutputTemp: (handleId, chatSessionId) =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputRestore", { handleId, chatSessionId }),
  readToolOutputTemp: (filePath, request) =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputRead", { path: filePath, request }),
  deleteToolOutputTemp: (filePath) =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputDelete", { path: filePath }),
  deleteChatToolOutputsTemp: (chatSessionId) =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputDeleteSession", { chatSessionId }),
  deleteTerminalToolOutputsTemp: (chatSessionId, terminalSessionId) =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputDeleteTerminalSession", { chatSessionId, terminalSessionId }),
  deleteTerminalToolOutputsEverywhereTemp: (terminalSessionId) =>
    ipcRenderer.invoke("intelligent-terminal:tempdir:toolOutputDeleteTerminal", { terminalSessionId }),

  // Session Logs
  exportSessionLog: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLogs:export", payload),
  selectSessionLogsDir: () =>
    ipcRenderer.invoke("intelligent-terminal:sessionLogs:selectDir"),
  autoSaveSessionLog: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLogs:autoSave", payload),
  openSessionLogsDir: (directory) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLogs:openDir", { directory }),
  clearSessionLogsDir: (directory) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLogs:clear", { directory }),
  chooseManualSessionLogPath: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLog:manualChoosePath", payload),
  startManualSessionLog: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLog:manualStart", payload),
  stopManualSessionLog: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLog:manualStop", payload),
  getManualSessionLogStatus: (payload) =>
    ipcRenderer.invoke("intelligent-terminal:sessionLog:manualStatus", payload),

  // Crash Logs
  getCrashLogs: () =>
    ipcRenderer.invoke("intelligent-terminal:crashLogs:list"),
  readCrashLog: (fileName) =>
    ipcRenderer.invoke("intelligent-terminal:crashLogs:read", { fileName }),
  clearCrashLogs: () =>
    ipcRenderer.invoke("intelligent-terminal:crashLogs:clear"),
  openCrashLogsDir: () =>
    ipcRenderer.invoke("intelligent-terminal:crashLogs:openDir"),

  // Global Toggle Hotkey (Quake Mode)
  registerGlobalHotkey: (hotkey) =>
    ipcRenderer.invoke("intelligent-terminal:globalHotkey:register", { hotkey }),
  unregisterGlobalHotkey: () =>
    ipcRenderer.invoke("intelligent-terminal:globalHotkey:unregister"),
  getGlobalHotkeyStatus: () =>
    ipcRenderer.invoke("intelligent-terminal:globalHotkey:status"),

  // System Tray / Close to Tray
  setCloseToTray: (enabled) =>
    ipcRenderer.invoke("intelligent-terminal:tray:setCloseToTray", { enabled }),
  isCloseToTray: () =>
    ipcRenderer.invoke("intelligent-terminal:tray:isCloseToTray"),

  // App-level HTTP(S) network proxy (cloud sync / AI providers)
  setHttpNetworkProxy: (settings) =>
    ipcRenderer.invoke("intelligent-terminal:networkProxy:set", settings),
  getHttpNetworkProxy: () =>
    ipcRenderer.invoke("intelligent-terminal:networkProxy:get"),
  updateTrayMenuData: (data) =>
    ipcRenderer.invoke("intelligent-terminal:tray:updateMenuData", data),
  onAppLockReopen: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("intelligent-terminal:app-lock:reopen", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:app-lock:reopen", handler);
  },
  // Dock "New Connection" menu → main window connect request
  onTrayPanelConnectToHost: (callback) => {
    const handler = (_event, hostId) => callback(hostId);
    ipcRenderer.on("intelligent-terminal:trayPanel:connectToHost", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:trayPanel:connectToHost", handler);
  },

  // Tray panel window
  hideTrayPanel: () => ipcRenderer.invoke("intelligent-terminal:trayPanel:hide"),
  openMainWindow: () => ipcRenderer.invoke("intelligent-terminal:trayPanel:openMainWindow"),
  quitApp: () => ipcRenderer.invoke("intelligent-terminal:trayPanel:quitApp"),
  jumpToSessionFromTrayPanel: (sessionId) =>
    ipcRenderer.invoke("intelligent-terminal:trayPanel:jumpToSession", sessionId),
  connectToHostFromTrayPanel: (hostId) =>
    ipcRenderer.invoke("intelligent-terminal:trayPanel:connectToHost", hostId),
  closeSessionFromTrayPanel: (sessionId) =>
    ipcRenderer.invoke("intelligent-terminal:trayPanel:closeSession", sessionId),
  onTrayPanelCloseRequest: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("intelligent-terminal:trayPanel:closeRequest", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:trayPanel:closeRequest", handler);
  },

  onTrayPanelRefresh: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("intelligent-terminal:trayPanel:refresh", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:trayPanel:refresh", handler);
  },

  onTrayPanelMenuData: (callback) => {
    // Replay buffered data so late subscribers (e.g. after React lazy-mount) don't miss
    // the initial payload that was sent before the useEffect listener was registered.
    if (_lastTrayMenuData) {
      queueMicrotask(() => callback(_lastTrayMenuData));
    }
    const handler = (_event, data) => {
      _lastTrayMenuData = data;
      callback(data);
    };
    ipcRenderer.on("intelligent-terminal:trayPanel:setMenuData", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:trayPanel:setMenuData", handler);
  },

  // Get file path from File object (for drag-and-drop)
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return undefined;
    }
  },
  stageUploadFile: async (file, transferId) => {
    uploadStageControllers.get(transferId)?.abort(new Error("Upload staging superseded"));
    const controller = new AbortController();
    uploadStageControllers.set(transferId, controller);
    let localPath = null;
    try {
      localPath = await ipcRenderer.invoke("intelligent-terminal:tempdir:createUploadPath", {
        transferId: `${transferId}-${randomUUID()}`,
        fileName: file?.name || "upload.bin",
      });
      return await stageRendererFileToTemp(file, localPath, fs, controller.signal);
    } catch (error) {
      if (localPath) {
        await ipcRenderer.invoke("intelligent-terminal:deleteTempFile", { filePath: localPath }).catch(() => {});
      }
      throw error;
    } finally {
      if (uploadStageControllers.get(transferId) === controller) {
        uploadStageControllers.delete(transferId);
      }
    }
  },
  cancelStagedUploadFile: async (transferId) => {
    const controller = uploadStageControllers.get(transferId);
    if (!controller) return { success: false };
    controller.abort(new Error("Upload staging cancelled"));
    return { success: true };
  },

  showSystemNotification: async (payload) => {
    return ipcRenderer.invoke("intelligent-terminal:notification:show", payload ?? {});
  },

  // Clipboard fallback helpers
  readClipboardText: async () => {
    return ipcRenderer.invoke("intelligent-terminal:clipboard:readText");
  },
  writeClipboardText: async (text) => {
    return ipcRenderer.invoke("intelligent-terminal:clipboard:writeText", text);
  },
  readClipboardFiles: async () => {
    return ipcRenderer.invoke("intelligent-terminal:clipboard:readFiles");
  },
  readClipboardImage: async () => {
    return ipcRenderer.invoke("intelligent-terminal:clipboard:readImage");
  },
  hasClipboardImage: async () => {
    return ipcRenderer.invoke("intelligent-terminal:clipboard:hasImage");
  },

  // Credential encryption (field-level safeStorage)
  credentialsAvailable: () => ipcRenderer.invoke("intelligent-terminal:credentials:available"),
  credentialsEncrypt: (plaintext) => ipcRenderer.invoke("intelligent-terminal:credentials:encrypt", plaintext),
  credentialsDecrypt: (value) => ipcRenderer.invoke("intelligent-terminal:credentials:decrypt", value),

  // Auto-update
  checkForUpdate: () => ipcRenderer.invoke("intelligent-terminal:update:check"),
  downloadUpdate: () => ipcRenderer.invoke("intelligent-terminal:update:download"),
  installUpdate: () => ipcRenderer.invoke("intelligent-terminal:update:install"),
  getUpdateStatus: () => ipcRenderer.invoke("intelligent-terminal:update:getStatus"),
  setAutoUpdate: (enabled) => ipcRenderer.invoke("intelligent-terminal:update:setAutoUpdate", { enabled }),
  getAutoUpdate: () => ipcRenderer.invoke("intelligent-terminal:update:getAutoUpdate"),
  onUpdateAvailable: (cb) => {
    updateAvailableListeners.add(cb);
    return () => updateAvailableListeners.delete(cb);
  },
  onUpdateNotAvailable: (cb) => {
    updateNotAvailableListeners.add(cb);
    return () => updateNotAvailableListeners.delete(cb);
  },
  onUpdateDownloadProgress: (cb) => {
    updateDownloadProgressListeners.add(cb);
    return () => updateDownloadProgressListeners.delete(cb);
  },
  onUpdateDownloaded: (cb) => {
    updateDownloadedListeners.add(cb);
    return () => updateDownloadedListeners.delete(cb);
  },
  onUpdateError: (cb) => {
    updateErrorListeners.add(cb);
    return () => updateErrorListeners.delete(cb);
  },
  onUpdateNeedsSave: (cb) => {
    updateNeedsSaveListeners.add(cb);
    return () => updateNeedsSaveListeners.delete(cb);
  },

  // ── AI Bridge ──
  aiSyncWebSearch: async (apiHost, apiKey) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sync-web-search", { apiHost, apiKey });
  },
  aiExec: async (sessionId, command, chatSessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:exec", { sessionId, command, chatSessionId });
  },
  aiCancelExec: async (chatSessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:exec:cancel", { chatSessionId });
  },
  aiSetChatSessionCancelled: async (chatSessionId, cancelled = true) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:chat-session:set-cancelled", { chatSessionId, cancelled });
  },
  aiDiscoverAgents: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:agents:discover", options);
  },
  aiPrewarmShellEnv: async () => {
    return ipcRenderer.invoke("intelligent-terminal:ai:shell-env:prewarm");
  },
  aiResolveCli: async (params) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:resolve-cli", params);
  },
  aiCodexGetIntegration: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex:get-integration", options);
  },
  aiCodexStartLogin: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex:start-login", options);
  },
  aiCodexGetLoginSession: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex:get-login-session", { sessionId });
  },
  aiCodexCancelLogin: async (sessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex:cancel-login", { sessionId });
  },
  aiCodexLogout: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex:logout", options);
  },
  // External MCP (productized catalog MCP for Codex / Claude Code / Cursor / Grok)
  externalMcpGetStatus: async () => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:get-status");
  },
  externalMcpSetEnabled: async (enabled) => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:set-enabled", { enabled });
  },
  externalMcpSetConfig: async (config) => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:set-config", config || {});
  },
  externalMcpCodexGetStatus: async () => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:codex:get-status");
  },
  externalMcpCodexAdd: async () => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:codex:add");
  },
  externalMcpClaudeGetStatus: async () => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:claude:get-status");
  },
  externalMcpClaudeAdd: async () => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:claude:add");
  },
  externalMcpGrokGetStatus: async () => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:grok:get-status");
  },
  externalMcpGrokAdd: async () => {
    return ipcRenderer.invoke("intelligent-terminal:external-mcp:grok:add");
  },
  // MCP Server session metadata
  aiMcpUpdateSessions: async (sessions, chatSessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:update-sessions", { sessions, chatSessionId });
  },
  aiMcpUpdateLiveSessions: async (sessions) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:update-live-sessions", { sessions });
  },
  aiMcpMergeSessions: async (sessions, chatSessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:merge-sessions", { sessions, chatSessionId });
  },
  aiMcpUpdateAttachments: async (attachments, chatSessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:update-attachments", { attachments, chatSessionId });
  },
  aiMcpSetCommandBlocklist: async (blocklist) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:set-command-blocklist", { blocklist });
  },
  aiMcpSetCommandTimeout: async (timeout) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:set-command-timeout", { timeout });
  },
  aiMcpSetMaxIterations: async (maxIterations) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:set-max-iterations", { maxIterations });
  },
  aiMcpSetPermissionMode: async (mode) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:set-permission-mode", { mode });
  },
  aiMcpSetToolIntegrationMode: async (mode) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:set-tool-integration-mode", { mode });
  },
  aiMcpSyncPermissionGrants: async (grants) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:sync-permission-grants", { grants });
  },
  aiUserSkillsGetStatus: async () => {
    return ipcRenderer.invoke("intelligent-terminal:ai:user-skills:status");
  },
  aiUserSkillsOpenFolder: async () => {
    return ipcRenderer.invoke("intelligent-terminal:ai:user-skills:open");
  },
  aiUserSkillsBuildContext: async (prompt, selectedSkillSlugs) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:user-skills:build-context", { prompt, selectedSkillSlugs });
  },
  // MCP approval gate: renderer receives approval requests from main process
  onMcpApprovalRequest: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:ai:mcp:approval-request", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:mcp:approval-request", handler);
  },
  respondMcpApproval: async (approvalId, approved) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:approval-response", { approvalId, approved });
  },
  cancelMcpApprovalTimeout: async (approvalId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:mcp:approval-cancel-timeout", { approvalId });
  },
  // MCP approval cleared: main process timed out or cancelled an approval
  onMcpApprovalCleared: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:ai:mcp:approval-cleared", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:mcp:approval-cleared", handler);
  },
  onVaultAgentRequest: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:ai:vault-agent:request", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:vault-agent:request", handler);
  },
  respondVaultAgent: async (requestId, result) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:vault-agent:response", { requestId, result });
  },
  // SDK external agent streaming
  aiSdkAgentStream: async (requestId, chatSessionId, sdkBackend, prompt, cwd, providerId, model, existingSessionId, historyMessages, images, toolIntegrationMode, defaultTargetSession, userSkillsContext, agentEnv, agentCommand, codexRuntime, permissionMode, codebuddyOptions) => {
    const advanced = codebuddyOptions && typeof codebuddyOptions === "object"
      ? {
          effort: codebuddyOptions.effort,
          maxTurns: codebuddyOptions.maxTurns,
          maxBudgetUsd: codebuddyOptions.maxBudgetUsd,
          fallbackModel: codebuddyOptions.fallbackModel,
          sandbox: codebuddyOptions.sandbox,
          enableFileCheckpointing: codebuddyOptions.enableFileCheckpointing,
        }
      : {};
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:stream", {
      requestId,
      chatSessionId,
      sdkBackend,
      prompt,
      cwd,
      providerId,
      model,
      existingSessionId,
      historyMessages,
      images,
      toolIntegrationMode,
      defaultTargetSession,
      userSkillsContext,
      agentEnv,
      agentCommand,
      codexRuntime,
      permissionMode,
      ...advanced,
    });
  },
  aiSdkAgentSteer: async (requestId, chatSessionId, prompt, images, clientUserMessageId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:steer", {
      requestId,
      chatSessionId,
      prompt,
      images,
      clientUserMessageId,
    });
  },
  aiSdkAgentListModels: async (sdkBackend, cwd, providerId, chatSessionId, agentEnv, agentCommand, codexRuntime) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:list-models", { sdkBackend, cwd, providerId, chatSessionId, agentEnv, agentCommand, codexRuntime });
  },
  codexAppServerGetStatus: async (agentCommand, agentEnv) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex-app-server:status", { agentCommand, agentEnv });
  },
  onCodexAppServerInteractionRequest: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:ai:codex-app-server:interaction-request", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:codex-app-server:interaction-request", handler);
  },
  onCodexAppServerInteractionCleared: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:ai:codex-app-server:interaction-cleared", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:codex-app-server:interaction-cleared", handler);
  },
  respondCodexAppServerInteraction: async (payload) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex-app-server:interaction-response", payload);
  },
  cancelCodexAppServerInteractionTimeout: async (interactionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:codex-app-server:interaction-cancel-timeout", { interactionId });
  },
  aiSdkAgentCancel: async (requestId, chatSessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:cancel", { requestId, chatSessionId });
  },
  aiSdkAgentCleanup: async (chatSessionId) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:cleanup", { chatSessionId });
  },
  aiSdkAgentElicitationResponse: async (elicitationId, action, content) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:elicitation-response", { elicitationId, action, content });
  },
  aiSdkAgentMcpStatus: async (agentEnv, agentCommand) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:mcp-status", { agentEnv, agentCommand });
  },
  aiSdkAgentAccountInfo: async (agentEnv, agentCommand) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:account-info", { agentEnv, agentCommand });
  },
  aiSdkAgentPluginInstall: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:plugin-install", { options });
  },
  aiSdkAgentPluginEnable: async (name, marketplace) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:plugin-enable", { name, marketplace });
  },
  aiSdkAgentPluginDisable: async (name, marketplace) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:plugin-disable", { name, marketplace });
  },
  aiSdkAgentMarketplaceInstall: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:marketplace-install", { options });
  },
  aiSdkAgentMarketplaceRemove: async (options) => {
    return ipcRenderer.invoke("intelligent-terminal:ai:sdk-agent:marketplace-remove", { options });
  },
  onAiSdkAgentEvent: (requestId, cb) => {
    const handler = (_event, payload) => {
      if (payload.requestId === requestId) cb(payload.event);
    };
    ipcRenderer.on("intelligent-terminal:ai:sdk-agent:event", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:sdk-agent:event", handler);
  },
  onAiSdkAgentDone: (requestId, cb) => {
    const handler = (_event, payload) => {
      if (payload.requestId === requestId) cb();
    };
    ipcRenderer.on("intelligent-terminal:ai:sdk-agent:done", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:sdk-agent:done", handler);
  },
  onAiSdkAgentError: (requestId, cb) => {
    const handler = (_event, payload) => {
      if (payload.requestId === requestId) cb(payload.error);
    };
    ipcRenderer.on("intelligent-terminal:ai:sdk-agent:error", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:sdk-agent:error", handler);
  },
  onAiStreamData: (requestId, cb) => {
    const handler = (_event, payload) => {
      if (payload.requestId === requestId) cb(payload.data);
    };
    ipcRenderer.on("intelligent-terminal:ai:stream:data", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:stream:data", handler);
  },
  onAiStreamEnd: (requestId, cb) => {
    const handler = (_event, payload) => {
      if (payload.requestId === requestId) cb();
    };
    ipcRenderer.on("intelligent-terminal:ai:stream:end", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:stream:end", handler);
  },
  onAiStreamError: (requestId, cb) => {
    const handler = (_event, payload) => {
      if (payload.requestId === requestId) cb(payload.error);
    };
    ipcRenderer.on("intelligent-terminal:ai:stream:error", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:stream:error", handler);
  },
  onAiAgentStdout: (agentId, cb) => {
    const handler = (_event, payload) => {
      if (payload.agentId === agentId) cb(payload.data);
    };
    ipcRenderer.on("intelligent-terminal:ai:agent:stdout", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:agent:stdout", handler);
  },
  onAiAgentStderr: (agentId, cb) => {
    const handler = (_event, payload) => {
      if (payload.agentId === agentId) cb(payload.data);
    };
    ipcRenderer.on("intelligent-terminal:ai:agent:stderr", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:agent:stderr", handler);
  },
  onAiAgentExit: (agentId, cb) => {
    const handler = (_event, payload) => {
      if (payload.agentId === agentId) cb(payload.code);
    };
    ipcRenderer.on("intelligent-terminal:ai:agent:exit", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:ai:agent:exit", handler);
  },
  scriptRun: async (params) => ipcRenderer.invoke("intelligent-terminal:script:run", params),
  scriptStop: async (runId) => ipcRenderer.invoke("intelligent-terminal:script:stop", { runId }),
  scriptPause: async (runId) => ipcRenderer.invoke("intelligent-terminal:script:pause", { runId }),
  scriptResume: async (runId) => ipcRenderer.invoke("intelligent-terminal:script:resume", { runId }),
  scriptGetRuns: async (sessionId) => ipcRenderer.invoke("intelligent-terminal:script:get-runs", sessionId ? { sessionId } : {}),
  scriptDialogResponse: async (requestId, value, cancelled) =>
    ipcRenderer.invoke("intelligent-terminal:script:dialog-response", { requestId, value, cancelled }),
  scriptScreenSnapshotResponse: async (requestId, snapshot) =>
    ipcRenderer.invoke("intelligent-terminal:script:screen-snapshot-response", { requestId, snapshot }),
  scriptRecordingStart: async (sessionId) => ipcRenderer.invoke("intelligent-terminal:script:recording:start", { sessionId }),
  scriptRecordingStop: async (sessionId) => ipcRenderer.invoke("intelligent-terminal:script:recording:stop", { sessionId }),
  scriptRecordingAppendStep: async (sessionId, step) =>
    ipcRenderer.invoke("intelligent-terminal:script:recording:append-step", { sessionId, step }),
  onScriptRunsUpdated: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:script:runs-updated", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:script:runs-updated", handler);
  },
  onScriptDialogRequest: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:script:dialog-request", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:script:dialog-request", handler);
  },
  onScriptScreenSnapshotRequest: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:script:screen-snapshot-request", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:script:screen-snapshot-request", handler);
  },
  onScriptSessionInput: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("intelligent-terminal:script:session-input", handler);
    return () => ipcRenderer.removeListener("intelligent-terminal:script:session-input", handler);
  },
    };
  }
}

module.exports = { createPreloadApi };
