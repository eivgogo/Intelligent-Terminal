import { useCallback } from "react";
import { intelligentTerminalBridge } from "../../infrastructure/services/intelligentTerminalBridge";

export const useKnownHostsBackend = () => {
  const readKnownHosts = useCallback(async () => {
    const bridge = intelligentTerminalBridge.get();
    return bridge?.readKnownHosts?.();
  }, []);

  return { readKnownHosts };
};

