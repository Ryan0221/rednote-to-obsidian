import { describe, expect, it } from "vitest";
import { classifyXhsResponse, XhsImportError } from "../src/core/errors";
import {
  cleanWatermarkFreeImageUrl,
  parseNoteFromState,
} from "../src/core/parser";
import {
  extractInitialStateRaw,
  parseInitialState,
  sanitizeInitialStateJson,
} from "../src/core/sanitizer";
import {
  buildBareExploreUrl,
  computeCanonicalKey,
  extractNoteIdFromUrl,
  extractXhsUrl,
  isAppShareUrl,
  preserveQueryParams,
} from "../src/core/url";

describe("URL extraction and query-parameter preservation", () => {
  it("extracts URL from Chinese mobile share text and preserves xsec_token", () => {
    const shareText =
      "小红书分享：周末去露营🏕️ https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60001020304?xsec_token=AB12345_xyz&xsec_source=app_share&app_platform=android 复制本条信息";
    const url = extractXhsUrl(shareText);
    expect(url).toBe(
      "https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60001020304?xsec_token=AB12345_xyz&xsec_source=app_share&app_platform=android"
    );
    expect(isAppShareUrl(url)).toBe(true);
    expect(extractNoteIdFromUrl(url)).toBe("66a1b2c3d4e5f60001020304");
    expect(computeCanonicalKey(url)).toBe("xhs:66a1b2c3d4e5f60001020304");
  });

  it("supports xhslink.com, xhslink.cn, and rednote.com", () => {
    expect(extractXhsUrl("看这个 http://xhslink.cn/a/12345AbCd，快看")).toBe(
      "http://xhslink.cn/a/12345AbCd"
    );
    expect(
      extractXhsUrl("Check https://www.rednote.com/explore/123456?xsec_token=tk")
    ).toBe("https://www.rednote.com/explore/123456?xsec_token=tk");
  });

  it("preserves load-bearing params across redirects", () => {
    const original =
      "https://www.xiaohongshu.com/explore/abc123?xsec_token=tok123&xsec_source=app_share";
    const redirected = "https://www.xiaohongshu.com/explore/abc123";
    const preserved = preserveQueryParams(redirected, original);
    expect(preserved).toContain("xsec_token=tok123");
    expect(preserved).toContain("xsec_source=app_share");
  });

  it("builds bare explore URL fallback", () => {
    expect(
      buildBareExploreUrl("https://www.xiaohongshu.com/discovery/item/note999?foo=bar")
    ).toBe("https://www.xiaohongshu.com/explore/note999");
  });
});

describe("__INITIAL_STATE__ extraction and sanitization", () => {
  it("sanitizes undefined, new Map, new Set, new Date without corrupting string literals", () => {
    const raw = `{"a":undefined,"b":"hello undefined new Map()","c":new Map(),"d":new Set([1,2]),"e":new Date("2026-01-01")}`;
    const sanitized = sanitizeInitialStateJson(raw);
    const parsed = JSON.parse(sanitized);
    expect(parsed.a).toBeNull();
    expect(parsed.b).toBe("hello undefined new Map()");
    expect(parsed.c).toEqual({});
    expect(parsed.d).toEqual([]);
    expect(parsed.e).toBeNull();
  });

  it("extracts and parses window.__INITIAL_STATE__ from SSR HTML", () => {
    const html = `
      <html><head><script>
        window.__INITIAL_STATE__ = {"note":{"noteDetailMap":{"n1":{"note":{"noteId":"n1","title":"Test","desc":"Body with } brace","type":"normal","user":{"nickname":"Alice","userId":"u1"},"imageList":[]}}}}};
      </script></head><body></body></html>
    `;
    const raw = extractInitialStateRaw(html);
    expect(raw.startsWith("{")).toBe(true);
    const state = parseInitialState(html);
    const note = parseNoteFromState(
      state,
      "https://www.xiaohongshu.com/explore/n1"
    );
    expect(note.noteId).toBe("n1");
    expect(note.title).toBe("Test");
    expect(note.desc).toBe("Body with } brace");
    expect(note.author.nickname).toBe("Alice");
  });
});

