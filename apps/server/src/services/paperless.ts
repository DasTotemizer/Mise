import fs from 'node:fs/promises';
import { AppError } from '../lib/errors.js';

/**
 * Paperless-ngx adapter (checked against https://docs.paperless-ngx.com/api on 29 Nov 2026):
 * upload with a multipart form whose "document" field holds the file; the
 * response is the consumption task's UUID; the tasks endpoint reports the
 * created document's ID; the document's "content" field is its OCR text.
 * No webhooks are documented, so Mise polls.
 */
export interface PaperlessConfig {
  url: string;
  token: string;
}

function base(cfg: PaperlessConfig) {
  return cfg.url.replace(/\/+$/, '');
}

function headers(cfg: PaperlessConfig) {
  return { Authorization: `Token ${cfg.token}`, Accept: 'application/json; version=5' };
}

export async function testConnection(cfg: PaperlessConfig, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetchImpl(`${base(cfg)}/api/documents/?page_size=1`, { headers: headers(cfg), signal: AbortSignal.timeout(8000) });
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Paperless rejected the token' };
    if (!res.ok) return { ok: false, message: `Paperless returned ${res.status}` };
    return { ok: true, message: 'Connected to Paperless-ngx' };
  } catch (e) {
    return { ok: false, message: `Could not reach Paperless: ${(e as Error).message}` };
  }
}

export async function uploadDocument(cfg: PaperlessConfig, filePath: string, mime: string, title: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const buf = await fs.readFile(filePath);
  const form = new FormData();
  const ext = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1] ?? 'jpg';
  form.append('document', new Blob([buf], { type: mime }), `receipt.${ext}`);
  form.append('title', title);
  const res = await fetchImpl(`${base(cfg)}/api/documents/post_document/`, { method: 'POST', headers: headers(cfg), body: form, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new AppError('paperless_upload', `Paperless upload failed (${res.status})`, 502);
  const text = (await res.text()).trim();
  // The task UUID comes back as a JSON string.
  try {
    const v = JSON.parse(text);
    if (typeof v === 'string') return v;
    if (v && typeof v.task_id === 'string') return v.task_id;
  } catch {
    /* plain text */
  }
  return text.replace(/"/g, '');
}

export type TaskState = { state: 'pending' } | { state: 'done'; documentId: string } | { state: 'failed'; error: string };

export async function taskStatus(cfg: PaperlessConfig, taskId: string, fetchImpl: typeof fetch = fetch): Promise<TaskState> {
  const res = await fetchImpl(`${base(cfg)}/api/tasks/?task_id=${encodeURIComponent(taskId)}`, { headers: headers(cfg), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new AppError('paperless_task', `Paperless task check failed (${res.status})`, 502);
  const body = (await res.json()) as unknown;
  const list = Array.isArray(body) ? body : ((body as { results?: unknown[] }).results ?? []);
  const t = list[0] as { status?: string; related_document?: string | number | null; result?: string } | undefined;
  if (!t) return { state: 'pending' };
  const status = String(t.status ?? '').toUpperCase();
  if (status === 'SUCCESS' && t.related_document !== null && t.related_document !== undefined) return { state: 'done', documentId: String(t.related_document) };
  if (status === 'FAILURE' || (status === 'SUCCESS' && !t.related_document)) return { state: 'failed', error: t.result ?? 'Paperless could not process the receipt' };
  return { state: 'pending' };
}

export async function documentContent(cfg: PaperlessConfig, documentId: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(`${base(cfg)}/api/documents/${encodeURIComponent(documentId)}/`, { headers: headers(cfg), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new AppError('paperless_document', `Paperless document fetch failed (${res.status})`, 502);
  const body = (await res.json()) as { content?: string };
  return body.content ?? '';
}

export async function deleteDocument(cfg: PaperlessConfig, documentId: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await fetchImpl(`${base(cfg)}/api/documents/${encodeURIComponent(documentId)}/`, { method: 'DELETE', headers: headers(cfg), signal: AbortSignal.timeout(10000) }).catch(() => undefined);
}
