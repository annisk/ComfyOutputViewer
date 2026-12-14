import { afterEach, describe, expect, it } from 'vitest';
import {
  COMFYUI_URL_STORAGE_KEY,
  buildOpenInComfyUrl,
  defaultComfyUiUrl,
  getComfyUiUrl,
  normalizeComfyUiUrl,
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

  it('builds a ComfyUI link pointing back at the viewer workflow endpoint', () => {
    const link = buildOpenInComfyUrl('http://gpu-box:8188', 'sub dir/a #1.png', 'http://viewer:8008');
    const url = new URL(link);
    expect(url.origin).toBe('http://gpu-box:8188');
    expect(url.searchParams.get('cov_workflow')).toBe(
      'http://viewer:8008/api/images/sub%20dir/a%20%231.png/workflow'
    );
  });
});
