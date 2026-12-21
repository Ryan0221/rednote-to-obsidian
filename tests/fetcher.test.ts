import { describe, expect, it } from "vitest";
import {
  applyNoteFrontmatter,
  buildNoteMarkdownBody,
  renderNoteFilename,
} from "../src/core/markdown";
import { ParsedNote } from "../src/core/types";
import {
  HttpBinaryResponse,
  HttpClient,
  HttpRequestOptions,
  HttpTextResponse,
} from "../src/net/httpClient";
import { XhsFetcher } from "../src/net/xhsFetcher";

class MockHttpClient implements HttpClient {
  public readonly isDesktopStreaming = true;
  public calls: Array<{ url: string; headers?: Record<string, string> }> = [];

  constructor(
    private readonly handler: (
      url: string,
      options?: HttpRequestOptions
    ) => Promise<HttpTextResponse>
  ) {}

  fetchText(url: string, options?: HttpRequestOptions): Promise<HttpTextResponse> {
    this.calls.push({ url, headers: options?.headers });
    return this.handler(url, options);
  }

  downloadBinary(): Promise<HttpBinaryResponse> {
    throw new Error("Not used in fetcher test");
  }
}

describe("XhsFetcher Dual-UA adaptive fallback", () => {
  it("imports paginated wire-format comments without opening a browser", async () => {
    const client = new MockHttpClient(async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname.includes("/comment/page")) {
        const secondPage = parsed.searchParams.get("cursor") === "next";
        expect(parsed.searchParams.get("xsec_token")).toBe("token+value");
        return {
          status: 200, finalUrl: url, headers: {},
          text: JSON.stringify({ success: true, data: {
            comments: [{
              id: secondPage ? "c2" : "c1", content: "Hello",
              user_info: { nickname: "Reader" }, like_count: "3",
              sub_comments: [{ id: "r1", content: "Reply", user_info: { nickname: "Author" } }],
            }],
            has_more: !secondPage, cursor: "next",
          } }),
        };
      }
      return {
        status: 200, finalUrl: url, headers: {},
        text: `<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"n3":{"note":{"noteId":"n3","title":"Post","desc":"Body"}}}}};</script>`,
      };
    });
    const note = await new XhsFetcher(client).fetchNote(
      "https://www.xiaohongshu.com/explore/n3?xsec_token=token%2Bvalue"
    );
    expect(note.comments?.map((comment) => comment.id)).toEqual(["c1", "c2"]);
    expect(note.comments?.[0]).toMatchObject({ author: "Reader", likeCount: "3" });
    expect(note.comments?.[0].replies[0].author).toBe("Author");
    expect(note.commentImportWarning).toBeUndefined();
    expect(client.calls).toHaveLength(3);
  });

  it("warns when the comment API rejects a request and still returns the post", async () => {
    const client = new MockHttpClient(async (url) => ({
      status: 200, finalUrl: url, headers: {},
      text: url.includes("/comment/page")
        ? JSON.stringify({ success: false, code: -1 })
        : `<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"n4":{"note":{"noteId":"n4","title":"Post","desc":"Body"}}}}};</script>`,
    }));
    const note = await new XhsFetcher(client).fetchNote("https://www.xiaohongshu.com/explore/n4");
    expect(note.title).toBe("Post");
    expect(note.commentImportWarning).toBeTruthy();
    expect(note.comments).toEqual([]);
    expect(client.calls).toHaveLength(3);
  });

  it("retries with opposite User-Agent on -510001 and succeeds", async () => {
    let attempt = 0;
    const client = new MockHttpClient(async (url) => {
      if (url.includes("/api/sns/web/v2/comment/page")) {
        return { status: 404, finalUrl: url, headers: {}, text: "" };
      }
      attempt++;
      if (attempt === 1) {
        return {
          status: 200,
          finalUrl: `${url}&undertake_note_error=-510001`,
          headers: {},
          text: "该内容暂时无法查看",
        };
      }
      return {
        status: 200,
        finalUrl: url,
        headers: {},
        text: `<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"n1":{"note":{"noteId":"n1","title":"Recovered","desc":"OK","type":"normal","user":{"nickname":"Ann"},"imageList":[]}}}}};</script>`,
      };
    });

    const fetcher = new XhsFetcher(client);
    const note = await fetcher.fetchNote(
      "https://www.xiaohongshu.com/explore/n1?xsec_token=t1&xsec_source=app_share",
      { importComments: false }
    );

    expect(attempt).toBe(2);
    expect(note.title).toBe("Recovered");
    expect(client.calls[0].headers?.["User-Agent"]).toContain("iPhone");
    expect(client.calls[1].headers?.["User-Agent"]).toContain("Windows NT");
  });

  it("fetches comments from /api/sns/web/v2/comment/page when SSR comments are empty", async () => {
    const client = new MockHttpClient(async (url) => {
      if (url.includes("/api/sns/web/v2/comment/page")) {
        return {
          status: 200,
          finalUrl: url,
          headers: {},
          text: JSON.stringify({
            success: true,
            data: {
              comments: [
                {
                  id: "api-c1",
                  content: "Fetched from API!",
                  likeCount: "8",
                  userInfo: { nickname: "Dave" },
                  subComments: [],
                },
              ],
            },
          }),
        };
      }
      return {
        status: 200,
        finalUrl: url,
        headers: {},
        text: `<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"n2":{"note":{"noteId":"n2","title":"API Comments","desc":"Body","type":"normal","user":{"nickname":"Eve"},"imageList":[]}}}}};</script>`,
      };
    });

    const fetcher = new XhsFetcher(client);
    const note = await fetcher.fetchNote(
      "https://www.xiaohongshu.com/explore/n2?xsec_token=t2"
    );
    expect(note.comments).toHaveLength(1);
    expect(note.comments?.[0].author).toBe("Dave");
    expect(note.comments?.[0].content).toBe("Fetched from API!");
  });
});

