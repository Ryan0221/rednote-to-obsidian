export type MediaType = "image" | "video" | "livephoto-video";

export interface MediaItem {
  id: string;
  type: MediaType;
  url: string;
  fallbackUrls: string[];
  filename: string;
  width?: number;
  height?: number;
  /** For livephoto-video, links back to the parent image index or ID */
  pairedImageId?: string;
}

export interface ParsedAuthor {
  userId: string;
  nickname: string;
  avatarUrl?: string;
}

export interface ParsedStats {
  likedCount?: string | number;
  collectedCount?: string | number;
  commentCount?: string | number;
  shareCount?: string | number;
}

export interface ParsedComment {
  id: string;
  author: string;
  content: string;
  likeCount?: string | number;
  ipLocation?: string;
  createdAt?: string;
  replies: ParsedComment[];
}

export interface ParsedNote {
  noteId: string;
  title: string;
  desc: string;
  noteType: "normal" | "video";
  author: ParsedAuthor;
  tags: string[];
  images: MediaItem[];
  videos: MediaItem[];
  livePhotoVideos: MediaItem[];
  comments?: ParsedComment[];
  coverUrl?: string;
  sourceUrl: string;
  canonicalKey: string;
  publishedAt?: string;
  stats?: ParsedStats;
}

export type XhsErrorCode =
  | "INVALID_INPUT"
  | "APP_SHARE_UA_MISMATCH"
  | "COOKIE_EXPIRED_OR_ANOMALY"
  | "TOKEN_SOURCE_MISMATCH"
  | "RISK_CONTROL_OR_TOKEN_EXPIRED"
  | "LOGIN_REQUIRED"
  | "MEDIA_DELETED_OR_PRIVATE"
  | "PARSE_ERROR"
  | "NETWORK_ERROR"
  | "MOBILE_SIZE_CAP_EXCEEDED"
  | "SIDECAR_ERROR";

export interface FailedMediaRecord {
  notePath: string;
  noteId: string;
  url: string;
  fallbackUrls: string[];
  filename: string;
  mediaType: MediaType;
  error: string;
  timestamp: number;
}

export interface RedNotePluginSettings {
  targetFolder: string;
  filenameTemplate: string;
  downloadImages: boolean;
  downloadVideos: boolean;
  downloadLivePhotos: boolean;
  importComments: boolean;
  displayImagesInRow: boolean;
  imageDisplayWidth: number;
  mediaTimeoutMs: number;
  mediaMaxRetries: number;
  mobileMaxMediaSizeMB: number;
  useSidecarOnDesktop: boolean;
  sidecarUrl: string;
  sidecarToken: string;
  failedMedia: FailedMediaRecord[];
}

export const DEFAULT_SETTINGS: RedNotePluginSettings = {
  targetFolder: "RedNote",
  filenameTemplate: "{{date}}-{{title}}",
  downloadImages: true,
  downloadVideos: true,
  downloadLivePhotos: true,
  importComments: true,
  displayImagesInRow: true,
  imageDisplayWidth: 200,
  mediaTimeoutMs: 30000,
  mediaMaxRetries: 2,
  mobileMaxMediaSizeMB: 25,
  useSidecarOnDesktop: false,
  sidecarUrl: "http://127.0.0.1:5556",
  sidecarToken: "",
  failedMedia: [],
};
