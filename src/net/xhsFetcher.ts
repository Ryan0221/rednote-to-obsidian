import { classifyXhsResponse, XhsImportError } from "../core/errors";
import { parseCommentsApiPayload, parseNoteFromState } from "../core/parser";
import { parseInitialState } from "../core/sanitizer";
import { ParsedComment, ParsedNote } from "../core/types";
import {
  buildBareExploreUrl,
  extractXhsUrl,
  isAppShareUrl,
  preserveQueryParams,
} from "../core/url";
import {
  getUserAgentString,
  HttpClient,
  UserAgentProfile,
} from "./httpClient";

export interface FetchNoteOptions {
  cookie?: string;
  timeoutMs?: number;
  importComments?: boolean;
  useSidecarOnDesktop?: boolean;
  sidecarUrl?: string;
  sidecarToken?: string;
  onStatus?: (detail: string) => void;
}

export class XhsFetcher {
  constructor(private readonly client: HttpClient) {}

  public async fetchNote(
    rawInput: string,
    options: FetchNoteOptions = {}
  ): Promise<ParsedNote> {
    const extractedUrl = extractXhsUrl(rawInput);

    // Optional desktop-only XHS-Downloader sidecar connector
    if (
      options.useSidecarOnDesktop &&
      this.client.isDesktopStreaming &&
      options.sidecarUrl
    ) {
      return this.fetchViaSidecar(extractedUrl, options);
    }

    const initialUa: UserAgentProfile = isAppShareUrl(extractedUrl)
      ? "mobile"
      : "pc";
    const oppositeUa: UserAgentProfile = initialUa === "mobile" ? "pc" : "mobile";

    try {
      options.onStatus?.(`Connecting with ${initialUa.toUpperCase()} User-Agent...`);
      return await this.fetchAndParse(extractedUrl, initialUa, options);
    } catch (err) {
      if (
        err instanceof XhsImportError &&
        err.retryableWithOppositeUa &&
        !err.terminal
      ) {
        try {
          options.onStatus?.(`Retrying with ${oppositeUa.toUpperCase()} User-Agent...`);
          return await this.fetchAndParse(extractedUrl, oppositeUa, options);
        } catch (retryErr) {
          // If original URL had no xsec_token, try bare /explore/<id> once
          const hasToken = extractedUrl.includes("xsec_token=");
          if (!hasToken) {
            const bareUrl = buildBareExploreUrl(extractedUrl);
            if (bareUrl && bareUrl !== extractedUrl) {
              options.onStatus?.("Trying fallback /explore/ URL...");
              return await this.fetchAndParse(bareUrl, "pc", options);
            }
          }
          throw retryErr;
        }
      }
      throw err;
    }
  }

  private async fetchAndParse(
    url: string,
    uaProfile: UserAgentProfile,
    options: FetchNoteOptions
  ): Promise<ParsedNote> {
    const headers: Record<string, string> = {
      "User-Agent": getUserAgentString(uaProfile),
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    };
    if (options.cookie && options.cookie.trim()) {
      headers.Cookie = options.cookie.trim();
    }

    const response = await this.client.fetchText(url, {
      headers,
      timeoutMs: options.timeoutMs,
    });

    const effectiveUrl = preserveQueryParams(response.finalUrl || url, url);

    const classified = classifyXhsResponse({
      status: response.status,
      finalUrl: effectiveUrl,
      body: response.text,
    });
    if (classified) {
      throw classified;
    }

    options.onStatus?.("Parsing post data and media...");
    const state = parseInitialState(response.text);
    const note = parseNoteFromState(state, effectiveUrl);

    if (
      options.importComments !== false &&
      (!note.comments?.length || Number(note.stats?.commentCount) > note.comments.length) &&
      note.noteId &&
      note.noteId !== "unknown"
    ) {
      options.onStatus?.("Fetching post comments...");
      const result = await this.fetchCommentsFallback(
        note.noteId,
        effectiveUrl,
        uaProfile,
        options
      );
      const merged = new Map((note.comments ?? []).map((comment) => [comment.id, comment]));
      for (const comment of result.comments) merged.set(comment.id, comment);
      if (!merged.size && result.incomplete) {
        const alternate = await this.fetchAlternatePageComments(effectiveUrl, uaProfile, options);
        for (const comment of alternate) merged.set(comment.id, comment);
      }
      note.comments = [...merged.values()];
      if (result.incomplete || (!note.comments.length && Number(note.stats?.commentCount) > 0)) {
        note.commentImportWarning = "Some comments could not be fetched. The site may require a fresh share link or an optional login cookie.";
      }
    }

    return note;
  }

  private async fetchAlternatePageComments(
    url: string,
    uaProfile: UserAgentProfile,
    options: FetchNoteOptions
  ): Promise<ParsedComment[]> {
    try {
      const headers: Record<string, string> = {
        "User-Agent": getUserAgentString(uaProfile === "pc" ? "mobile" : "pc"),
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      };
      if (options.cookie?.trim()) headers.Cookie = options.cookie.trim();
      const response = await this.client.fetchText(url, {
        headers,
        timeoutMs: Math.min(options.timeoutMs ?? 15000, 15000),
      });
      const classified = classifyXhsResponse({
        status: response.status,
        finalUrl: response.finalUrl || url,
        body: response.text,
      });
      if (classified) return [];
      return parseNoteFromState(parseInitialState(response.text), url).comments ?? [];
    } catch {
      return [];
    }
  }

