export interface DesktopBridgeHost {
  postacim?: { version?: string };
}

declare global {
  interface Window {
    postacim?: { version?: string };
  }
}

export function readDesktopVersion(host: DesktopBridgeHost | undefined): string | null {
  const version = host?.postacim?.version?.trim();
  return version ? version : null;
}
