import { XhsImportError } from "./errors";
import { MediaItem, ParsedComment, ParsedNote } from "./types";
import { computeCanonicalKey, extractNoteIdFromUrl } from "./url";

type UnknownRecord = Record<string, unknown>;

function asRecord(val: unknown): UnknownRecord | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as UnknownRecord)
    : null;
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function asString(val: unknown, fallback = ""): string {
  return typeof val === "string" ? val : fallback;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function ensureHttps(url: string): string {
  if (!url) return "";
  if (url.startsWith("//")) return `https:${url}`;
  if (url.startsWith("http://")) return `https://${url.slice(7)}`;
  return url;
}

/**
 * Strips common Xiaohongshu CDN watermark / resize parameters to obtain
 * the cleanest available image URL.
 */
export function cleanWatermarkFreeImageUrl(rawUrl: string): string {
  const normalized = ensureHttps(rawUrl.trim());
  if (!normalized) return "";

  try {
    const parsed = new URL(normalized);
    // Remove imageView2 / imageMogr2 / watermark query or path suffixes if present
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (
        key.startsWith("imageView2") ||
        key.startsWith("imageMogr2") ||
        key === "watermark"
      ) {
        parsed.searchParams.delete(key);
      }
    }
    // Strip `!nd_...` or `!w_...` style CDN directives at the end of pathname
    const bangIndex = parsed.pathname.indexOf("!");
    if (bangIndex !== -1) {
      parsed.pathname = parsed.pathname.slice(0, bangIndex);
    }
    return parsed.toString();
  } catch {
    return normalized;
  }
}

/**
 * Locates the note payload in either PC (`note.noteDetailMap[id].note`)
 * or H5/mobile (`noteData.data.noteData` / `note.note` / `noteDetail`) SSR state.
 */
function locateNoteObject(
  state: UnknownRecord,
  hintNoteId: string | null
): { note: UnknownRecord; noteId: string } {
  const noteSection = asRecord(state.note);
  if (noteSection) {
    const detailMap = asRecord(noteSection.noteDetailMap);
    if (detailMap) {
      const targetKey =
        (hintNoteId && detailMap[hintNoteId] ? hintNoteId : null) ??
        Object.keys(detailMap).find((k) => k !== "undefined" && k !== "null");

      if (targetKey) {
        const entry = asRecord(detailMap[targetKey]);
        const noteObj = asRecord(entry?.note);
        if (noteObj) {
          if (Object.keys(noteObj).length === 0) {
            throw new XhsImportError(
              "MEDIA_DELETED_OR_PRIVATE",
              `noteDetailMap[${targetKey}].note is empty.`,
              {
                terminal: true,
                userAction:
                  "This post has been deleted or set to private by the author.",
              }
            );
          }
          return {
            note: noteObj,
            noteId: asString(noteObj.noteId, targetKey),
          };
        }
      }
    }

    const directNote = asRecord(noteSection.note);
    if (directNote && Object.keys(directNote).length > 0) {
      return {
        note: directNote,
        noteId: asString(directNote.noteId, hintNoteId ?? "unknown"),
      };
    }
  }

  // H5 / mobile SSR structure: state.noteData.data.noteData
  const noteDataWrapper = asRecord(state.noteData);
  const h5Data = asRecord(noteDataWrapper?.data);
  const h5Note = asRecord(h5Data?.noteData) ?? asRecord(state.noteDetail);
  if (h5Note && Object.keys(h5Note).length > 0) {
    return {
      note: h5Note,
      noteId: asString(h5Note.noteId || h5Note.id, hintNoteId ?? "unknown"),
    };
  }

  throw new XhsImportError(
    "PARSE_ERROR",
    "Could not locate note object inside __INITIAL_STATE__.",
    {
      userAction:
        "The post data was not found in the page state. Try re-copying the share link or adding an optional cookie.",
    }
  );
}

