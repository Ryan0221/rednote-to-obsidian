import { App, normalizePath, Platform, TFile } from "obsidian";
import {
  applyNoteFrontmatter,
  buildNoteMarkdownBody,
  EmbeddedMediaRef,
  renderNoteFilename,
} from "../core/markdown";
import {
  FailedMediaRecord,
  MediaItem,
  ParsedNote,
  RedNotePluginSettings,
} from "../core/types";
import { getUserAgentString, HttpClient } from "../net/httpClient";

export interface ImportNoteResult {
  file: TFile;
  downloadedCount: number;
  failedMedia: FailedMediaRecord[];
}

export interface ImportProgressUpdate {
  message: string;
  loadedBytes?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
}

export type ProgressCallback = (update: ImportProgressUpdate) => void;

export class NoteWriter {
  constructor(
    private readonly app: App,
    private readonly client: HttpClient
  ) {}

  public async importNote(
    note: ParsedNote,
    settings: RedNotePluginSettings,
    onProgress?: ProgressCallback
  ): Promise<ImportNoteResult> {
    const folderPath = normalizePath(settings.targetFolder || "RedNote");
    await this.ensureFolderExists(folderPath);

    const baseName = renderNoteFilename(settings.filenameTemplate, note);
    const notePath = this.getAvailableNotePath(folderPath, baseName);

    const mediaQueue: MediaItem[] = [];
    if (settings.downloadVideos) {
      mediaQueue.push(...note.videos);
    }
    if (settings.downloadImages) {
      mediaQueue.push(...note.images);
    }
    if (settings.downloadLivePhotos) {
      mediaQueue.push(...note.livePhotoVideos);
    }

    const mediaRefs: EmbeddedMediaRef[] = [];
    const failedMedia: FailedMediaRecord[] = [];
    let downloadedCount = 0;

    for (let i = 0; i < mediaQueue.length; i++) {
      const item = mediaQueue[i];
      onProgress?.({
        message: `Downloading media ${i + 1} of ${mediaQueue.length}: ${item.filename}`,
      });

      const savedPath = await this.downloadWithRetries(
        item,
        notePath,
        settings,
        (info) => {
          onProgress?.({
            message: `Downloading ${i + 1}/${mediaQueue.length}: ${item.filename}`,
            loadedBytes: info.loadedBytes,
            totalBytes: info.totalBytes,
            bytesPerSecond: info.bytesPerSecond,
          });
        }
      );

      if (savedPath.vaultPath) {
        downloadedCount++;
        mediaRefs.push({
          id: item.id,
          vaultPath: savedPath.vaultPath,
          remoteUrl: item.url,
          type: item.type,
          pairedImageId: item.pairedImageId,
        });
      } else {
        failedMedia.push({
          notePath,
          noteId: note.noteId,
          url: item.url,
          fallbackUrls: item.fallbackUrls,
          filename: item.filename,
          mediaType: item.type,
          error: savedPath.error ?? "Download failed",
          timestamp: Date.now(),
        });
        mediaRefs.push({
          id: item.id,
          remoteUrl: item.url,
          type: item.type,
          pairedImageId: item.pairedImageId,
          failed: true,
        });
      }
    }

    onProgress?.({ message: "Creating note..." });
    const body = buildNoteMarkdownBody(note, mediaRefs, {
      displayImagesInRow: settings.displayImagesInRow,
      imageDisplayWidth: settings.imageDisplayWidth,
      importComments: settings.importComments,
    });
    const file = await this.app.vault.create(notePath, body);

    await this.app.fileManager.processFrontMatter(file, (fm) => {
      applyNoteFrontmatter(fm as Record<string, unknown>, note, new Date().toISOString());
    });

    return {
      file,
      downloadedCount,
      failedMedia,
    };
  }

