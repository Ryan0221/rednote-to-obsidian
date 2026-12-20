import { parseCommentsApiPayload } from "../core/parser";
import { ParsedComment } from "../core/types";

interface ElectronBrowserWindowLike {
  isDestroyed(): boolean;
  destroy(): void;
  loadURL(url: string, options?: { userAgent?: string }): Promise<void>;
  webContents: {
    setAudioMuted(muted: boolean): void;
    executeJavaScript(code: string): Promise<unknown>;
    debugger: {
      attach(version: string): void;
      detach(): void;
      sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
      on(
        event: "message",
        listener: (
          event: unknown,
          method: string,
          params: Record<string, unknown>
        ) => void
      ): void;
    };
    session: {
      cookies: {
        set(details: {
          url: string;
          name: string;
          value: string;
        }): Promise<void>;
      };
    };
  };
}

type BrowserWindowConstructor = new (
  options: Record<string, unknown>
) => ElectronBrowserWindowLike;

function getBrowserWindowConstructor(): BrowserWindowConstructor | null {
  try {
    // Obsidian desktop exposes @electron/remote in renderer plugins
    const remote = require("@electron/remote") as {
      BrowserWindow?: BrowserWindowConstructor;
    };
    if (remote?.BrowserWindow) {
      return remote.BrowserWindow;
    }
  } catch {
    // Ignore if @electron/remote is unavailable
  }

  try {
    // Fallback for Electron environments exposing electron.remote
    const electron = require("electron") as {
      BrowserWindow?: BrowserWindowConstructor;
      remote?: { BrowserWindow?: BrowserWindowConstructor };
    };
    if (electron?.remote?.BrowserWindow) {
      return electron.remote.BrowserWindow;
    }
    if (electron?.BrowserWindow) {
      return electron.BrowserWindow;
    }
  } catch {
    // Ignore if electron is unavailable (e.g., mobile or Vitest)
  }

  return null;
}

/**
 * Uses a hidden off-screen Electron BrowserWindow on desktop to let Xiaohongshu's
 * own JS sign and execute `/api/sns/web/v2/comment/page`, intercepting the JSON
 * response and falling back to DOM scraping if needed.
 */
export async function fetchCommentsWithElectron(
  noteUrl: string,
  noteId: string,
  options?: {
    cookie?: string;
    userAgent?: string;
    timeoutMs?: number;
  }
): Promise<ParsedComment[]> {
  const BrowserWindow = getBrowserWindowConstructor();
  if (!BrowserWindow) {
    return [];
  }

  const timeoutMs = Math.min(options?.timeoutMs ?? 12000, 15000);
  const win = new BrowserWindow({
    show: false,
    x: -10000,
    y: -10000,
    width: 1200,
    height: 900,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: "temp:rednote-comments",
    },
  });

  const collected: ParsedComment[] = [];
  const seenIds = new Set<string>();
  const addComments = (items: ParsedComment[]) => {
    for (const c of items) {
      if (!seenIds.has(c.id)) {
        seenIds.add(c.id);
        collected.push(c);
      }
    }
  };

  try {
    win.webContents.setAudioMuted(true);

    if (options?.cookie && options.cookie.trim()) {
      const pairs = options.cookie.split(";");
      for (const pair of pairs) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx > 0) {
          const name = pair.slice(0, eqIdx).trim();
          const value = pair.slice(eqIdx + 1).trim();
          if (name) {
            await win.webContents.session.cookies
              .set({ url: "https://www.xiaohongshu.com", name, value })
              .catch(() => {});
          }
        }
      }
    }

    let debuggerAttached = false;
    const pendingRequests = new Map<string, string>();
    let resolveCommentsSignal: (() => void) | null = null;
    const commentsSignal = new Promise<void>((resolve) => {
      resolveCommentsSignal = resolve;
    });

    try {
      win.webContents.debugger.attach("1.3");
      debuggerAttached = true;

      win.webContents.debugger.on("message", (_event, method, params) => {
        if (method === "Network.responseReceived") {
          const response = params.response as { url?: string } | undefined;
          const requestId = params.requestId as string | undefined;
          if (
            requestId &&
            response?.url &&
            response.url.includes("/api/sns/web/v2/comment/page")
          ) {
            pendingRequests.set(requestId, response.url);
          }
        } else if (method === "Network.loadingFinished") {
          const requestId = params.requestId as string | undefined;
          if (requestId && pendingRequests.has(requestId)) {
            pendingRequests.delete(requestId);
            void win.webContents.debugger
              .sendCommand("Network.getResponseBody", { requestId })
              .then((res) => {
                const bodyObj = res as { body?: string; base64Encoded?: boolean };
                if (!bodyObj?.body) return;
                const rawText = bodyObj.base64Encoded
                  ? Buffer.from(bodyObj.body, "base64").toString("utf-8")
                  : bodyObj.body;
                const json = JSON.parse(rawText) as unknown;
                const parsed = parseCommentsApiPayload(json, noteId);
                if (parsed.length > 0) {
                  addComments(parsed);
                  resolveCommentsSignal?.();
                }
              })
              .catch(() => {});
          }
        }
      });

      await win.webContents.debugger.sendCommand("Network.enable");
    } catch {
      debuggerAttached = false;
    }

    const work = async (): Promise<void> => {
      const loadPromise = win
        .loadURL(noteUrl, {
          userAgent: options?.userAgent,
        })
        .catch(() => {});

      await Promise.race([
        loadPromise,
        commentsSignal,
        new Promise<void>((resolve) => setTimeout(resolve, Math.min(timeoutMs, 8000))),
      ]);

      // Scroll to trigger lazy-loaded comments if not yet intercepted
      if (collected.length === 0) {
        await win.webContents
          .executeJavaScript(
            "window.scrollTo(0, Math.floor(document.body.scrollHeight * 0.6));"
          )
          .catch(() => {});

        await Promise.race([
          commentsSignal,
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
      }

      // Fallback: scrape rendered comment DOM if network interception yielded none
      if (collected.length === 0) {
        const domComments = (await win.webContents
          .executeJavaScript(
            `(() => {
              const items = Array.from(document.querySelectorAll('.comment-item, .parent-comment'));
              return items.slice(0, 50).map((el, idx) => {
                const authorEl = el.querySelector('.author-wrapper .name, .user-nickname, .name');
                const contentEl = el.querySelector('.content .note-text, .comment-content, .content');
                const likeEl = el.querySelector('.like-wrapper .count, .like-count');
                const author = authorEl ? authorEl.textContent.trim() : 'Unknown';
                const content = contentEl ? contentEl.textContent.trim() : '';
                const likeCount = likeEl ? likeEl.textContent.trim() : undefined;
                return { id: 'dom-' + idx, author, content, likeCount, replies: [] };
              }).filter(c => c.content.length > 0);
            })()`
          )
          .catch(() => [])) as ParsedComment[];

        if (Array.isArray(domComments)) {
          addComments(domComments);
        }
      }
    };

    await Promise.race([
      work(),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);

    if (debuggerAttached) {
      try {
        win.webContents.debugger.detach();
      } catch {
        // Ignore detach errors
      }
    }
  } finally {
    if (!win.isDestroyed()) {
      win.destroy();
    }
  }

  return collected;
}
