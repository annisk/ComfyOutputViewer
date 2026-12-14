import { describe, expect, it, vi } from 'vitest';
import { createComfyWorkflowSaver, normalizeWorkflowFolder, workflowFileName } from './comfyWorkflowSave.js';

const UI_WORKFLOW = { nodes: [{ id: 1 }], links: [] };

describe('workflowFileName', () => {
  it('keeps folders in the name and strips unsafe characters', () => {
    expect(workflowFileName('ComfyUI_00001_.png')).toBe('ComfyUI_00001_');
    expect(workflowFileName('2026-01/run 3/clip:1?.mp4')).toBe('2026-01 - run 3 - clip_1_');
    expect(workflowFileName('../..')).toBe('workflow');
  });

  it('normalizes the target folder', () => {
    expect(normalizeWorkflowFolder('')).toBe('from-viewer');
    expect(normalizeWorkflowFolder('/viewer/../exports/')).toBe('viewer/exports');
  });
});

describe('createComfyWorkflowSaver', () => {
  it('posts the UI workflow to the ComfyUI user-data API', async () => {
    const fetchImpl = vi.fn(async () => new Response('"workflows/from-viewer/a.json"', { status: 200 }));
    const save = createComfyWorkflowSaver({
      comfyApiUrl: 'http://comfy:8188/',
      readWorkflow: async () => ({ format: 'ui', name: 'a', workflow: UI_WORKFLOW }),
      fetchImpl
    });

    await expect(save('sub/a.png')).resolves.toEqual({ ok: true, path: 'from-viewer/sub - a.json' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(
      `http://comfy:8188/api/userdata/${encodeURIComponent('workflows/from-viewer/sub - a.json')}?overwrite=true`
    );
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual(UI_WORKFLOW);
  });

  it('rejects files without a full workflow', async () => {
    const fetchImpl = vi.fn();
    const none = createComfyWorkflowSaver({ comfyApiUrl: 'http://comfy:8188', readWorkflow: async () => null, fetchImpl });
    await expect(none('a.png')).rejects.toMatchObject({ status: 404 });

    const apiOnly = createComfyWorkflowSaver({
      comfyApiUrl: 'http://comfy:8188',
      readWorkflow: async () => ({ format: 'api', name: 'a', workflow: { 3: {} } }),
      fetchImpl
    });
    await expect(apiOnly('a.png')).rejects.toMatchObject({ status: 422 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports ComfyUI being unreachable or refusing', async () => {
    const readWorkflow = async () => ({ format: 'ui', name: 'a', workflow: UI_WORKFLOW });
    const down = createComfyWorkflowSaver({
      comfyApiUrl: 'http://comfy:8188',
      readWorkflow,
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      }
    });
    await expect(down('a.png')).rejects.toMatchObject({ status: 502, message: expect.stringContaining('ECONNREFUSED') });

    const refused = createComfyWorkflowSaver({
      comfyApiUrl: 'http://comfy:8188',
      readWorkflow,
      fetchImpl: async () => new Response('nope', { status: 403 })
    });
    await expect(refused('a.png')).rejects.toMatchObject({ status: 502, message: expect.stringContaining('403') });
  });
});
