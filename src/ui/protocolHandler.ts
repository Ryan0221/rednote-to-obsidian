import { Notice, ObsidianProtocolData } from "obsidian";

/**
 * Reconstructs the target URL from `obsidian://rednote-importer?url=...` protocol data.
 * If the caller forgot to URL-encode `url` (e.g. in iOS Shortcuts or Tasker),
 * Obsidian splits `&xsec_token=...` into top-level params; we re-attach known
 * Xiaohongshu query parameters when possible.
 */
export function resolveProtocolInput(params: ObsidianProtocolData): string | null {
  const rawUrl = params.url ?? params.text ?? "";
  if (!rawUrl.trim()) {
    return null;
  }

  try {
    const parsed = new URL(rawUrl);
    const splitParams = [
      "xsec_token",
      "xsec_source",
      "source",
      "xhsshare",
      "app_platform",
    ];
    let recovered = false;
    for (const key of splitParams) {
      if (params[key] && !parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, params[key]);
        recovered = true;
      }
    }
    if (recovered) {
      new Notice(
        "Tip: URL-encode the 'url' parameter in Shortcuts/Tasker so xsec_token is not split."
      );
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}
