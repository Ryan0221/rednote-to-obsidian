import { requestUrl } from "obsidian";
import { XhsImportError } from "../core/errors";
import {
  HttpBinaryResponse,
  HttpClient,
  HttpRequestOptions,
  HttpTextResponse,
} from "./httpClient";

const DEFAULT_TIMEOUT_MS = 30000;

export class MobileHttpClient implements HttpClient {
  public readonly isDesktopStreaming = false;
  private readonly defaultMaxBytes: number;

  constructor(maxMediaSizeMB = 25) {
    this.defaultMaxBytes = maxMediaSizeMB * 1024 * 1024;
  }

  public async fetchText(
    url: string,
    options: HttpRequestOptions = {}
  ): Promise<HttpTextResponse> {
    const res = await this.executeWithTimeout(url, options);
    const headers = normalizeHeaders(res.headers);
    return {
      status: res.status,
      finalUrl: url,
      headers,
      text: res.text ?? "",
    };
  }

  public async downloadBinary(
    url: string,
    options: HttpRequestOptions = {}
  ): Promise<HttpBinaryResponse> {
    const maxBytes = options.maxBytes ?? this.defaultMaxBytes;
    const startTime = Date.now();
    const res = await this.executeWithTimeout(url, options);
    const headers = normalizeHeaders(res.headers);

    const contentLength = Number(headers["content-length"] ?? "0");
    if (maxBytes > 0 && contentLength > maxBytes) {
      throw new XhsImportError(
        "MOBILE_SIZE_CAP_EXCEEDED",
        `Media size (${Math.round(contentLength / (1024 * 1024))} MB) exceeds mobile limit.`,
        {
          terminal: true,
          userAction:
            "This media file exceeds the mobile size limit. Increase the limit in settings or import on desktop.",
        }
      );
    }

    const buffer = res.arrayBuffer;
    if (maxBytes > 0 && buffer.byteLength > maxBytes) {
      throw new XhsImportError(
        "MOBILE_SIZE_CAP_EXCEEDED",
        `Downloaded media (${Math.round(buffer.byteLength / (1024 * 1024))} MB) exceeds mobile limit.`,
        {
          terminal: true,
          userAction:
            "This media file exceeds the mobile size limit. Increase the limit in settings or import on desktop.",
        }
      );
    }

    if (options.onProgress) {
      const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
      options.onProgress({
        loadedBytes: buffer.byteLength,
        totalBytes: contentLength > 0 ? contentLength : buffer.byteLength,
        bytesPerSecond: buffer.byteLength / elapsedSec,
      });
    }

    return {
      status: res.status,
      finalUrl: url,
      headers,
      data: buffer,
    };
  }

  private async executeWithTimeout(url: string, options: HttpRequestOptions) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const reqPromise = requestUrl({
      url,
      method: options.method ?? "GET",
      headers: options.headers,
      body: options.body,
      throw: false,
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new XhsImportError(
            "NETWORK_ERROR",
            `Request timed out after ${timeoutMs} ms.`,
            {
              userAction:
                "Network request timed out. Try increasing the media timeout in settings.",
            }
          )
        );
      }, timeoutMs);
    });

    try {
      return await Promise.race([reqPromise, timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

function normalizeHeaders(
  headers: Record<string, string> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}
