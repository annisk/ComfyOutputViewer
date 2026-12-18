import express from 'express';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import nodePath from 'node:path';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { registerImageRoutes } from './registerImageRoutes.js';
import { makeGet, makeIterable } from '../test/helpers.js';

function createDeps(overrides = {}) {
  return {
    express,
    DATA_DIR: '/tmp/data',
    SOURCE_DIR: '/tmp/source',
    statements: {
      selectImagePrompt: makeGet(() => null),
      selectJobById: makeGet(() => null),
      selectJobInputs: makeIterable([])
    },
    path: {
      basename: (value) => value.split('/').pop(),
      join: (...parts) => parts.filter(Boolean).join('/'),
      dirname: (value) => value.split('/').slice(0, -1).join('/') || '.'
    },
    fs: {
      rename: vi.fn(),
      stat: vi.fn(),
      writeFile: vi.fn()
    },
    createHash: vi.fn(),
    Transform: class {},
    pipeline: vi.fn(),
    createWriteStream: vi.fn(),
    existsSync: vi.fn(() => false),
    MAX_INPUT_UPLOAD_BYTES: 10 * 1024 * 1024,
    INPUTS_DIR: '/tmp/data/inputs',
    loadMetadata: vi.fn(() => ({ favorites: new Map(), hidden: new Map(), ratings: new Map(), tagsByPath: new Map() })),
    listImages: vi.fn(async () => ({ images: [] })),
    setFavorite: vi.fn(),
    setBulkFavorite: vi.fn(),
    setHidden: vi.fn(),
    setBulkHidden: vi.fn(),
    setRating: vi.fn(),
    normalizeRating: vi.fn((value) => Number(value)),
    setBulkRating: vi.fn(),
    setTagsForPath: vi.fn(),
    normalizeTags: vi.fn((tags) => tags),
    setBulkTags: vi.fn(),
    deleteImageByPath: vi.fn(async () => ({ ok: true, deleted: 1, blacklisted: 1 })),
    deleteImagesByPath: vi.fn(async () => ({ ok: true, deleted: 2, blacklisted: 2 })),
    syncSourceToData: vi.fn(async () => ({ scanned: 1, copied: 1, thumbnails: 1 })),
    buildImageItem: vi.fn(async () => null),
    removeFileIfExists: vi.fn(),
    findExistingInputByHash: vi.fn(async () => null),
    resolveImageExtension: vi.fn(() => ''),
    readImageMetadataForPath: vi.fn(async () => ({ source: null, summary: null })),
    readEmbeddedWorkflowForPath: vi.fn(async () => null),
    saveWorkflowToComfy: vi.fn(async () => ({ ok: true, path: 'from-viewer/a.json' })),
    getThumbnail: vi.fn(async () => null),
    ...overrides
  };
}

