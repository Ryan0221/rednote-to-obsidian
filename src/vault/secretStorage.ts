import { App } from "obsidian";

const COOKIE_SECRET_ID = "rednote-importer-xhs-cookie";

interface SecretStorageLike {
  getSecret(id: string): string | null | Promise<string | null>;
  setSecret(id: string, value: string): void | Promise<void>;
  listSecrets?: () => string[] | Promise<string[]>;
}

function getSecretStorage(app: App): SecretStorageLike | null {
  const candidate = (app as unknown as { secretStorage?: SecretStorageLike })
    .secretStorage;
  if (
    candidate &&
    typeof candidate.getSecret === "function" &&
    typeof candidate.setSecret === "function"
  ) {
    return candidate;
  }
  return null;
}

export function isSecretStorageAvailable(app: App): boolean {
  return getSecretStorage(app) !== null;
}

export async function getCookieSecret(app: App): Promise<string> {
  const storage = getSecretStorage(app);
  if (!storage) {
    return "";
  }
  try {
    const value = await storage.getSecret(COOKIE_SECRET_ID);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

export async function setCookieSecret(
  app: App,
  cookie: string
): Promise<boolean> {
  const storage = getSecretStorage(app);
  if (!storage) {
    return false;
  }
  await storage.setSecret(COOKIE_SECRET_ID, cookie.trim());
  return true;
}