  private async fetchCommentsFallback(
    noteId: string,
    effectiveUrl: string,
    uaProfile: UserAgentProfile,
    options: FetchNoteOptions
  ): Promise<{ comments: ParsedComment[]; incomplete: boolean }> {
    const comments: ParsedComment[] = [];
    const seenCursors = new Set<string>();
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      try {
        const apiUrl = new URL(
          "https://www.xiaohongshu.com/api/sns/web/v2/comment/page"
        );
        apiUrl.searchParams.set("note_id", noteId);
        apiUrl.searchParams.set("cursor", cursor);
        apiUrl.searchParams.set("top_comment_id", "");
        apiUrl.searchParams.set("image_formats", "jpg,webp,avif");
        try {
          const xsecToken = new URL(effectiveUrl).searchParams.get("xsec_token");
          if (xsecToken) {
            apiUrl.searchParams.set("xsec_token", xsecToken);
          }
        } catch {
          // Ignore invalid effectiveUrl
        }

        const headers: Record<string, string> = {
          "User-Agent": getUserAgentString(uaProfile),
          Accept: "application/json, text/plain, */*",
          Referer: effectiveUrl,
        };
        if (options.cookie && options.cookie.trim()) {
          headers.Cookie = options.cookie.trim();
        }

        const res = await this.client.fetchText(apiUrl.toString(), {
          headers,
          timeoutMs: Math.min(options.timeoutMs ?? 15000, 15000),
        });
        if (res.status < 200 || res.status >= 300 || !res.text) {
          return { comments, incomplete: true };
        }
        const json = JSON.parse(res.text) as unknown;
        const root = json as Record<string, unknown> | null;
        if (!root || root.success === false || (typeof root.code === "number" && root.code !== 0)) {
          return { comments, incomplete: true };
        }
        comments.push(...parseCommentsApiPayload(json, noteId));
        const data = (root.data ?? root) as Record<string, unknown>;
        if (!data || typeof data !== "object") return { comments, incomplete: true };
        const hasMore = data.hasMore ?? data.has_more;
        if (!hasMore) return { comments, incomplete: false };
        const next = data.cursor;
        if (typeof next !== "string" || !next || seenCursors.has(next)) {
          return { comments, incomplete: true };
        }
        seenCursors.add(next);
        cursor = next;
      } catch {
        return { comments, incomplete: true };
      }
    }
    return { comments, incomplete: true };
  }

  private async fetchViaSidecar(
    url: string,
    options: FetchNoteOptions
  ): Promise<ParsedNote> {
    const baseUrl = (options.sidecarUrl ?? "http://127.0.0.1:5556").replace(
      /\/+$/,
      ""
    );
    const endpoint = `${baseUrl}/xhs/detail`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (options.sidecarToken && options.sidecarToken.trim()) {
      headers.Authorization = `Bearer ${options.sidecarToken.trim()}`;
    }

    const res = await this.client.fetchText(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ url, download: false }),
      timeoutMs: options.timeoutMs,
    });

    if (res.status < 200 || res.status >= 300) {
      throw new XhsImportError(
        "SIDECAR_ERROR",
        `XHS-Downloader sidecar returned HTTP ${res.status}.`,
        {
          terminal: true,
          userAction:
            "Check that XHS-Downloader is running on the configured URL and your Bearer token is valid.",
        }
      );
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(res.text) as Record<string, unknown>;
    } catch {
      throw new XhsImportError(
        "SIDECAR_ERROR",
        "XHS-Downloader sidecar returned invalid JSON."
      );
    }

    const data = (payload.data as Record<string, unknown> | undefined) ?? payload;
    const noteId = String(data["作品ID"] ?? data["noteId"] ?? "unknown");
    const title = String(data["作品标题"] ?? data["title"] ?? `RedNote ${noteId}`);
    const desc = String(data["作品描述"] ?? data["desc"] ?? "");
    const authorName = String(data["作者昵称"] ?? data["author"] ?? "Unknown");
    const rawUrls = Array.isArray(data["下载地址"])
      ? (data["下载地址"] as string[])
      : [];

    const images = rawUrls
      .filter((u) => typeof u === "string" && !u.includes(".mp4"))
      .map((u, idx) => ({
        id: `${noteId}-img-${idx + 1}`,
        type: "image" as const,
        url: u,
        fallbackUrls: [],
        filename: `${noteId}-${idx + 1}.jpg`,
      }));

    const videos = rawUrls
      .filter((u) => typeof u === "string" && u.includes(".mp4"))
      .map((u, idx) => ({
        id: `${noteId}-video-${idx + 1}`,
        type: "video" as const,
        url: u,
        fallbackUrls: [],
        filename: `${noteId}-video-${idx + 1}.mp4`,
      }));

    return {
      noteId,
      title,
      desc,
      noteType: videos.length > 0 ? "video" : "normal",
      author: { userId: "", nickname: authorName },
      tags: [],
      images,
      videos,
      livePhotoVideos: [],
      sourceUrl: url,
      canonicalKey: `xhs:${noteId}`,
    };
  }
}
