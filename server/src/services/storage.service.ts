import { createReadStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { env } from '../config/env.js';
import { IncidentPhoto } from '../models/IncidentPhoto.js';

/**
 * New photos live in MongoDB, independent of the API host's filesystem permissions and lifecycle.
 * Legacy UUID keys still read from UPLOAD_DIR; storage keys are never client-supplied.
 */
const root = () => path.resolve(env.UPLOAD_DIR, 'incidents');
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;
const MONGO_KEY_RE = /^mongo:([0-9a-f]{24})$/;

export interface ImageKind { ext: 'jpg' | 'png' | 'webp'; contentType: string }

/** Identifies the image type from its magic bytes. The client-declared MIME type is never trusted. */
export function sniffImage(buf: Buffer): ImageKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', contentType: 'image/jpeg' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', contentType: 'image/png' };
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

export async function savePhoto(buf: Buffer, kind: ImageKind): Promise<string> {
  const photo = await IncidentPhoto.create({ data: buf, contentType: kind.contentType });
  return `mongo:${photo.id}`;
}

export async function deletePhotos(keys: string[]): Promise<void> {
  const ids = keys.flatMap((key) => {
    const match = MONGO_KEY_RE.exec(key);
    return match ? [match[1]!] : [];
  });
  await Promise.all([
    ...(ids.length ? [IncidentPhoto.deleteMany({ _id: { $in: ids } }).exec()] : []),
    ...keys.filter((k) => KEY_RE.test(k)).map((k) => unlink(path.join(root(), k)).catch(() => undefined)),
  ]);
}

export async function openPhoto(key: string): Promise<Readable | null> {
  const match = MONGO_KEY_RE.exec(key);
  if (match) {
    const photo = await IncidentPhoto.findById(match[1]).select('+data');
    return photo ? Readable.from([photo.data]) : null;
  }
  return KEY_RE.test(key) ? createReadStream(path.join(root(), key)) : null;
}
