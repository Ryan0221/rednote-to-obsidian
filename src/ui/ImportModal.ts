import { App, Modal, Notice, Platform } from "obsidian";
import { XhsImportError } from "../core/errors";
import { ParsedNote, RedNotePluginSettings } from "../core/types";
import { ImportProgressUpdate } from "../vault/noteWriter";

export interface ImportModalCallbacks {
  fetchPreview: (input: string) => Promise<ParsedNote>;
  importNote: (
    note: ParsedNote,
    onProgress: (update: ImportProgressUpdate) => void
  ) => Promise<void>;
}

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond >= 1024 * 1024) {
    return `${(bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
  }
  return `${Math.round(bytesPerSecond / 1024)} KB/s`;
}

export class ImportModal extends Modal {
  private inputEl!: HTMLTextAreaElement;
  private statusEl!: HTMLDivElement;
  private progressContainerEl!: HTMLDivElement;
  private progressFillEl!: HTMLDivElement;
  private progressTextEl!: HTMLDivElement;
  private previewEl!: HTMLDivElement;
  private fetchBtn!: HTMLButtonElement;
  private importBtn!: HTMLButtonElement;
  private currentNote: ParsedNote | null = null;
  private isBusy = false;

  constructor(
    app: App,
    private readonly settings: RedNotePluginSettings,
    private readonly callbacks: ImportModalCallbacks,
    private readonly initialInput = ""
  ) {
    super(app);
  }

  public onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("rednote-importer-modal");

    contentEl.createEl("h2", { text: "Import RedNote post" });

    contentEl.createEl("p", {
      text: "Paste a Xiaohongshu or RedNote share text or URL. Query parameters such as xsec_token are preserved automatically.",
      cls: "setting-item-description",
    });

    this.inputEl = contentEl.createEl("textarea", {
      cls: "rednote-url-input",
      attr: {
        placeholder:
          "Paste share text or URL (xiaohongshu.com, rednote.com, xhslink.com, xhslink.cn)...",
      },
    });
    this.inputEl.value = this.initialInput;

    this.statusEl = contentEl.createDiv({ cls: "rednote-status" });
    this.statusEl.style.display = "none";

    this.progressContainerEl = contentEl.createDiv({
      cls: "rednote-progress-container",
    });
    this.progressContainerEl.style.display = "none";
    const trackEl = this.progressContainerEl.createDiv({
      cls: "rednote-progress-track",
    });
    this.progressFillEl = trackEl.createDiv({ cls: "rednote-progress-fill" });
    this.progressTextEl = this.progressContainerEl.createDiv({
      cls: "rednote-progress-text",
    });

    this.previewEl = contentEl.createDiv({ cls: "rednote-preview-card" });
    this.previewEl.style.display = "none";

    const actions = contentEl.createDiv({ cls: "rednote-actions" });

    this.fetchBtn = actions.createEl("button", {
      text: "Fetch preview",
      cls: "mod-cta",
    });
    this.fetchBtn.addEventListener("click", () => {
      void this.handleFetchPreview();
    });

    this.importBtn = actions.createEl("button", {
      text: "Import note",
      cls: "mod-cta",
    });
    this.importBtn.disabled = true;
    this.importBtn.addEventListener("click", () => {
      void this.handleImport();
    });

    if (this.initialInput.trim()) {
      void this.handleFetchPreview();
    }
  }

  public onClose(): void {
    this.contentEl.empty();
  }

  private setStatus(
    message: string,
    kind: "info" | "warning" | "error" = "info"
  ): void {
    this.statusEl.style.display = "block";
    this.statusEl.removeClass("is-error", "is-warning");
    if (kind === "error") this.statusEl.addClass("is-error");
    if (kind === "warning") this.statusEl.addClass("is-warning");
    this.statusEl.setText(message);
  }

  private clearStatus(): void {
    this.statusEl.style.display = "none";
    this.statusEl.setText("");
    this.progressContainerEl.style.display = "none";
  }

  private renderProgress(update: ImportProgressUpdate): void {
    this.setStatus(update.message);
    if (update.loadedBytes !== undefined) {
      this.progressContainerEl.style.display = "block";
      const loadedStr = formatMB(update.loadedBytes);
      const speedStr =
        update.bytesPerSecond !== undefined
          ? formatSpeed(update.bytesPerSecond)
          : "";

      if (update.totalBytes && update.totalBytes > 0) {
        const pct = Math.min(
          100,
          Math.round((update.loadedBytes / update.totalBytes) * 100)
        );
        this.progressFillEl.removeClass("is-indeterminate");
        this.progressFillEl.style.width = `${pct}%`;
        this.progressTextEl.setText(
          `${loadedStr} / ${formatMB(update.totalBytes)} (${pct}%)${speedStr ? ` · ${speedStr}` : ""}`
        );
      } else {
        this.progressFillEl.addClass("is-indeterminate");
        this.progressFillEl.style.width = "100%";
        this.progressTextEl.setText(
          `${loadedStr} downloaded${speedStr ? ` · ${speedStr}` : ""}`
        );
      }
    } else {
      this.progressContainerEl.style.display = "none";
    }
  }

  private setBusy(busy: boolean): void {
    this.isBusy = busy;
    this.fetchBtn.disabled = busy;
    this.importBtn.disabled = busy || this.currentNote === null;
  }

  private async handleFetchPreview(): Promise<void> {
    if (this.isBusy) return;
    const raw = this.inputEl.value.trim();
    if (!raw) {
      this.setStatus("Paste a share link or text first.", "warning");
      return;
    }

    this.setBusy(true);
    this.currentNote = null;
    this.previewEl.style.display = "none";
    this.setStatus("Fetching post metadata...");

    try {
      const note = await this.callbacks.fetchPreview(raw);
      this.currentNote = note;
      this.renderPreview(note);

      if (Platform.isMobileApp && note.videos.length > 0) {
        this.setStatus(
          `Mobile download cap is ${this.settings.mobileMaxMediaSizeMB} MB per file. Large videos may be skipped.`,
          "warning"
        );
      } else {
        this.clearStatus();
      }
    } catch (err) {
      const msg =
        err instanceof XhsImportError
          ? err.userAction
          : err instanceof Error
            ? err.message
            : String(err);
      this.setStatus(msg, "error");
    } finally {
      this.setBusy(false);
    }
  }

  private renderPreview(note: ParsedNote): void {
    this.previewEl.empty();
    this.previewEl.style.display = "block";

    this.previewEl.createDiv({
      text: note.title,
      cls: "rednote-preview-title",
    });

    const mediaSummary = [
      `${note.images.length} image(s)`,
      `${note.videos.length} video(s)`,
      `${note.livePhotoVideos.length} LivePhoto clip(s)`,
    ].join(" · ");

    this.previewEl.createDiv({
      text: `Author: ${note.author.nickname} · ${mediaSummary}`,
      cls: "rednote-preview-meta",
    });

    if (note.desc) {
      const snippet =
        note.desc.length > 400 ? `${note.desc.slice(0, 400)}...` : note.desc;
      this.previewEl.createDiv({
        text: snippet,
        cls: "rednote-preview-desc",
      });
    }

    if (note.tags.length > 0) {
      const tagsContainer = this.previewEl.createDiv({
        cls: "rednote-preview-tags",
      });
      for (const tag of note.tags.slice(0, 10)) {
        tagsContainer.createSpan({
          text: `#${tag}`,
          cls: "rednote-preview-tag",
        });
      }
    }
  }

  private async handleImport(): Promise<void> {
    if (this.isBusy || !this.currentNote) return;

    this.setBusy(true);
    this.setStatus("Starting import...");

    try {
      await this.callbacks.importNote(this.currentNote, (progressUpdate) => {
        this.renderProgress(progressUpdate);
      });
      new Notice(`Imported "${this.currentNote.title}".`);
      this.close();
    } catch (err) {
      this.progressContainerEl.style.display = "none";
      const msg =
        err instanceof XhsImportError
          ? err.userAction
          : err instanceof Error
            ? err.message
            : String(err);
      this.setStatus(msg, "error");
    } finally {
      this.setBusy(false);
    }
  }
}
