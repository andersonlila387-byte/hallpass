// Pictures live in the server's file storage. A question or answer holds a short reference like "file:<id>".
// An <img> tag cannot send a sign-in header, so pictures are fetched with credentials and shown from a blob address.
import { ApiError, apiBase } from './api';

export const isRef = (v: string) => v.startsWith('file:');

/** Scales a photo down on the phone before it is sent, so uploads stay small on a poor network. */
export async function shrinkToBlob(file: File, longest = 1100, quality = 0.72): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('unreadable'))), 'image/jpeg', quality));
}

async function put(path: string, blob: Blob, headers: Record<string, string> = {}): Promise<{ id: string; ref: string }> {
  let res: Response;
  try { res = await fetch(apiBase + path, { method: 'PUT', credentials: 'include', headers: { 'content-type': blob.type || 'image/jpeg', ...headers }, body: blob }); }
  catch { throw new ApiError(0, 'offline', 'Cannot reach the HallPass server. Check your connection and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = data?.error ?? {}; throw new ApiError(res.status, e.code ?? 'error', e.message ?? 'The picture could not be saved.'); }
  return data;
}

/** A lecturer's question picture. Returns the reference to store in the question. */
export const uploadQuestionImage = (blob: Blob) => put('/v1/images', blob).then((r) => r.ref);
/** A student's photo answer. The server also sets the answer to the returned reference. */
export const uploadPhotoAnswer = (token: string, questionId: string, blob: Blob) => put(`/v1/attempt/photos/${questionId}`, blob, { 'x-attempt-token': token }).then((r) => r.ref);

const cache = new Map<string, Promise<string>>();
/** Shows a picture in an <img>. `token` is the student's attempt token; leave it out for the signed-in lecturer. */
export async function showPicture(img: HTMLImageElement, src: string, token = ''): Promise<void> {
  if (!src) { img.removeAttribute('src'); return; }
  if (!isRef(src)) { img.src = src; return; } // an old inline picture or an ordinary address
  const id = src.slice(5);
  const key = `${token ? 's' : 'l'}:${id}`;
  let url = cache.get(key);
  if (!url) {
    url = fetch(`${apiBase}${token ? '/v1/attempt/files/' : '/v1/files/'}${id}`, { credentials: 'include', headers: token ? { 'x-attempt-token': token } : {} })
      .then(async (r) => { if (!r.ok) throw new Error('missing'); return URL.createObjectURL(await r.blob()); });
    cache.set(key, url);
    url.catch(() => cache.delete(key));
  }
  try { img.src = await url; img.alt ||= 'Picture'; } catch { img.removeAttribute('src'); img.alt = 'This picture could not be loaded.'; }
}
