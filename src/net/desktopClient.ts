import type * as http from "http";
import type * as https from "https";
import { XhsImportError } from "../core/errors";
import { preserveQueryParams } from "../core/url";
import {
  HttpBinaryResponse,
  HttpClient,
  HttpRequestOptions,
  HttpTextResponse,
} from "./httpClient";

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_REDIRECTS = 6;

export class DesktopHttpClient implements HttpClient {
  public readonly isDesktopStreaming = true;

  public async fetchText(
    url: string,
    options: HttpRequestOptions = {}
  ): Promise<HttpTextResponse> {
    const res = await this.requestRaw(url, options);
    const decoder = new TextDecoder("utf-8");
    return {
      status: res.status,
      finalUrl: res.finalUrl,
      headers: res.headers,
      text: decoder.decode(res.buffer),
    };
  }

  public async downloadBinary(
    url: string,
    options: HttpRequestOptions = {}
  ): Promise<HttpBinaryResponse> {
    const res = await this.requestRaw(url, options);
    const arrayBuffer = res.buffer.buffer.slice(
      res.buffer.byteOffset,
      res.buffer.byteOffset + res.buffer.byteLength
    ) as ArrayBuffer;
    return {
      status: res.status,
      finalUrl: res.finalUrl,
      headers: res.headers,
      data: arrayBuffer,
    };
  }

  private async requestRaw(
    initialUrl: string,
    options: HttpRequestOptions
  ): Promise<{
    status: number;
    finalUrl: string;
    headers: Record<string, string>;
    buffer: Uint8Array;
  }> {
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let currentUrl = initialUrl;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const result = await this.singleHop(currentUrl, options, timeoutMs);

      const isRedirect =
        result.status >= 300 &&
        result.status < 400 &&
        typeof result.headers.location === "string";

      if (!isRedirect) {
        return {
          status: result.status,
          finalUrl: currentUrl,
          headers: result.headers,
          buffer: result.buffer,
        };
      }

      const location = result.headers.location;
      const nextUrl = new URL(location, currentUrl).toString();
      const lowerNext = nextUrl.toLowerCase();

      // Stop early on login or security 404 redirects so caller can classify cleanly
      if (lowerNext.includes("/login") || lowerNext.includes("/404/sec_")) {
        return {
          status: result.status,
          finalUrl: nextUrl,
          headers: result.headers,
          buffer: result.buffer,
        };
      }

      currentUrl = preserveQueryParams(nextUrl, currentUrl);
    }

    throw new XhsImportError(
      "NETWORK_ERROR",
      `Too many redirects (>${maxRedirects}) while fetching ${initialUrl}.`,
      {
        userAction: "Too many redirects. Re-copy the share link and try again.",
      }
    );
  }

  private singleHop(
    targetUrl: string,
    options: HttpRequestOptions,
    timeoutMs: number
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    buffer: Uint8Array;
  }> {
    const httpMod = require("http") as typeof http;
    const httpsMod = require("https") as typeof https;

    return new Promise((resolve, reject) => {
      const parsed = new URL(targetUrl);
      const mod = parsed.protocol === "http:" ? httpMod : httpsMod;
      const req = mod.request(
        parsed,
        {
          method: options.method ?? "GET",
          headers: options.headers,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let totalBytesReceived = 0;
          const rawLength = res.headers["content-length"];
          const parsedLength =
            typeof rawLength === "string" ? Number(rawLength) : NaN;
          const totalBytes =
            Number.isFinite(parsedLength) && parsedLength > 0
              ? parsedLength
              : undefined;
          const startTime = Date.now();
          let lastEmitTime = 0;

          const emitProgress = (force = false) => {
            if (!options.onProgress) return;
            const now = Date.now();
            if (!force && now - lastEmitTime < 100) return;
            lastEmitTime = now;
            const elapsedSec = Math.max(0.05, (now - startTime) / 1000);
            options.onProgress({
              loadedBytes: totalBytesReceived,
              totalBytes,
              bytesPerSecond: totalBytesReceived / elapsedSec,
            });
          };

          res.on("data", (chunk: Buffer) => {
            totalBytesReceived += chunk.length;
            if (options.maxBytes && totalBytesReceived > options.maxBytes) {
              req.destroy(
                new XhsImportError(
                  "MOBILE_SIZE_CAP_EXCEEDED",
                  `Download exceeded ${options.maxBytes} bytes.`
                )
              );
              return;
            }
            chunks.push(chunk);
            emitProgress(false);
          });

          res.on("end", () => {
            emitProgress(true);
            const normalizedHeaders: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === "string") {
                normalizedHeaders[k.toLowerCase()] = v;
              } else if (Array.isArray(v)) {
                normalizedHeaders[k.toLowerCase()] = v.join(", ");
              }
            }
            const combined = Buffer.concat(chunks);
            resolve({
              status: res.statusCode ?? 0,
              headers: normalizedHeaders,
              buffer: combined,
            });
          });

          res.on("error", (err) => reject(err));
        }
      );

      req.on("timeout", () => {
        req.destroy(
          new XhsImportError(
            "NETWORK_ERROR",
            `Request timed out after ${timeoutMs} ms.`,
            {
              userAction: "Network request timed out. Try increasing the timeout in settings.",
            }
          )
        );
      });

      req.on("error", (err) => reject(err));

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    });
  }
}
