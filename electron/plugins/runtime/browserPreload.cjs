"use strict";

const { ipcRenderer } = require("electron");

let hostPort;
let runtimeReady = false;

function connectRuntime() {
  if (!hostPort || !runtimeReady) return;
  const port = hostPort;
  hostPort = undefined;
  window.postMessage({
    type: "intelligent-terminal-plugin:connect",
    runtimeToken: window.location.hostname,
  }, "*", [port]);
}

window.addEventListener("message", (event) => {
  if (event.data?.runtimeToken !== window.location.hostname) return;
  if (event.data?.type === "intelligent-terminal-plugin:runtime-ready") {
    runtimeReady = true;
    connectRuntime();
  } else if (event.data?.type === "intelligent-terminal-plugin:runtime-connected") {
    ipcRenderer.send("intelligent-terminal-plugin:runtime-connected");
  }
});

ipcRenderer.once("intelligent-terminal-plugin:connect", (event) => {
  hostPort = event.ports?.[0];
  connectRuntime();
});
ipcRenderer.send("intelligent-terminal-plugin:preload-ready");
