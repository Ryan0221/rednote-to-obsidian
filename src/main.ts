import { Notice, Platform, Plugin } from "obsidian";
import { XhsImportError } from "./core/errors";
import {
  DEFAULT_SETTINGS,
  ParsedNote,
  RedNotePluginSettings,
} from "./core/types";
import { DesktopHttpClient } from "./net/desktopClient";
import { HttpClient } from "./net/httpClient";
import { MobileHttpClient } from "./net/mobileClient";
import { XhsFetcher } from "./net/xhsFetcher";
import { ImportModal } from "./ui/ImportModal";
import { resolveProtocolInput } from "./ui/protocolHandler";
import { RedNoteSettingsTab } from "./ui/SettingsTab";
import { ImportProgressUpdate, NoteWriter } from "./vault/noteWriter";
import { getCookieSecret } from "./vault/secretStorage";

export default class RedNoteImporterPlugin extends Plugin {
  public settings: RedNotePluginSettings = { ...DEFAULT_SETTINGS };
  private httpClient!: HttpClient;
  private fetcher!: XhsFetcher;
  private writer!: NoteWriter;

  public async onload(): Promise<void> {
    await this.loadSettings();

    this.httpClient = Platform.isDesktopApp
      ? new DesktopHttpClient()
      : new MobileHttpClient(this.settings.mobileMaxMediaSizeMB);

    this.fetcher = new XhsFetcher(this.httpClient);
    this.writer = new NoteWriter(this.app, this.httpClient);

    this.addRibbonIcon("download", "Import RedNote post", () => {
      this.openImportModal();
    });

    this.addCommand({
      id: "import-rednote-post",
      name: "Import RedNote post",
      callback: () => {
        this.openImportModal();
      },
    });

    this.addCommand({
      id: "retry-failed-rednote-media",
      name: "Retry failed media downloads",
      callback: () => {
        void this.handleRetryFailedMedia();
      },
    });

    this.registerObsidianProtocolHandler("rednote-importer", (params) => {
      const targetInput = resolveProtocolInput(params);
      if (!targetInput) {
        new Notice("Missing 'url' parameter in rednote-importer URI.");
        return;
      }
      this.openImportModal(targetInput);
    });

    this.addSettingTab(new RedNoteSettingsTab(this.app, this));
    this.applyGalleryStyles();
  }

  public onunload(): void {
    document.body.removeClass(
      "rednote-gallery-row",
      "rednote-gallery-vertical",
      "rednote-fit-cover",
      "rednote-fit-contain"
    );
    document.body.style.removeProperty("--rednote-gallery-size");
  }

  public applyGalleryStyles(): void {
    document.body.removeClass(
      "rednote-gallery-row",
      "rednote-gallery-vertical",
      "rednote-fit-cover",
      "rednote-fit-contain"
    );
    document.body.addClass(
      this.settings.imageLayoutMode === "vertical"
        ? "rednote-gallery-vertical"
        : "rednote-gallery-row"
    );
    document.body.addClass(
      this.settings.imageFitMode === "cover"
        ? "rednote-fit-cover"
        : "rednote-fit-contain"
    );
    document.body.style.setProperty(
      "--rednote-gallery-size",
      `${this.settings.imageDisplayWidth || 200}px`
    );
  }

  public async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<RedNotePluginSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded ?? {});
    if (!Array.isArray(this.settings.failedMedia)) {
      this.settings.failedMedia = [];
    }
  }

  public async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private openImportModal(initialInput = ""): void {
    new ImportModal(
      this.app,
      this.settings,
      {
        fetchPreview: (input, onStatus) =>
          this.fetchNotePreview(input, onStatus),
        importNote: (note, onProgress) =>
          this.performNoteImport(note, onProgress),
        listSubfolders: () =>
          this.writer.listSubfolders(this.settings.targetFolder),
        onSelectSubfolder: async (subfolder) => {
          this.settings.selectedSubfolder = subfolder || "Uncategorized";
          await this.saveSettings();
        },
        onCreateSubfolder: async (subfolder) => {
          const clean = subfolder.replace(/[\\/:*?"<>|]+/g, " ").trim();
          if (!clean) {
            throw new Error("Invalid subfolder name.");
          }
          await this.writer.ensureSubfolderWithMedia(
            this.settings.targetFolder,
            clean,
            this.settings.mediaFolderName
          );
          this.settings.selectedSubfolder = clean;
          await this.saveSettings();
          return clean;
        },
      },
      initialInput
    ).open();
  }

  private async fetchNotePreview(
    input: string,
    onStatus?: (detail: string) => void
  ): Promise<ParsedNote> {
    const cookie = await getCookieSecret(this.app);
    return this.fetcher.fetchNote(input, {
      cookie,
      timeoutMs: this.settings.mediaTimeoutMs,
      importComments: this.settings.importComments,
      useSidecarOnDesktop: this.settings.useSidecarOnDesktop,
      sidecarUrl: this.settings.sidecarUrl,
      sidecarToken: this.settings.sidecarToken,
      onStatus,
    });
  }

  private async performNoteImport(
    note: ParsedNote,
    onProgress: (update: ImportProgressUpdate) => void
  ): Promise<void> {
    const result = await this.writer.importNote(note, this.settings, onProgress);
    if (result.failedMedia.length > 0) {
      this.settings.failedMedia.push(...result.failedMedia);
      await this.saveSettings();
      new Notice(
        `Imported note with ${result.failedMedia.length} failed media download(s) (${result.failedMedia[0].error}). Run "Retry failed media downloads" later.`
      );
    }

    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(result.file);
  }

  private async handleRetryFailedMedia(): Promise<void> {
    if (this.settings.failedMedia.length === 0) {
      new Notice("No failed RedNote media downloads in queue.");
      return;
    }

    new Notice(
      `Retrying ${this.settings.failedMedia.length} failed media download(s)...`
    );

    try {
      const { succeeded, remaining } = await this.writer.retryFailedMedia(
        this.settings.failedMedia,
        this.settings
      );
      this.settings.failedMedia = remaining;
      await this.saveSettings();

      new Notice(
        `Media retry finished: ${succeeded} succeeded, ${remaining.length} remaining.`
      );
    } catch (err) {
      const msg =
        err instanceof XhsImportError
          ? err.userAction
          : err instanceof Error
            ? err.message
            : String(err);
      new Notice(`Retry failed: ${msg}`);
    }
  }
}
