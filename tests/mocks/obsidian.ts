export const Platform = {
  isDesktopApp: true,
  isMobileApp: false,
};

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+/, "");
}

export class Notice {
  public message: string;
  constructor(message: string) {
    this.message = message;
  }
}

export class TFile {
  public path: string;
  constructor(path: string) {
    this.path = path;
  }
}

export class Modal {
  public app: unknown;
  public contentEl = {
    empty: () => {},
    addClass: () => {},
    createEl: () => ({}),
    createDiv: () => ({}),
  };
  constructor(app: unknown) {
    this.app = app;
  }
  open(): void {}
  close(): void {}
}

export class Plugin {}
export class PluginSettingTab {}
export class Setting {}

export async function requestUrl(_opts: unknown): Promise<{
  status: number;
  headers: Record<string, string>;
  text: string;
  arrayBuffer: ArrayBuffer;
}> {
  throw new Error("requestUrl mock not configured");
}