describe("Parser media extraction (watermark-free images, video, LivePhotos)", () => {
  it("cleans watermark/resize directives from image URLs", () => {
    expect(
      cleanWatermarkFreeImageUrl(
        "http://sns-webpic-qc.xhscdn.com/2026/01/abc.jpg!nd_dft_wlteh_webp_3?imageView2/2/w/1080&watermark=1"
      )
    ).toBe("https://sns-webpic-qc.xhscdn.com/2026/01/abc.jpg");
  });

  it("extracts video via originVideoKey and LivePhoto MP4 clips", () => {
    const state = {
      note: {
        noteDetailMap: {
          vid1: {
            note: {
              noteId: "vid1",
              title: "Camping Vlog",
              desc: "Fun trip",
              type: "video",
              user: { nickname: "Bob", userId: "u2" },
              tagList: [{ name: "camping" }, { name: "travel" }],
              imageList: [
                {
                  urlDefault: "https://sns-webpic-qc.xhscdn.com/cover.jpg!nd_dft",
                  livePhoto: true,
                  stream: {
                    h264: [
                      {
                        masterUrl: "https://sns-video-bd.xhscdn.com/live1.mp4",
                        streamType: 10,
                      },
                    ],
                  },
                },
              ],
              video: {
                consumer: { originVideoKey: "/stream/origin_vid.mp4" },
                media: {
                  stream: {
                    h264: [
                      {
                        masterUrl: "https://sns-video-bd.xhscdn.com/fallback.mp4",
                        streamType: 20,
                      },
                    ],
                  },
                },
              },
            },
            comments: {
              list: [
                {
                  id: "c1",
                  content: "Great spot!",
                  likeCount: 12,
                  ipLocation: "Zhejiang",
                  userInfo: { nickname: "Carol" },
                  subComments: [
                    {
                      id: "c1-1",
                      content: "Thanks!",
                      userInfo: { nickname: "Bob" },
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    };

    const note = parseNoteFromState(
      state,
      "https://www.xiaohongshu.com/explore/vid1"
    );
    expect(note.noteType).toBe("video");
    expect(note.tags).toEqual(["camping", "travel"]);
    expect(note.images).toHaveLength(1);
    expect(note.images[0].url).toBe("https://sns-webpic-qc.xhscdn.com/cover.jpg");
    expect(note.images[0].fallbackUrls).toContain(
      "https://sns-webpic-qc.xhscdn.com/cover.jpg!nd_dft"
    );
    expect(note.livePhotoVideos).toHaveLength(1);
    expect(note.livePhotoVideos[0].url).toBe(
      "https://sns-video-bd.xhscdn.com/live1.mp4"
    );
    expect(note.videos).toHaveLength(1);
    expect(note.videos[0].url).toBe(
      "https://sns-video-bd.xhscdn.com/stream/origin_vid.mp4"
    );
    expect(note.videos[0].fallbackUrls).toContain(
      "https://sns-video-bd.xhscdn.com/fallback.mp4"
    );
    expect(note.comments).toHaveLength(1);
    expect(note.comments?.[0].author).toBe("Carol");
    expect(note.comments?.[0].replies[0].content).toBe("Thanks!");
  });

  it("throws MEDIA_DELETED_OR_PRIVATE when noteDetailMap[id].note is empty", () => {
    const state = {
      note: {
        noteDetailMap: {
          dead1: { note: {} },
        },
      },
    };
    expect(() =>
      parseNoteFromState(state, "https://www.xiaohongshu.com/explore/dead1")
    ).toThrowError(XhsImportError);
    try {
      parseNoteFromState(state, "https://www.xiaohongshu.com/explore/dead1");
    } catch (err) {
      expect((err as XhsImportError).code).toBe("MEDIA_DELETED_OR_PRIVATE");
      expect((err as XhsImportError).terminal).toBe(true);
    }
  });
});

describe("Error classification matrix", () => {
  it("classifies -510001 as APP_SHARE_UA_MISMATCH (retryable)", () => {
    const err = classifyXhsResponse({
      status: 200,
      finalUrl: "https://www.xiaohongshu.com/explore?undertake_note_error=-510001",
      body: "该内容暂时无法查看",
    });
    expect(err?.code).toBe("APP_SHARE_UA_MISMATCH");
    expect(err?.retryableWithOppositeUa).toBe(true);
  });

  it("classifies 300011, 300017, 300031, /login, and deleted 404", () => {
    expect(
      classifyXhsResponse({
        status: 200,
        finalUrl: "https://www.xiaohongshu.com/explore/1",
        body: '{"code":300011}',
      })?.code
    ).toBe("COOKIE_EXPIRED_OR_ANOMALY");

    expect(
      classifyXhsResponse({
        status: 200,
        finalUrl: "https://www.xiaohongshu.com/explore/1",
        body: '{"code":300017}',
      })?.code
    ).toBe("TOKEN_SOURCE_MISMATCH");

    expect(
      classifyXhsResponse({
        status: 404,
        finalUrl: "https://www.xiaohongshu.com/404/sec_abc",
        body: "xhs_sec_server",
      })?.code
    ).toBe("RISK_CONTROL_OR_TOKEN_EXPIRED");

    expect(
      classifyXhsResponse({
        status: 302,
        finalUrl: "https://www.xiaohongshu.com/login",
      })?.code
    ).toBe("LOGIN_REQUIRED");

    expect(
      classifyXhsResponse({
        status: 404,
        finalUrl: "https://www.xiaohongshu.com/404?source=note&noteId=123",
      })?.code
    ).toBe("MEDIA_DELETED_OR_PRIVATE");
  });
});
