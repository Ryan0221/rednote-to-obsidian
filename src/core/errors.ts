import { XhsErrorCode } from "./types";

export class XhsImportError extends Error {
  public readonly code: XhsErrorCode;
  public readonly retryableWithOppositeUa: boolean;
  public readonly terminal: boolean;
  public readonly userAction: string;

  constructor(
    code: XhsErrorCode,
    message: string,
    options?: {
      retryableWithOppositeUa?: boolean;
      terminal?: boolean;
      userAction?: string;
    }
  ) {
    super(message);
    this.name = "XhsImportError";
    this.code = code;
    this.retryableWithOppositeUa = options?.retryableWithOppositeUa ?? false;
    this.terminal = options?.terminal ?? false;
    this.userAction = options?.userAction ?? message;
  }
}

/**
 * Classifies HTTP status, final URL, or response body signals into an actionable XhsImportError.
 */
export function classifyXhsResponse(params: {
  status: number;
  finalUrl: string;
  body?: string;
}): XhsImportError | null {
  const { status, finalUrl, body = "" } = params;
  const lowerUrl = finalUrl.toLowerCase();

  // Deleted or private note
  if (
    status === 404 &&
    (lowerUrl.includes("source=note") || lowerUrl.includes("noteid="))
  ) {
    return new XhsImportError(
      "MEDIA_DELETED_OR_PRIVATE",
      "Note was deleted or set to private by the author.",
      {
        terminal: true,
        userAction:
          "This post has been deleted or made private by its author and cannot be imported.",
      }
    );
  }

  // -510001: App share link fetched with PC User-Agent
  if (
    body.includes("-510001") ||
    lowerUrl.includes("undertake_note_error") ||
    body.includes("该内容暂时无法查看")
  ) {
    return new XhsImportError(
      "APP_SHARE_UA_MISMATCH",
      "App share link rejected with current User-Agent (-510001).",
      {
        retryableWithOppositeUa: true,
        userAction:
          "Retrying with an alternate device User-Agent. If this persists, re-copy the share link.",
      }
    );
  }

  // 300011: Account anomaly or expired cookie
  if (body.includes("300011")) {
    return new XhsImportError(
      "COOKIE_EXPIRED_OR_ANOMALY",
      "Account anomaly or expired cookie (300011).",
      {
        terminal: true,
        userAction:
          "Your optional cookie may have expired or triggered an account check. Refresh or clear cookies in settings.",
      }
    );
  }

  // 300017: Mismatched xsec_token and xsec_source
  if (body.includes("300017")) {
    return new XhsImportError(
      "TOKEN_SOURCE_MISMATCH",
      "Mismatched xsec_token and xsec_source (300017).",
      {
        terminal: true,
        userAction:
          "The share link signature is mismatched. Re-copy the full share link directly from the app.",
      }
    );
  }

  // 300031 or /404/sec_* (xhs_sec_server)
  if (
    body.includes("300031") ||
    lowerUrl.includes("/404/sec_") ||
    body.includes("xhs_sec_server") ||
    (status === 404 && lowerUrl.includes("rednote.com/404"))
  ) {
    return new XhsImportError(
      "RISK_CONTROL_OR_TOKEN_EXPIRED",
      "Access blocked by security check or expired token (300031).",
      {
        retryableWithOppositeUa: true,
        userAction:
          "Wait a moment before retrying, paste a freshly copied share link, or add an optional cookie in settings.",
      }
    );
  }

  // Redirected to /login
  if (lowerUrl.includes("/login") || (status === 302 && lowerUrl.includes("login"))) {
    return new XhsImportError(
      "LOGIN_REQUIRED",
      "Login or cookie required to view this post.",
      {
        terminal: true,
        userAction:
          "This post requires authentication. Add an optional Xiaohongshu cookie in plugin settings and try again.",
      }
    );
  }

  if (status >= 400) {
    return new XhsImportError(
      "NETWORK_ERROR",
      `Request failed with HTTP status ${status}.`,
      {
        retryableWithOppositeUa: status === 404,
        userAction: `HTTP ${status} error while fetching the post. Check the link or try again later.`,
      }
    );
  }

  return null;
}
