export type UserAgentProfile = "pc" | "mobile";

export const PC_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const MOBILE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";

export function getUserAgentString(profile: UserAgentProfile): string {
  return profile === "mobile" ? MOBILE_USER_AGENT : PC_USER_AGENT;
}

export interface DownloadProgressInfo {
  loadedBytes: number;
  totalBytes?: number;
  bytesPerSecond: number;
}

export interface HttpRequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  onProgress?: (info: DownloadProgressInfo) => void;
}

export interface HttpTextResponse {
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  text: string;
}

export interface HttpBinaryResponse {
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  data: ArrayBuffer;
}

export interface HttpClient {
  readonly isDesktopStreaming: boolean;
  fetchText(url: string, options?: HttpRequestOptions): Promise<HttpTextResponse>;
  downloadBinary(url: string, options?: HttpRequestOptions): Promise<HttpBinaryResponse>;
}
