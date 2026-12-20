import { XhsImportError } from "./errors";

const SUPPORTED_HOSTS = [
  "xiaohongshu.com",
  "rednote.com",
  "xhslink.com",
  "xhslink.cn",
  "xhsurl.com",
  "xhsurl.cn",
];

const SHORT_LINK_HOSTS = ["xhslink.com", "xhslink.cn", "xhsurl.com", "xhsurl.cn"];

const LOAD_BEARING_PARAMS = [
  "xsec_token",
  "xsec_source",
  "source",
  "xhsshare",
  "app_platform",
  "app_version",
  "share_from_user_hidden",
  "type",
];

/**
 * Extracts the first supported Xiaohongshu / RedNote URL from arbitrary share text.
 * Preserves all query parameters (including xsec_token and xsec_source).
 */
export function extractXhsUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new XhsImportError("INVALID_INPUT", "Input is empty.", {
      terminal: true,
      userAction: "Paste a Xiaohongshu or RedNote share link.",
    });
  }

  // Match ASCII http/https URLs without lookbehind (safe for iOS WebKit),
  // stopping before whitespace or non-ASCII share text (e.g. Chinese characters).
  const urlMatches =
    trimmed.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi) ?? [];
  for (const rawCandidate of urlMatches) {
    // Strip trailing punctuation/brackets that often cling to share text
    const candidate = rawCandidate.replace(/[.,!?;:'"()[\]]+$/g, "");
    try {
      const parsed = new URL(candidate);
      const hostname = parsed.hostname.toLowerCase();
      if (
        SUPPORTED_HOSTS.some(
          (host) => hostname === host || hostname.endsWith(`.${host}`)
        )
      ) {
        return parsed.toString();
      }
    } catch {
      // Ignore malformed URL candidate and continue scanning
    }
  }

  throw new XhsImportError(
    "INVALID_INPUT",
    "No supported Xiaohongshu or RedNote URL found in input.",
    {
      terminal: true,
      userAction:
        "Paste a link from xiaohongshu.com, rednote.com, xhslink.com, or xhslink.cn.",
    }
  );
}

/**
 * Returns true if the URL is a short redirector link (xhslink.com/cn, xhsurl.com/cn).
 */
export function isShortLink(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return SHORT_LINK_HOSTS.some(
      (shortHost) => host === shortHost || host.endsWith(`.${shortHost}`)
    );
  } catch {
    return false;
  }
}

/**
 * Determines whether the URL originated from a mobile app share.
 */
export function isAppShareUrl(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    const appPlatform = url.searchParams.get("app_platform");
    const xsecSource = url.searchParams.get("xsec_source");
    const source = url.searchParams.get("source");
    if (appPlatform && appPlatform.trim().length > 0) {
      return true;
    }
    if (xsecSource === "app_share") {
      return true;
    }
    if (source === "webshare" || xsecSource === "pc_feed" || xsecSource === "pc_share") {
      return false;
    }
    return isShortLink(urlStr);
  } catch {
    return false;
  }
}

/**
 * Extracts the note ID from canonical or explore/discovery URLs.
 */
export function extractNoteIdFromUrl(urlStr: string): string | null {
  try {
    const url = new URL(urlStr);
    const pathMatch = url.pathname.match(
      /\/(?:explore|discovery\/item|note)\/([a-zA-Z0-9]+)/
    );
    if (pathMatch && pathMatch[1]) {
      return pathMatch[1];
    }
    const noteIdParam = url.searchParams.get("noteId");
    if (noteIdParam) {
      return noteIdParam;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Preserves load-bearing query parameters when normalizing an outgoing request URL.
 */
export function preserveQueryParams(targetUrl: string, originalUrl?: string): string {
  const target = new URL(targetUrl);
  if (originalUrl) {
    try {
      const origin = new URL(originalUrl);
      for (const param of LOAD_BEARING_PARAMS) {
        const val = origin.searchParams.get(param);
        if (val && !target.searchParams.has(param)) {
          target.searchParams.set(param, val);
        }
      }
    } catch {
      // Ignore invalid originalUrl
    }
  }
  return target.toString();
}

/**
 * Computes a stable deduplication key by stripping volatile share tokens.
 * Never use this key for outgoing network requests!
 */
export function computeCanonicalKey(urlStr: string): string {
  const noteId = extractNoteIdFromUrl(urlStr);
  if (noteId) {
    return `xhs:${noteId}`;
  }
  try {
    const url = new URL(urlStr);
    return `${url.hostname.toLowerCase()}${url.pathname}`;
  } catch {
    return urlStr;
  }
}

/**
 * Builds a bare /explore/<noteId> fallback URL when no xsec_token is present.
 */
export function buildBareExploreUrl(urlStr: string): string | null {
  const noteId = extractNoteIdFromUrl(urlStr);
  if (!noteId) {
    return null;
  }
  return `https://www.xiaohongshu.com/explore/${noteId}`;
}
