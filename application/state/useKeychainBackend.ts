import { useCallback } from "react";
import { intelligentTerminalBridge } from "../../infrastructure/services/intelligentTerminalBridge";

export const useKeychainBackend = () => {
  const generateKeyPair = useCallback(async (options: { type: "RSA" | "ECDSA" | "ED25519"; bits?: number; comment?: string }) => {
    const bridge = intelligentTerminalBridge.get();
    return bridge?.generateKeyPair?.(options);
  }, []);

  const execCommand = useCallback(async (options: Parameters<IntelligentTerminalBridge["execCommand"]>[0]) => {
    const bridge = intelligentTerminalBridge.get();
    if (!bridge?.execCommand) throw new Error("execCommand unavailable");
    return bridge.execCommand(options);
  }, []);

  return { generateKeyPair, execCommand };
};
