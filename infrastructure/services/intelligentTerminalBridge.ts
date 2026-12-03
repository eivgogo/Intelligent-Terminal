export class BridgeUnavailableError extends Error {
  constructor(message = "Intelligent Terminal bridge unavailable") {
    super(message);
    this.name = "BridgeUnavailableError";
  }
}

export const intelligentTerminalBridge = {
  get(): IntelligentTerminalBridge | undefined {
    return typeof window !== 'undefined' ? window.intelligentTerminal : undefined;
  },

  require(): IntelligentTerminalBridge {
    const bridge = window.intelligentTerminal;
    if (!bridge) throw new BridgeUnavailableError();
    return bridge;
  },
};
