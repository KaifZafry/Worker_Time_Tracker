import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

/**
 * Local-disk photo storage. File names are generated here (UUID + sniffed extension) so a client can never
 * influence the path. Swap this module for S3/GCS in production without touching callers.
 */
const root = () => path.resolve(env.UPLOAD_DIR, 'incidents');
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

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
  await mkdir(root(), { recursive: true });
  const key = `${randomUUID()}.${kind.ext}`;
  await writeFile(path.join(root(), key), buf, { flag: 'wx' });
  return key;
}

export async function deletePhotos(keys: string[]): Promise<void> {
  await Promise.all(keys.filter((k) => KEY_RE.test(k)).map((k) => unlink(path.join(root(), k)).catch(() => undefined)));
}

export function openPhoto(key: string): ReadStream | null {
  return KEY_RE.test(key) ? createReadStream(path.join(root(), key)) : null;
}
