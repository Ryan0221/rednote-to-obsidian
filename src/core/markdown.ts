import { ParsedComment, ParsedNote } from "./types";

/**
 * Sanitizes a string for safe use as an Obsidian / OS filename.
 */
export function sanitizeFilename(name: string, maxLength = 80): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|#^\[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return "untitled";
  }
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

/**
 * Renders the note filename (without `.md`) from a template such as `{{date}}-{{title}}`.
 */
export function renderNoteFilename(
  template: string,
  note: ParsedNote,
  now = new Date()
): string {
  const dateStr = (note.publishedAt ? note.publishedAt : now.toISOString()).slice(
    0,
    10
  );
  const safeTitle = sanitizeFilename(note.title, 70);
  const safeAuthor = sanitizeFilename(note.author.nickname, 30);

  const rendered = template
    .replace(/\{\{date\}\}/g, dateStr)
    .replace(/\{\{title\}\}/g, safeTitle)
    .replace(/\{\{author\}\}/g, safeAuthor)
    .replace(/\{\{id\}\}/g, sanitizeFilename(note.noteId, 40));

  return sanitizeFilename(rendered, 100);
}

export interface EmbeddedMediaRef {
  id: string;
  vaultPath?: string;
  remoteUrl: string;
  type: "image" | "video" | "livephoto-video";
  pairedImageId?: string;
  failed?: boolean;
}

export interface MarkdownRenderOptions {
  displayImagesInRow?: boolean;
  imageDisplayWidth?: number;
  importComments?: boolean;
}

function formatImageEmbed(vaultPath: string, width?: number): string {
  if (width && width > 0) {
    return `![[${vaultPath}|${Math.round(width)}]]`;
  }
  return `![[${vaultPath}]]`;
}

function formatCommentLine(comment: ParsedComment, indent = ""): string[] {
  const out: string[] = [];
  const metaParts: string[] = [];
  if (comment.ipLocation) metaParts.push(comment.ipLocation);
  if (comment.likeCount !== undefined && comment.likeCount !== "") {
    metaParts.push(`${comment.likeCount} likes`);
  }
  const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join(", ")})` : "";
  out.push(`${indent}- **${comment.author}**${metaSuffix}: ${comment.content}`);
  for (const reply of comment.replies) {
    out.push(...formatCommentLine(reply, `${indent}  `));
  }
  return out;
}

/**
 * Builds the markdown body using native Obsidian `![[...]]` embeds.
 * Frontmatter is intentionally omitted here because it is written atomically
 * via `FileManager.processFrontMatter()`.
 */
export function buildNoteMarkdownBody(
  note: ParsedNote,
  mediaRefs: EmbeddedMediaRef[],
  options: MarkdownRenderOptions = {}
): string {
  const displayImagesInRow = options.displayImagesInRow ?? true;
  const imageWidth = options.imageDisplayWidth ?? 200;
  const importComments = options.importComments ?? true;

  const lines: string[] = [];

  lines.push(`# ${note.title}`);
  lines.push("");

  if (note.desc) {
    lines.push(note.desc);
    lines.push("");
  }

  const videoRefs = mediaRefs.filter((m) => m.type === "video");
  const imageRefs = mediaRefs.filter((m) => m.type === "image");
  const liveRefsByImageId = new Map<string, EmbeddedMediaRef>();
  for (const live of mediaRefs.filter((m) => m.type === "livephoto-video")) {
    if (live.pairedImageId) {
      liveRefsByImageId.set(live.pairedImageId, live);
    }
  }

  if (videoRefs.length > 0 || imageRefs.length > 0) {
    lines.push("## Media");
    lines.push("");

    for (const vid of videoRefs) {
      if (vid.vaultPath) {
        lines.push(`![[${vid.vaultPath}]]`);
      } else {
        lines.push(`<!-- Failed video download: ${vid.remoteUrl} -->`);
        lines.push(`[Video link (download pending)](${vid.remoteUrl})`);
      }
      lines.push("");
    }

    if (displayImagesInRow && imageRefs.length > 1) {
      const rowEmbeds: string[] = [];
      const rowLiveEmbeds: string[] = [];

      for (const img of imageRefs) {
        if (img.vaultPath) {
          rowEmbeds.push(formatImageEmbed(img.vaultPath, imageWidth));
        } else {
          rowEmbeds.push(`![Image](${img.remoteUrl})`);
        }

        const pairedLive = liveRefsByImageId.get(img.id);
        if (pairedLive) {
          if (pairedLive.vaultPath) {
            rowLiveEmbeds.push(`![[${pairedLive.vaultPath}]]`);
          } else {
            rowLiveEmbeds.push(
              `<!-- Failed LivePhoto video: ${pairedLive.remoteUrl} -->`
            );
          }
        }
      }

      lines.push(rowEmbeds.join(" "));
      if (rowLiveEmbeds.length > 0) {
        lines.push("");
        lines.push(...rowLiveEmbeds);
      }
      lines.push("");
    } else {
      for (const img of imageRefs) {
        if (img.vaultPath) {
          lines.push(formatImageEmbed(img.vaultPath, imageWidth));
        } else {
          lines.push(`<!-- Failed image download: ${img.remoteUrl} -->`);
          lines.push(`![Image](${img.remoteUrl})`);
        }

        const pairedLive = liveRefsByImageId.get(img.id);
        if (pairedLive) {
          if (pairedLive.vaultPath) {
            lines.push(`![[${pairedLive.vaultPath}]]`);
          } else {
            lines.push(`<!-- Failed LivePhoto video: ${pairedLive.remoteUrl} -->`);
          }
        }
        lines.push("");
      }
    }
  }

  if (note.tags.length > 0) {
    lines.push(
      note.tags.map((t) => `#${t.replace(/\s+/g, "_")}`).join(" ")
    );
    lines.push("");
  }

  if (importComments && note.comments && note.comments.length > 0) {
    lines.push("### Comment");
    lines.push("");
    for (const comment of note.comments) {
      lines.push(...formatCommentLine(comment));
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

/**
 * Populates structured frontmatter fields for `FileManager.processFrontMatter`.
 */
export function applyNoteFrontmatter(
  frontmatter: Record<string, unknown>,
  note: ParsedNote,
  importedAtIso: string
): void {
  frontmatter.title = note.title;
  frontmatter.source = note.sourceUrl;
  frontmatter.note_id = note.noteId;
  frontmatter.canonical_key = note.canonicalKey;
  frontmatter.author = note.author.nickname;
  if (note.author.userId) {
    frontmatter.author_id = note.author.userId;
  }
  frontmatter.note_type = note.noteType;
  if (note.publishedAt) {
    frontmatter.published = note.publishedAt;
  }
  frontmatter.imported = importedAtIso;
  if (note.tags.length > 0) {
    frontmatter.tags = note.tags;
  }
}