function addImageCandidate(candidates: string[], rawUrl: string): void {
  const untouched = ensureHttps(rawUrl.trim());
  if (!untouched) return;
  const cleaned = cleanWatermarkFreeImageUrl(untouched);
  if (cleaned && !candidates.includes(cleaned)) {
    candidates.push(cleaned);
  }
  if (!candidates.includes(untouched)) {
    candidates.push(untouched);
  }
}

function extractImagesAndLivePhotos(
  note: UnknownRecord,
  noteId: string
): { images: MediaItem[]; livePhotoVideos: MediaItem[] } {
  const imageList = asArray(note.imageList);
  const images: MediaItem[] = [];
  const livePhotoVideos: MediaItem[] = [];

  imageList.forEach((rawItem, idx) => {
    const item = asRecord(rawItem);
    if (!item) return;

    const candidates: string[] = [];
    addImageCandidate(candidates, asString(item.urlDefault));
    addImageCandidate(candidates, asString(item.url));

    for (const infoRaw of asArray(item.infoList)) {
      const info = asRecord(infoRaw);
      addImageCandidate(candidates, asString(info?.url));
    }
    addImageCandidate(candidates, asString(item.urlPre));

    if (candidates.length === 0) return;

    const imageId = `${noteId}-img-${idx + 1}`;
    const ext = guessImageExtension(candidates[0]);
    images.push({
      id: imageId,
      type: "image",
      url: candidates[0],
      fallbackUrls: candidates.slice(1),
      filename: `${noteId}-${idx + 1}.${ext}`,
      width: asNumber(item.width),
      height: asNumber(item.height),
    });

    // LivePhoto MP4 extraction
    if (item.livePhoto === true) {
      const streamUrls = extractStreamUrls(asRecord(item.stream));
      if (streamUrls.length > 0) {
        livePhotoVideos.push({
          id: `${noteId}-live-${idx + 1}`,
          type: "livephoto-video",
          url: streamUrls[0],
          fallbackUrls: streamUrls.slice(1),
          filename: `${noteId}-${idx + 1}-live.mp4`,
          pairedImageId: imageId,
        });
      }
    }
  });

  return { images, livePhotoVideos };
}

function guessImageExtension(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes(".png")) return "png";
  if (lower.includes(".webp")) return "webp";
  if (lower.includes(".gif")) return "gif";
  return "jpg";
}

/**
 * Extracts ranked MP4 stream URLs from XHS `stream` objects (`h264`, `h265`, `av1`).
 */