describe("Markdown & frontmatter rendering", () => {
  it("renders native wikilink embeds and structured frontmatter", () => {
    const note: ParsedNote = {
      noteId: "n123",
      title: "Special: Title [Test]?",
      desc: "Hello world",
      noteType: "video",
      author: { userId: "u1", nickname: "Alice" },
      tags: ["obsidian", "rednote"],
      images: [],
      videos: [],
      livePhotoVideos: [],
      sourceUrl: "https://www.xiaohongshu.com/explore/n123?xsec_token=abc",
      canonicalKey: "xhs:n123",
      publishedAt: "2026-12-20T10:00:00.000Z",
      comments: [
        {
          id: "c1",
          author: "Commenter",
          content: "Nice post!",
          likeCount: 5,
          replies: [],
        },
      ],
    };

    const filename = renderNoteFilename("{{date}}-{{title}}", note);
    expect(filename).toBe("2026-12-20-Special Title Test");

    const body = buildNoteMarkdownBody(note, [
      {
        id: "v1",
        type: "video",
        remoteUrl: "https://cdn.example.com/v1.mp4",
        vaultPath: "attachments/n123-video.mp4",
      },
      {
        id: "i1",
        type: "image",
        remoteUrl: "https://cdn.example.com/i1.jpg",
        vaultPath: "attachments/n123-1.jpg",
      },
      {
        id: "i2",
        type: "image",
        remoteUrl: "https://cdn.example.com/i2.jpg",
        vaultPath: "attachments/n123-2.jpg",
      },
      {
        id: "l1",
        type: "livephoto-video",
        remoteUrl: "https://cdn.example.com/l1.mp4",
        vaultPath: "attachments/n123-1-live.mp4",
        pairedImageId: "i1",
      },
    ]);

    expect(body).toContain("![[attachments/n123-video.mp4]]");
    expect(body).toContain(
      "![[attachments/n123-1.jpg|200]] ![[attachments/n123-2.jpg|200]]"
    );
    expect(body).toContain("![[attachments/n123-1-live.mp4]]");
    expect(body).toContain("#obsidian #rednote");
    expect(body).toContain("### Comment\n\n- **Commenter** (5 likes): Nice post!");

    const fm: Record<string, unknown> = {};
    applyNoteFrontmatter(fm, note, "2026-12-21T00:00:00.000Z");
    expect(fm.title).toBe("Special: Title [Test]?");
    expect(fm.note_id).toBe("n123");
    expect(fm.tags).toEqual(["obsidian", "rednote"]);
  });
});
