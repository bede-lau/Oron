/** A small, invented data set for rehearsing a hosted restore. Every identity carries the synthetic prefix. */
import { SYNTHETIC_ID_PREFIX } from "./hosted";

export const SYNTHETIC_OWNER = `${SYNTHETIC_ID_PREFIX}owner`;
export const SYNTHETIC_STUDENT = `${SYNTHETIC_ID_PREFIX}student-1`;

export async function seedSyntheticDataset(stores: { db: D1Database; bucket: R2Bucket }, at = 1_700_000_000_000) {
  const { db, bucket } = stores;
  const capture = `captures/${SYNTHETIC_OWNER}/synthetic-source/r1/${at}-synthetic.txt`;
  const attachment = `chat-attachments/${encodeURIComponent(SYNTHETIC_STUDENT)}/synthetic-conversation/synthetic-file`;
  await bucket.put(capture, "Synthetic capture text for a restore rehearsal.", { httpMetadata: { contentType: "text/plain; charset=utf-8" } });
  await bucket.put(attachment, new Uint8Array([83, 89, 78, 84, 72, 0, 255]), { httpMetadata: { contentType: "application/octet-stream" } });
  const record = (id: string, owner: string, kind: string, data: unknown, offset: number) =>
    db.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)").bind(id, owner, kind, JSON.stringify(data), at + offset, at + offset);
  await db.batch([
    db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").bind(SYNTHETIC_OWNER, at),
    record("synthetic-source", SYNTHETIC_OWNER, "source", { title: "Synthetic source", revision: 1, captureKey: capture }, 1),
    ...Array.from({ length: 12 }, (_unused, index) => record(`synthetic-note-${String(index).padStart(2, "0")}`, index % 3 ? SYNTHETIC_OWNER : SYNTHETIC_STUDENT, "note", { text: `Synthetic note ${index}` }, 2 + index)),
    record("synthetic-attachment", SYNTHETIC_STUDENT, "attachment", { name: "synthetic.bin", objectKey: attachment }, 20),
  ]);
}