function extractStreamUrls(stream: UnknownRecord | null): string[] {
  if (!stream) return [];

  const scored: Array<{ url: string; score: number }> = [];
  const codecOrder = ["h264", "h265", "av1"];

  for (const codec of codecOrder) {
    const entries = asArray(stream[codec]);
    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry);
      if (!entry) continue;
      const masterUrl = ensureHttps(asString(entry.masterUrl));
      const backupUrls = asArray(entry.backupUrls)
        .map((u) => ensureHttps(asString(u)))
        .filter(Boolean);

      const streamType = asNumber(entry.streamType) ?? 0;
      const bitrate = asNumber(entry.videoBitrate) ?? asNumber(entry.avgBitrate) ?? 0;
      const codecBonus = codec === "h264" ? 1_000_000_000 : 0;
      const score = codecBonus + streamType * 1_000_000 + bitrate;

      if (masterUrl) {
        scored.push({ url: masterUrl, score });
      }
      for (const b of backupUrls) {
        scored.push({ url: b, score: score - 1 });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const unique: string[] = [];
  for (const item of scored) {
    if (!unique.includes(item.url)) {
      unique.push(item.url);
    }
  }
  return unique;
}

/**
 * Extracts video URLs following the priority:
 * `originVideoKey` -> `media.video` / `mediaV2` -> `stream` (`streamType` filtering).
 */
function extractVideos(note: UnknownRecord, noteId: string): MediaItem[] {
  const videoObj = asRecord(note.video);
  if (!videoObj) return [];

  const urls: string[] = [];
  const consumer = asRecord(videoObj.consumer);
  const originVideoKey = asString(consumer?.originVideoKey);
  if (originVideoKey) {
    const cleanKey = originVideoKey.replace(/^\/+/, "");
    urls.push(`https://sns-video-bd.xhscdn.com/${cleanKey}`);
  }

  const media = asRecord(videoObj.media);
  const mediaV2 = asRecord(videoObj.mediaV2);

  for (const candidateStream of [
    asRecord(media?.stream),
    asRecord(mediaV2?.stream),
    asRecord(videoObj.stream),
  ]) {
    for (const u of extractStreamUrls(candidateStream)) {
      if (!urls.includes(u)) {
        urls.push(u);
      }
    }
  }

  const mediaVideo = asRecord(media?.video);
  const directVideoUrl = ensureHttps(asString(mediaVideo?.url));
  if (directVideoUrl && !urls.includes(directVideoUrl)) {
    urls.push(directVideoUrl);
  }

  if (urls.length === 0) return [];

  return [
    {
      id: `${noteId}-video-1`,
      type: "video",
      url: urls[0],
      fallbackUrls: urls.slice(1),
      filename: `${noteId}-video.mp4`,
    },
  ];
}

function extractTags(note: UnknownRecord): string[] {
  const tags: string[] = [];
  for (const rawTag of asArray(note.tagList)) {
    const tagObj = asRecord(rawTag);
    const name = asString(tagObj?.name).trim();
    if (name && !tags.includes(name)) {
      tags.push(name);
    }
  }
  return tags;
}

function parseSingleComment(raw: unknown, fallbackId: string): ParsedComment | null {
  const item = asRecord(raw);
  if (!item) return null;
  const content = asString(item.content).trim();
  if (!content) return null;

  const userInfo = asRecord(item.userInfo) ?? asRecord(item.user_info) ?? asRecord(item.user);
  const author = asString(
    userInfo?.nickname || userInfo?.nickName || userInfo?.nick_name,
    "Unknown"
  );
  const id = asString(item.id, fallbackId);
  const ipLocation = asString(item.ipLocation ?? item.ip_location).trim() || undefined;
  const createdAt = formatTimestamp(item.createTime ?? item.create_time);
  const likeCount =
    (item.likeCount as string | number | undefined) ??
    (item.likedCount as string | number | undefined) ??
    (item.like_count as string | number | undefined) ??
    (item.liked_count as string | number | undefined);

  const replies: ParsedComment[] = [];
  const subList = asArray(item.subComments ?? item.sub_comments);
  subList.forEach((subRaw, idx) => {
    const sub = parseSingleComment(subRaw, `${id}-sub-${idx + 1}`);
    if (sub) replies.push(sub);
  });

  return {
    id,
    author,
    content,
    likeCount,
    ipLocation,
    createdAt,
    replies,
  };
}

function extractComments(
  state: UnknownRecord,
  note: UnknownRecord,
  noteId: string
): ParsedComment[] {
  const rawLists: unknown[][] = [];

  const noteSection = asRecord(state.note);
  const detailMap = asRecord(noteSection?.noteDetailMap);
  const detailEntry = asRecord(detailMap?.[noteId]);
  const detailComments = asRecord(detailEntry?.comments);
  if (detailComments) {
    rawLists.push(asArray(detailComments.list));
  }
  if (detailEntry?.commentList) {
    rawLists.push(asArray(detailEntry.commentList));
  }

  // Some SSR builds store comments in state.note.commentMap[noteId] or state.comment
  const commentMap = asRecord(noteSection?.commentMap);
  const mappedEntry = asRecord(commentMap?.[noteId]);
  if (mappedEntry) {
    rawLists.push(asArray(mappedEntry.list || mappedEntry.comments));
  }
  const topCommentSection = asRecord(state.comment);
  if (topCommentSection) {
    rawLists.push(asArray(topCommentSection.list || topCommentSection.comments));
  }

  const noteComments = asRecord(note.comments);
  if (noteComments) {
    rawLists.push(asArray(noteComments.list));
  } else if (Array.isArray(note.comments)) {
    rawLists.push(note.comments);
  }

  const noteDataWrapper = asRecord(state.noteData);
  const h5Data = asRecord(noteDataWrapper?.data);
  const h5CommentData = asRecord(h5Data?.commentData);
  if (h5CommentData) {
    rawLists.push(asArray(h5CommentData.comments || h5CommentData.list));
  }

  return normalizeCommentLists(rawLists, noteId);
}

/**
 * Parses comments from Xiaohongshu's `/api/sns/web/v2/comment/page` JSON response.
 */
export function parseCommentsApiPayload(
  payload: unknown,
  noteId: string
): ParsedComment[] {
  const root = asRecord(payload);
  if (!root) return [];
  const data = asRecord(root.data) ?? root;
  const list = asArray(data.comments ?? data.list);
  return normalizeCommentLists([list], noteId);
}

function normalizeCommentLists(
  rawLists: unknown[][],
  noteId: string
): ParsedComment[] {
  const comments: ParsedComment[] = [];
  const seenIds = new Set<string>();

  for (const list of rawLists) {
    list.forEach((raw, idx) => {
      const parsed = parseSingleComment(raw, `${noteId}-c-${idx + 1}`);
      if (parsed && !seenIds.has(parsed.id)) {
        seenIds.add(parsed.id);
        comments.push(parsed);
      }
    });
  }

  return comments;
}

function formatTimestamp(msOrSec: unknown): string | undefined {
  const num = asNumber(msOrSec);
  if (!num || num <= 0) return undefined;
  const ms = num < 10_000_000_000 ? num * 1000 : num;
  return new Date(ms).toISOString();
}

/**
 * Parses a Xiaohongshu `__INITIAL_STATE__` object into a normalized `ParsedNote`.
 */
export function parseNoteFromState(
  state: UnknownRecord,
  sourceUrl: string
): ParsedNote {
  const hintId = extractNoteIdFromUrl(sourceUrl);
  const { note, noteId } = locateNoteObject(state, hintId);

  const user = asRecord(note.user);
  const interactInfo = asRecord(note.interactInfo);
  const title = asString(note.title).trim();
  const desc = asString(note.desc).trim();
  const rawType = asString(note.type, "normal");
  const noteType: "normal" | "video" = rawType === "video" ? "video" : "normal";

  const { images, livePhotoVideos } = extractImagesAndLivePhotos(note, noteId);
  const videos = extractVideos(note, noteId);
  const comments = extractComments(state, note, noteId);

  return {
    noteId,
    title: title || `RedNote ${noteId}`,
    desc,
    noteType,
    author: {
      userId: asString(user?.userId || user?.id, ""),
      nickname: asString(user?.nickname || user?.nickName, "Unknown"),
      avatarUrl: ensureHttps(asString(user?.avatar)) || undefined,
    },
    tags: extractTags(note),
    images,
    videos,
    livePhotoVideos,
    comments,
    coverUrl: images[0]?.url,
    sourceUrl,
    canonicalKey: computeCanonicalKey(sourceUrl) || `xhs:${noteId}`,
    publishedAt: formatTimestamp(note.time || note.lastUpdateTime),
    stats: interactInfo
      ? {
          likedCount: interactInfo.likedCount as string | number | undefined,
          collectedCount: interactInfo.collectedCount as string | number | undefined,
          commentCount: interactInfo.commentCount as string | number | undefined,
          shareCount: interactInfo.shareCount as string | number | undefined,
        }
      : undefined,
  };
}