  public async retryFailedMedia(
    records: FailedMediaRecord[],
    settings: RedNotePluginSettings,
    onProgress?: ProgressCallback
  ): Promise<{ succeeded: number; remaining: FailedMediaRecord[] }> {
    let succeeded = 0;
    const remaining: FailedMediaRecord[] = [];

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      onProgress?.({
        message: `Retrying ${i + 1} of ${records.length}: ${rec.filename}`,
      });

      const abstractFile = this.app.vault.getAbstractFileByPath(rec.notePath);
      if (!(abstractFile instanceof TFile)) {
        // Note was deleted; drop stale record
        continue;
      }

      const item: MediaItem = {
        id: rec.filename,
        type: rec.mediaType,
        url: rec.url,
        fallbackUrls: rec.fallbackUrls,
        filename: rec.filename,
      };

      const result = await this.downloadWithRetries(item, rec.notePath, settings);
      if (!result.vaultPath) {
        remaining.push({
          ...rec,
          error: result.error ?? rec.error,
          timestamp: Date.now(),
        });
        continue;
      }

      const vaultPath = result.vaultPath;
      await this.app.vault.process(abstractFile, (content) => {
        const placeholderPatterns = [
          `<!-- Failed image download: ${rec.url} -->\n![Image](${rec.url})`,
          `<!-- Failed video download: ${rec.url} -->\n[Video link (download pending)](${rec.url})`,
          `<!-- Failed LivePhoto video: ${rec.url} -->`,
        ];

        let updated = content;
        let replaced = false;
        for (const pattern of placeholderPatterns) {
          if (updated.includes(pattern)) {
            updated = updated.replace(pattern, `![[${vaultPath}]]`);
            replaced = true;
            break;
          }
        }
        if (!replaced) {
          updated = `${updated.trimEnd()}\n\n![[${vaultPath}]]\n`;
        }
        return updated;
      });

      succeeded++;
    }

    return { succeeded, remaining };
  }

  private async downloadWithRetries(
    item: MediaItem,
    sourceNotePath: string,
    settings: RedNotePluginSettings,
    onByteProgress?: (info: {
      loadedBytes: number;
      totalBytes?: number;
      bytesPerSecond: number;
    }) => void
  ): Promise<{ vaultPath?: string; error?: string }> {
    const candidateUrls = [item.url, ...item.fallbackUrls].filter(Boolean);
    const maxAttempts = Math.max(1, settings.mediaMaxRetries + 1);
    let lastError = "Unknown download error";

    for (const url of candidateUrls) {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const maxBytes = Platform.isMobileApp
            ? settings.mobileMaxMediaSizeMB * 1024 * 1024
            : undefined;

          const baseHeaders: Record<string, string> = {
            "User-Agent": getUserAgentString("pc"),
            Accept:
              item.type === "image"
                ? "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
                : "*/*",
            Referer: "https://www.xiaohongshu.com/",
          };

          let res = await this.client.downloadBinary(url, {
            timeoutMs: settings.mediaTimeoutMs,
            maxBytes,
            headers: baseHeaders,
            onProgress: onByteProgress,
          });

          // Some CDN edges reject Referer with 403; retry once without Referer
          if (res.status === 403) {
            const noRefHeaders = { ...baseHeaders };
            delete noRefHeaders.Referer;
            res = await this.client.downloadBinary(url, {
              timeoutMs: settings.mediaTimeoutMs,
              maxBytes,
              headers: noRefHeaders,
              onProgress: onByteProgress,
            });
          }

          if (res.status === 403 || res.status === 404) {
            lastError = `HTTP ${res.status} for ${url}`;
            break; // Try next candidate URL immediately
          }

          if (res.status < 200 || res.status >= 300 || res.data.byteLength === 0) {
            throw new Error(`HTTP ${res.status} (empty or error body)`);
          }

          const targetPath =
            await this.app.fileManager.getAvailablePathForAttachment(
              item.filename,
              sourceNotePath
            );
          const lastSlash = targetPath.lastIndexOf("/");
          if (lastSlash > 0) {
            await this.ensureFolderExists(targetPath.slice(0, lastSlash));
          }
          await this.app.vault.createBinary(targetPath, res.data);
          return { vaultPath: targetPath };
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    return { error: lastError };
  }

  private async ensureFolderExists(folderPath: string): Promise<void> {
    const normalized = normalizePath(folderPath);
    if (!normalized || normalized === "/") return;
    const parts = normalized.split("/");
    let current = "";
    for (const part of parts) {
      if (!part) continue;
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  private getAvailableNotePath(folderPath: string, baseName: string): string {
    const prefix = folderPath && folderPath !== "/" ? `${folderPath}/` : "";
    let candidate = normalizePath(`${prefix}${baseName}.md`);
    let counter = 1;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      candidate = normalizePath(`${prefix}${baseName}-${counter}.md`);
      counter++;
    }
    return candidate;
  }
}
