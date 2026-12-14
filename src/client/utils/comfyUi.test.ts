import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMFYUI_URL_STORAGE_KEY,
  defaultComfyUiUrl,
  getComfyUiUrl,
  normalizeComfyUiUrl,
  sendWorkflowToComfy,
  setComfyUiUrl
} from './comfyUi';

describe('comfyUi utils', () => {
  afterEach(() => {
    window.localStorage.removeItem(COMFYUI_URL_STORAGE_KEY);
  });

  it('normalizes typed URLs', () => {
    expect(normalizeComfyUiUrl('192.168.1.5:8188')).toBe('http://192.168.1.5:8188');
    expect(normalizeComfyUiUrl(' https://comfy.example.com/ ')).toBe('https://comfy.example.com');
    expect(normalizeComfyUiUrl('http://host:8188/comfy/')).toBe('http://host:8188/comfy');
    expect(normalizeComfyUiUrl('')).toBeNull();
    expect(normalizeComfyUiUrl('ftp://host')).toBeNull();
  });

  it('defaults to port 8188 on the host the viewer is opened from', () => {
    expect(defaultComfyUiUrl({ protocol: 'http:', hostname: 'nas.local' })).toBe('http://nas.local:8188');
    expect(defaultComfyUiUrl({ protocol: 'https:', hostname: '::1' })).toBe('https://[::1]:8188');
  });

  it('stores the setting and falls back to the default when cleared', () => {
    setComfyUiUrl('http://gpu-box:8188');
    expect(getComfyUiUrl()).toBe('http://gpu-box:8188');
    setComfyUiUrl(null);
    expect(getComfyUiUrl()).toBe(defaultComfyUiUrl());
  });

  it('posts to the viewer and surfaces server errors', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, path: 'from-viewer/a.json' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'No workflow is embedded in this file.' }), { status: 404 }));

    await expect(sendWorkflowToComfy('sub dir/a.png')).resolves.toEqual({ path: 'from-viewer/a.json' });
    expect(fetchSpy).toHaveBeenCalledWith('/api/images/sub%20dir/a.png/send-to-comfy', { method: 'POST' });
    await expect(sendWorkflowToComfy('b.png')).rejects.toThrow('No workflow is embedded in this file.');

    fetchSpy.mockRestore();
  });
});
