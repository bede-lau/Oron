/** Shared, browser-safe attachment contract for chat messages. */
export type ChatAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
};

export const MAX_CHAT_ATTACHMENTS = 5;
export const MAX_CHAT_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const MAX_CHAT_ATTACHMENT_TOTAL_BYTES = 6 * 1024 * 1024;
export const MAX_CHAT_HISTORY_ATTACHMENTS = 2;
export const MAX_CHAT_HISTORY_ATTACHMENT_BYTES = 4 * 1024 * 1024;

export const CHAT_ATTACHMENT_MIME_TYPES = [
  "image/jpeg", "image/png", "image/webp", "image/gif",
  "application/pdf", "text/plain", "text/markdown", "text/csv", "application/json",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
] as const;

const EXTENSION_TYPES: Record<string, (typeof CHAT_ATTACHMENT_MIME_TYPES)[number]> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", json: "application/json",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
};
export const CHAT_ATTACHMENT_ACCEPT = [...CHAT_ATTACHMENT_MIME_TYPES, ...Object.keys(EXTENSION_TYPES).map(extension => `.${extension}`)].join(",");
export const isChatImage = (mimeType: string) => mimeType.startsWith("image/");

/** Returns a safe canonical media type for browser drag/drop, paste, and file-picker uploads. */
export function chatAttachmentMimeType(name: string, type: string): (typeof CHAT_ATTACHMENT_MIME_TYPES)[number] | null {
  const declared = type.trim().toLowerCase();
  const extension = name.trim().toLowerCase().split(".").pop() || "";
  const byExtension = EXTENSION_TYPES[extension] || null;
  if ((CHAT_ATTACHMENT_MIME_TYPES as readonly string[]).includes(declared)) {
    return byExtension && byExtension !== declared ? null : declared as (typeof CHAT_ATTACHMENT_MIME_TYPES)[number];
  }
  return byExtension;
}

type UploadLike = { name: string; type: string; size: number };

export function validateChatAttachments(files: readonly UploadLike[]) {
  if (files.length > MAX_CHAT_ATTACHMENTS) throw new TypeError(`Add up to ${MAX_CHAT_ATTACHMENTS} files at a time.`);
  let total = 0;
  for (const file of files) {
    if (!file.name || file.name.length > 180) throw new TypeError("Each file needs a shorter name.");
    if (!chatAttachmentMimeType(file.name, file.type)) throw new TypeError("Use an image, PDF, text, CSV, JSON, Word, Excel, or PowerPoint file.");
    if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new TypeError("Empty files cannot be added.");
    if (file.size > MAX_CHAT_ATTACHMENT_BYTES) throw new TypeError(`Each file must be ${MAX_CHAT_ATTACHMENT_BYTES / 1024 / 1024} MB or smaller.`);
    total += file.size;
  }
  if (total > MAX_CHAT_ATTACHMENT_TOTAL_BYTES) throw new TypeError(`Attachments together must be ${MAX_CHAT_ATTACHMENT_TOTAL_BYTES / 1024 / 1024} MB or smaller.`);
  return total;
}

const startsWith = (bytes: Uint8Array, signature: number[]) => signature.every((value, index) => bytes[index] === value);

/** Reject a file whose bytes disagree with its declared supported image/document type. */
export function validateChatAttachmentBytes(mimeType: string, bytes: Uint8Array) {
  let valid = true;
  if (mimeType === "image/jpeg") valid = startsWith(bytes, [0xff, 0xd8, 0xff]);
  else if (mimeType === "image/png") valid = startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  else if (mimeType === "image/gif") valid = startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
  else if (mimeType === "image/webp") valid = startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50]);
  else if (mimeType === "application/pdf") valid = startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
  else if (mimeType.includes("openxmlformats-officedocument")) valid = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]) || startsWith(bytes, [0x50, 0x4b, 0x07, 0x08]);
  else if (["application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint"].includes(mimeType)) valid = startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  if (!valid) throw new TypeError("This file does not match its selected format.");
}
