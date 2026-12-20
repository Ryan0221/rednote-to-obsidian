import { ParsedComment } from "../core/types";

interface ElectronBrowserWindowLike {
  isDestroyed(): boolean;
  destroy(): void;
  loadURL(url: string, options?: { userAgent?: string }): Promise<void>;
  webContents: {
    setAudioMuted(muted: boolean): void;
    executeJavaScript(code: string): Promise<unknown>;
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

const SCRAPE_COMMENTS_SCRIPT = `(() => {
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
})()`;

/**
 * Uses a hidden off-screen Electron BrowserWindow on desktop to let Xiaohongshu's
 * own JS execute and render comments, then scrapes them from the DOM.
 * Protected by an outer hard timeout so it can never hang the import flow.
 */
export async function fetchCommentsWithElectron(
  noteUrl: string,
  _noteId: string,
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

  const hardTimeoutMs = Math.min(options?.timeoutMs ?? 8000, 10000);
  let win: ElectronBrowserWindowLike | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cleanupWindow = () => {
    if (win) {
      try {
        if (!win.isDestroyed()) {
          win.destroy();
        }
      } catch {
        // Ignore cleanup errors
      }
      win = null;
    }
  };

  const runFetch = async (): Promise<ParsedComment[]> => {
    win = new BrowserWindow({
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

    await Promise.race([
      win
        .loadURL(noteUrl, { userAgent: options?.userAgent })
        .catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 5000)),
    ]);

    if (!win || win.isDestroyed()) {
      return [];
    }

    // Scroll to trigger lazy-loaded comments and wait briefly for XHS JS to render
    await win.webContents
      .executeJavaScript(
        "window.scrollTo(0, Math.floor(document.body.scrollHeight * 0.6));"
      )
      .catch(() => {});

    await new Promise<void>((resolve) => setTimeout(resolve, 2000));

    if (!win || win.isDestroyed()) {
      return [];
    }

    const domComments = (await win.webContents
      .executeJavaScript(SCRAPE_COMMENTS_SCRIPT)
      .catch(() => [])) as ParsedComment[];

    return Array.isArray(domComments) ? domComments : [];
  };

  const timeoutPromise = new Promise<ParsedComment[]>((resolve) => {
    timer = setTimeout(() => {
      cleanupWindow();
      resolve([]);
    }, hardTimeoutMs);
  });

  try {
    return await Promise.race([
      runFetch().catch(() => [] as ParsedComment[]),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    cleanupWindow();
  }
}