describe('registerImageRoutes', () => {
  it('lists images and returns configured directories', async () => {
    const app = express();
    app.use(express.json());
    const deps = createDeps({
      listImages: vi.fn(async () => ({
        images: [{ id: 'a.png' }]
      }))
    });
    registerImageRoutes(app, deps);

    const response = await request(app).get('/api/images');

    expect(response.status).toBe(200);
    expect(response.body.images).toEqual([{ id: 'a.png' }]);
    expect(response.body.sourceDir).toBe('/tmp/source');
    expect(response.body.dataDir).toBe('/tmp/data');
  });

  it('validates and updates favorite state', async () => {
    const app = express();
    app.use(express.json());
    const deps = createDeps();
    registerImageRoutes(app, deps);

    const missing = await request(app).post('/api/favorite').send({});
    expect(missing.status).toBe(400);

    const ok = await request(app).post('/api/favorite').send({ path: 'a.png', value: true });
    expect(ok.status).toBe(200);
    expect(deps.setFavorite).toHaveBeenCalledWith('a.png', true);
  });

  it('normalizes tags before saving', async () => {
    const app = express();
    app.use(express.json());
    const deps = createDeps({
      normalizeTags: vi.fn(() => ['night', 'portrait'])
    });
    registerImageRoutes(app, deps);

    const response = await request(app).post('/api/tags').send({ path: 'x.png', tags: ['night'] });

    expect(response.status).toBe(200);
    expect(deps.normalizeTags).toHaveBeenCalledWith(['night']);
    expect(deps.setTagsForPath).toHaveBeenCalledWith('x.png', ['night', 'portrait']);
    expect(response.body.tags).toEqual(['night', 'portrait']);
  });

  it('returns prompt metadata for an image', async () => {
    const app = express();
    app.use(express.json());
    const deps = createDeps({
      statements: {
        selectImagePrompt: makeGet(() => ({
          image_path: 'img.png',
          job_id: 5,
          prompt_data: JSON.stringify({ foo: 'bar' }),
          created_at: 123
        })),
        selectJobById: makeGet(() => ({ workflow_id: 77 })),
        selectJobInputs: makeIterable([
          { input_id: 1, value: 'x', label: 'Prompt', input_type: 'text', input_key: 'prompt' }
        ])
      }
    });
    registerImageRoutes(app, deps);

    const response = await request(app).get('/api/images/img.png/prompt');

    expect(response.status).toBe(200);
    expect(response.body.workflowId).toBe(77);
    expect(response.body.jobInputs).toHaveLength(1);
    expect(response.body.promptData.foo).toBe('bar');
  });

  it('returns 404 when single image is missing', async () => {
    const app = express();
    app.use(express.json());
    const deps = createDeps({
      buildImageItem: vi.fn(async () => null)
    });
    registerImageRoutes(app, deps);

    const response = await request(app).get('/api/images/missing.png');
    expect(response.status).toBe(404);
  });

  it('rejects input uploads with unsupported content type', async () => {
    const app = express();
    app.use(express.json());
    const deps = createDeps({
      resolveImageExtension: vi.fn(() => '')
    });
    registerImageRoutes(app, deps);

    const response = await request(app)
      .post('/api/inputs/upload')
      .set('x-file-name', 'test.bin')
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('abc'));

    expect(response.status).toBe(400);
    expect(response.text).toContain('Unsupported image type');
  });

  it('returns embedded image metadata and maps missing files to 404', async () => {
    const app = express();
    const readImageMetadataForPath = vi.fn(async (imagePath) => {
      if (imagePath === 'missing.png') {
        const err = new Error('nope');
        err.code = 'ENOENT';
        throw err;
      }
      if (imagePath === '../escape.png') throw new Error('Invalid path');
      return { source: 'comfyui', summary: { positive: ['hello'] } };
    });
    const buildImageItem = vi.fn(async () => ({ id: 'sub/a.png' }));
    registerImageRoutes(app, createDeps({ readImageMetadataForPath, buildImageItem }));

    const ok = await request(app).get(`/api/images/${encodeURIComponent('sub/a.png')}/metadata`);
    expect(ok.status).toBe(200);
    expect(ok.body.summary.positive).toEqual(['hello']);
    expect(readImageMetadataForPath).toHaveBeenCalledWith('sub/a.png');

    const missing = await request(app).get('/api/images/missing.png/metadata');
    expect(missing.status).toBe(404);

    const invalid = await request(app).get(`/api/images/${encodeURIComponent('../escape.png')}/metadata`);
    expect(invalid.status).toBe(400);

    const item = await request(app).get('/api/images/sub%2Fa.png');
    expect(item.status).toBe(200);
    expect(buildImageItem).toHaveBeenCalledWith('sub/a.png', expect.anything());
  });

  it('serves the embedded workflow and 404s when there is none', async () => {
    const app = express();
    const readEmbeddedWorkflowForPath = vi.fn(async (imagePath) => {
      if (imagePath === 'none.png') return null;
      if (imagePath === 'missing.png') {
        const err = new Error('nope');
        err.code = 'ENOENT';
        throw err;
      }
      if (imagePath === '../escape.png') throw new Error('Invalid path');
      return { format: 'ui', name: 'a', workflow: { nodes: [], links: [] } };
    });
    registerImageRoutes(app, createDeps({ readEmbeddedWorkflowForPath }));

    const ok = await request(app).get(`/api/images/${encodeURIComponent('sub/a.png')}/workflow`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ format: 'ui', name: 'a', workflow: { nodes: [], links: [] } });
    expect(readEmbeddedWorkflowForPath).toHaveBeenCalledWith('sub/a.png');

    const none = await request(app).get('/api/images/none.png/workflow');
    expect(none.status).toBe(404);
    expect(none.body.error).toContain('No workflow');

    const missing = await request(app).get('/api/images/missing.png/workflow');
    expect(missing.status).toBe(404);

    const invalid = await request(app).get(`/api/images/${encodeURIComponent('../escape.png')}/workflow`);
    expect(invalid.status).toBe(400);
  });

  it('saves the workflow to ComfyUI and passes through save errors', async () => {
    const app = express();
    const saveWorkflowToComfy = vi.fn(async (imagePath) => {
      if (imagePath === 'api-only.png') {
        const err = new Error('This file only has the API prompt');
        err.status = 422;
        throw err;
      }
      if (imagePath === 'missing.png') {
        const err = new Error('nope');
        err.code = 'ENOENT';
        throw err;
      }
      return { ok: true, path: 'from-viewer/sub - a.json' };
    });
    registerImageRoutes(app, createDeps({ saveWorkflowToComfy }));

    const ok = await request(app).post(`/api/images/${encodeURIComponent('sub/a.png')}/send-to-comfy`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, path: 'from-viewer/sub - a.json' });
    expect(saveWorkflowToComfy).toHaveBeenCalledWith('sub/a.png');

    const apiOnly = await request(app).post('/api/images/api-only.png/send-to-comfy');
    expect(apiOnly.status).toBe(422);
    expect(apiOnly.body.error).toContain('API prompt');

    const missing = await request(app).post('/api/images/missing.png/send-to-comfy');
    expect(missing.status).toBe(404);
  });

  it('builds thumbnails on request and maps failures to status codes', async () => {
    const dir = await fsPromises.mkdtemp(nodePath.join(os.tmpdir(), 'cov-thumb-route-'));
    const thumbFile = nodePath.join(dir, 'a.png.jpg');
    await fsPromises.writeFile(thumbFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const getThumbnail = vi.fn(async (relPath) => {
      if (relPath === 'sub dir/a.png') return thumbFile;
      if (relPath === 'missing.png') {
        const err = new Error('nope');
        err.code = 'ENOENT';
        throw err;
      }
      if (relPath === '../escape.png') throw new Error('Invalid path');
      return null;
    });
    const app = express();
    registerImageRoutes(app, createDeps({ getThumbnail }));

    try {
      const ok = await request(app).get('/images/.thumbs/sub%20dir/a.png.jpg');
      expect(ok.status).toBe(200);
      expect(ok.headers['content-type']).toContain('image/jpeg');
      expect(getThumbnail).toHaveBeenCalledWith('sub dir/a.png');

      expect((await request(app).get('/images/.thumbs/clip.webm.jpg')).status).toBe(404);
      expect((await request(app).get('/images/.thumbs/missing.png.jpg')).status).toBe(404);
      expect((await request(app).get('/images/.thumbs/a.png')).status).toBe(404);
      expect((await request(app).get(`/images/.thumbs/${encodeURIComponent('../escape.png')}.jpg`)).status).toBe(400);
    } finally {
      await fsPromises.rm(dir, { recursive: true, force: true });
    }
  });

  it('lists, syncs and serves the input folder with ?source=input', async () => {
    const dir = await fsPromises.mkdtemp(nodePath.join(os.tmpdir(), 'cov-input-route-'));
    await fsPromises.writeFile(nodePath.join(dir, 'pose.png'), Buffer.from([1, 2, 3]));
    const thumbFile = nodePath.join(dir, 'thumb.jpg');
    await fsPromises.writeFile(thumbFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const inputLibrary = {
      dir,
      listImages: vi.fn(async () => ({ images: [{ id: '@input/pose.png' }] })),
      syncSourceToData: vi.fn(async () => ({ scanned: 1, copied: 0, thumbnails: 0 })),
      getThumbnail: vi.fn(async (relPath) => (relPath === 'pose.png' ? thumbFile : null))
    };
    const deps = createDeps({ inputLibrary });
    const app = express();
    app.use(express.json());
    registerImageRoutes(app, deps);

    try {
      const listed = await request(app).get('/api/images?source=input');
      expect(listed.status).toBe(200);
      expect(listed.body).toMatchObject({ images: [{ id: '@input/pose.png' }], sourceDir: dir });
      expect(inputLibrary.listImages).toHaveBeenCalledWith(dir, expect.any(Object));
      expect(deps.listImages).not.toHaveBeenCalled();

      const outputs = await request(app).get('/api/images');
      expect(outputs.body.sourceDir).toBe('/tmp/source');
      expect(deps.listImages).toHaveBeenCalledTimes(1);

      const synced = await request(app).post('/api/sync?source=input');
      expect(synced.status).toBe(200);
      expect(inputLibrary.syncSourceToData).toHaveBeenCalledTimes(1);
      expect(deps.syncSourceToData).not.toHaveBeenCalled();

      const file = await request(app).get('/input-images/pose.png');
      expect(file.status).toBe(200);

      const thumb = await request(app).get('/input-images/.thumbs/pose.png.jpg');
      expect(thumb.status).toBe(200);
      expect(inputLibrary.getThumbnail).toHaveBeenCalledWith('pose.png');
    } finally {
      await fsPromises.rm(dir, { recursive: true, force: true });
    }
  });

  it('answers 404 for the input folder when none is configured', async () => {
    const app = express();
    registerImageRoutes(app, createDeps());
    expect((await request(app).get('/api/images?source=input')).status).toBe(404);
    expect((await request(app).post('/api/sync?source=input')).status).toBe(404);
  });
});
