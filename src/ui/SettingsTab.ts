import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type RedNoteImporterPlugin from "../main";
import {
  getCookieSecret,
  isSecretStorageAvailable,
  setCookieSecret,
} from "../vault/secretStorage";

export class RedNoteSettingsTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: RedNoteImporterPlugin
  ) {
    super(app, plugin);
  }

  public display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Storage and naming").setHeading();

    new Setting(containerEl)
      .setName("Target folder")
      .setDesc("Vault folder where imported RedNote posts will be saved.")
      .addText((text) =>
        text
          .setPlaceholder("RedNote")
          .setValue(this.plugin.settings.targetFolder)
          .onChange(async (value) => {
            this.plugin.settings.targetFolder = value.trim() || "RedNote";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Filename template")
      .setDesc(
        "Supports {{date}}, {{title}}, {{author}}, and {{id}} placeholders."
      )
      .addText((text) =>
        text
          .setPlaceholder("{{date}}-{{title}}")
          .setValue(this.plugin.settings.filenameTemplate)
          .onChange(async (value) => {
            this.plugin.settings.filenameTemplate =
              value.trim() || "{{date}}-{{title}}";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName("Media downloads").setHeading();

    new Setting(containerEl)
      .setName("Download images")
      .setDesc("Save watermark-free post images locally in your vault.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.downloadImages)
          .onChange(async (value) => {
            this.plugin.settings.downloadImages = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Download videos")
      .setDesc("Save post MP4 videos locally and embed them with wikilinks.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.downloadVideos)
          .onChange(async (value) => {
            this.plugin.settings.downloadVideos = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Download LivePhotos")
      .setDesc("Save paired LivePhoto MP4 clips alongside still images.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.downloadLivePhotos)
          .onChange(async (value) => {
            this.plugin.settings.downloadLivePhotos = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Import comments")
      .setDesc("Append post comments at the bottom of the note under ### Comment.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.importComments)
          .onChange(async (value) => {
            this.plugin.settings.importComments = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Display multiple images in a row")
      .setDesc(
        "Arrange multiple images side by side from left to right on one line."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.displayImagesInRow)
          .onChange(async (value) => {
            this.plugin.settings.displayImagesInRow = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Image display width (px)")
      .setDesc(
        "Fixed display width for embedded images (set 0 for original size)."
      )
      .addText((text) =>
        text
          .setPlaceholder("300")
          .setValue(String(this.plugin.settings.imageDisplayWidth))
          .onChange(async (value) => {
            const parsed = Number(value);
            if (Number.isFinite(parsed) && parsed >= 0) {
              this.plugin.settings.imageDisplayWidth = Math.round(parsed);
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl)
      .setName("Media timeout (ms)")
      .setDesc("Maximum time to wait for each media download before retrying.")
      .addText((text) =>
        text
          .setPlaceholder("30000")
          .setValue(String(this.plugin.settings.mediaTimeoutMs))
          .onChange(async (value) => {
            const parsed = Number(value);
            if (Number.isFinite(parsed) && parsed >= 5000) {
              this.plugin.settings.mediaTimeoutMs = Math.round(parsed);
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl)
      .setName("Max media retries")
      .setDesc("Number of retry attempts per media URL before queueing for later.")
      .addText((text) =>
        text
          .setPlaceholder("2")
          .setValue(String(this.plugin.settings.mediaMaxRetries))
          .onChange(async (value) => {
            const parsed = Number(value);
            if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 5) {
              this.plugin.settings.mediaMaxRetries = Math.round(parsed);
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl)
      .setName("Mobile max media size (MB)")
      .setDesc(
        "Size cap per media file on mobile to avoid base64 bridge memory crashes."
      )
      .addText((text) =>
        text
          .setPlaceholder("25")
          .setValue(String(this.plugin.settings.mobileMaxMediaSizeMB))
          .onChange(async (value) => {
            const parsed = Number(value);
            if (Number.isFinite(parsed) && parsed >= 1) {
              this.plugin.settings.mobileMaxMediaSizeMB = Math.round(parsed);
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl).setName("Authentication and sidecar").setHeading();

    const secretAvailable = isSecretStorageAvailable(this.app);
    const cookieSetting = new Setting(containerEl)
      .setName("Optional Xiaohongshu cookie")
      .setDesc(
        secretAvailable
          ? "Stored via Obsidian secretStorage (never saved in data.json). Used only when posts require login."
          : "Requires Obsidian 1.11.4+ secretStorage. Not stored in data.json for security."
      );

    if (secretAvailable) {
      let cookieDraft = "";
      cookieSetting.addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("Paste cookie string (optional)");
        void getCookieSecret(this.app).then((existing) => {
          cookieDraft = existing;
          text.setValue(existing);
        });
        text.onChange((val) => {
          cookieDraft = val;
        });
      });
      cookieSetting.addButton((btn) =>
        btn.setButtonText("Save cookie").onClick(async () => {
          const ok = await setCookieSecret(this.app, cookieDraft);
          new Notice(
            ok
              ? "Cookie saved to secret storage."
              : "Secret storage is unavailable on this Obsidian version."
          );
        })
      );
    }

    if (Platform.isDesktopApp) {
      new Setting(containerEl)
        .setName("Use local XHS-Downloader sidecar")
        .setDesc(
          "Desktop only: delegate note metadata fetching to a local XHS-Downloader HTTP server."
        )
        .addToggle((toggle) =>
          toggle
            .setValue(this.plugin.settings.useSidecarOnDesktop)
            .onChange(async (value) => {
              this.plugin.settings.useSidecarOnDesktop = value;
              await this.plugin.saveSettings();
            })
        );

      new Setting(containerEl)
        .setName("Sidecar URL")
        .setDesc("Base URL of your local XHS-Downloader API server.")
        .addText((text) =>
          text
            .setPlaceholder("http://127.0.0.1:5556")
            .setValue(this.plugin.settings.sidecarUrl)
            .onChange(async (value) => {
              this.plugin.settings.sidecarUrl =
                value.trim() || "http://127.0.0.1:5556";
              await this.plugin.saveSettings();
            })
        );

      new Setting(containerEl)
        .setName("Sidecar Bearer token")
        .setDesc("Optional Bearer token if XHS-Downloader authentication is enabled.")
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setPlaceholder("Optional token")
            .setValue(this.plugin.settings.sidecarToken)
            .onChange(async (value) => {
              this.plugin.settings.sidecarToken = value.trim();
              await this.plugin.saveSettings();
            });
        });
    }
  }
}
