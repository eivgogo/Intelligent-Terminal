import { intelligentTerminalBridge } from "./intelligentTerminalBridge";

export const getCredentialProtectionAvailability = async (): Promise<boolean | null> => {
  const bridge = intelligentTerminalBridge.get();
  if (!bridge?.credentialsAvailable) return null;

  try {
    return await bridge.credentialsAvailable();
  } catch {
    return null;
  }
};
