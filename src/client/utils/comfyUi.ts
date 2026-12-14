import { useEffect, useState } from 'react';
import { encodeImagePath } from './images';

// Where the browser reaches ComfyUI, for "Open in ComfyUI". Stored per browser,
// since the address that works depends on where you're browsing from.
export const COMFYUI_URL_STORAGE_KEY = 'cov_comfyui_url';
const CHANGE_EVENT = 'cov-comfyui-url-change';

export function defaultComfyUiUrl(location: Pick<Location, 'protocol' | 'hostname'> = window.location) {
  const protocol = location.protocol === 'https:' ? 'https:' : 'http:';
  const host = location.hostname.includes(':') ? `[${location.hostname}]` : location.hostname;
  return `${protocol}//${host || 'localhost'}:8188`;
}

// Accepts "host:8188", "http://host:8188/", etc. Returns null when unusable.
export function normalizeComfyUiUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function getComfyUiUrl(): string {
  try {
    const stored = window.localStorage.getItem(COMFYUI_URL_STORAGE_KEY);
    const normalized = stored ? normalizeComfyUiUrl(stored) : null;
    if (normalized) return normalized;
  } catch {
    // localStorage unavailable
  }
  return defaultComfyUiUrl();
}

export function setComfyUiUrl(value: string | null) {
  try {
    if (value) window.localStorage.setItem(COMFYUI_URL_STORAGE_KEY, value);
    else window.localStorage.removeItem(COMFYUI_URL_STORAGE_KEY);
  } catch {
    // Ignore write failures (private mode, quota, etc.)
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

// Current ComfyUI URL, kept in sync across components and tabs.
export function useComfyUiUrl() {
  const [url, setUrl] = useState(getComfyUiUrl);
  useEffect(() => {
    const refresh = () => setUrl(getComfyUiUrl());
    window.addEventListener(CHANGE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(CHANGE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return url;
}

// Asks the viewer's server to save this file's embedded workflow into
// ComfyUI's saved workflows. Resolves with the path shown in ComfyUI's
// Workflows sidebar, e.g. "from-viewer/ComfyUI_00001_.json".
export async function sendWorkflowToComfy(imageId: string): Promise<{ path: string }> {
  const response = await fetch(`/api/images/${encodeImagePath(imageId)}/send-to-comfy`, { method: 'POST' });
  const body = (await response.json().catch(() => null)) as { path?: string; error?: string } | null;
  if (!response.ok || !body?.path) {
    throw new Error(body?.error || `Saving to ComfyUI failed (${response.status}).`);
  }
  return { path: body.path };
}
