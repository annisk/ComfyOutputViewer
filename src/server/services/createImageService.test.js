import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImageService } from './createImageService.js';
import { makeGet, makeRun } from '../test/helpers.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7YxYQAAAAASUVORK5CYII=',
  'base64'
);

async function createTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeImage(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, PNG_1X1);
}

describe('createImageService', () => {
  const tempRoots = [];

  afterEach(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
    tempRoots.length = 0;
  });

  async function makeService({ isHashBlacklisted = () => false, hasBlacklist = false, extractVideoFrame = null, hideVideoPreviews = true, listCacheMs = 0, serviceOptions = {} } = {}) {
    const root = await createTempDir('cov-image-service-');
    tempRoots.push(root);
    const sourceDir = path.join(root, 'source');
    const dataDir = path.join(root, 'data');
    const thumbDir = path.join(dataDir, '.thumbs');
    const inputsDir = path.join(dataDir, 'inputs');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(thumbDir, { recursive: true });
    await fs.mkdir(inputsDir, { recursive: true });

    const addHashToBlacklist = vi.fn();
    const removedRows = new Map();
    const appState = new Map();
    const statements = {
      deleteTagsByPath: makeRun(),
      deleteMeta: makeRun(),
      selectRemovedPaths: { all: vi.fn(() => [...removedRows.values()]) },
      upsertRemovedPath: makeRun((relPath, hash, size, mtimeMs) => {
        removedRows.set(relPath, { path: relPath, size, mtime_ms: mtimeMs });
        return {};
      }),
      hasBlacklist: makeGet(() => (hasBlacklist ? { 1: 1 } : undefined)),
      selectAppState: makeGet((key) => (appState.has(key) ? { value: appState.get(key) } : undefined)),
      upsertAppState: makeRun((key, value) => {
        appState.set(key, value);
        return {};
      })
    };

    const service = createImageService({
      path,
      fs,
      createHash,
      createReadStream,
      existsSync,
      imageExtensions: new Set(['.png', '.jpg', '.jpeg', '.webp']),
      videoExtensions: new Set(['.mp4', '.webm']),
      extractVideoFrame,
      hideVideoPreviews,
      dataDir,
      sourceDir,
      thumbDir,
      inputsDir,
      thumbMax: 128,
      thumbQuality: 75,
      statements,
      addHashToBlacklist,
      isHashBlacklisted,
      listCacheMs,
      ...serviceOptions
    });

    return { root, sourceDir, dataDir, thumbDir, inputsDir, statements, addHashToBlacklist, service };
  }

  it('resolves image extensions from filename and content type', async () => {
    const { service } = await makeService();
    expect(service.resolveImageExtension('test.JPG', '')).toBe('.jpg');
    expect(service.resolveImageExtension('test.bin', 'image/png')).toBe('.png');
    expect(service.resolveImageExtension('test.bin', 'application/octet-stream')).toBe('');
  });

  it('finds existing input files by hash prefix', async () => {
    const { service, inputsDir } = await makeService();
    await writeImage(path.join(inputsDir, 'abc123.png'));
    await writeImage(path.join(inputsDir, 'def456.jpg'));

    await expect(service.findExistingInputByHash('abc123')).resolves.toBe('abc123.png');
    await expect(service.findExistingInputByHash('missing')).resolves.toBeNull();
  });

  it('lists images from the source folder with metadata and thumbnail urls', async () => {
    const { service, sourceDir, thumbDir } = await makeService();
    await writeImage(path.join(sourceDir, 'nested', 'photo.png'));
    await writeImage(path.join(thumbDir, 'nested', 'photo.png.jpg'));

    const metadata = {
      favorites: new Map([['nested/photo.png', true]]),
      hidden: new Map([['nested/photo.png', true]]),
      ratings: new Map([['nested/photo.png', 5]]),
      tagsByPath: new Map([['nested/photo.png', ['portrait']]])
    };
    const result = await service.listImages(sourceDir, metadata);

    expect(result.images).toHaveLength(1);
    expect(result.images[0]).toMatchObject({
      id: 'nested/photo.png',
      url: '/images/nested/photo.png',
      favorite: true,
      hidden: true,
      rating: 5,
      tags: ['portrait']
    });
    expect(result.images[0].thumbUrl).toBe('/images/.thumbs/nested/photo.png.jpg');
  });

  it('prefixes ids and serves under its own URL when indexing a second folder', async () => {
    const { service, sourceDir, dataDir, statements } = await makeService({
      serviceOptions: { idPrefix: '@input/', urlBase: '/input-images', legacyMigration: false }
    });
    await writeImage(path.join(sourceDir, 'masks', 'pose.png'));
    await writeImage(path.join(sourceDir, 'other.png'));
    // A data-dir file with the same relative path must never be touched.
    await writeImage(path.join(dataDir, 'other.png'));
    const metadata = {
      favorites: new Map([['@input/masks/pose.png', true], ['masks/pose.png', true]]),
      hidden: new Map(),
      ratings: new Map([['masks/pose.png', 4]]),
      tagsByPath: new Map([['@input/masks/pose.png', ['pose']]])
    };

    const listed = await service.listImages(sourceDir, metadata);
    const pose = listed.images.find((image) => image.name === 'pose.png');
    expect(pose).toMatchObject({
      id: '@input/masks/pose.png',
      url: '/input-images/masks/pose.png',
      thumbUrl: '/input-images/.thumbs/masks/pose.png.jpg',
      favorite: true,
      rating: 0,
      tags: ['pose']
    });
    await expect(service.buildImageItem('masks/pose.png', metadata)).resolves.toMatchObject({
      id: '@input/masks/pose.png',
      url: '/input-images/masks/pose.png'
    });

    await service.deleteImageByPath('other.png');
    expect(statements.upsertRemovedPath.run).toHaveBeenCalledWith(
      '@input/other.png',
      expect.any(String),
      PNG_1X1.length,
      expect.any(Number),
      expect.any(Number)
    );
    expect(statements.deleteMeta.run).toHaveBeenCalledWith('@input/other.png');
    expect(existsSync(path.join(dataDir, 'other.png'))).toBe(true);
    expect(existsSync(path.join(sourceDir, 'other.png'))).toBe(true);
    const afterRemoval = await service.listImages(sourceDir, metadata);
    expect(afterRemoval.images.map((image) => image.id)).toEqual(['@input/masks/pose.png']);
  });

  it('escapes #, ? and % in file and thumbnail URLs', async () => {
    const { service, sourceDir } = await makeService();
    await writeImage(path.join(sourceDir, 'sub dir', 'take #2?50%.png'));
    const metadata = { favorites: new Map(), hidden: new Map(), ratings: new Map(), tagsByPath: new Map() };

    const { images } = await service.listImages(sourceDir, metadata);

    expect(images[0].id).toBe('sub dir/take #2?50%.png');
    expect(images[0].url).toBe('/images/sub%20dir/take%20%232%3F50%25.png');
    expect(images[0].thumbUrl).toBe('/images/.thumbs/sub%20dir/take%20%232%3F50%25.png.jpg');
  });

  it('removes an image from the library without touching the source file', async () => {
    const { service, sourceDir, thumbDir, statements, addHashToBlacklist } = await makeService();
    const relPath = 'x/sample.png';
    await writeImage(path.join(sourceDir, relPath));
    await writeImage(path.join(thumbDir, `${relPath}.jpg`));
    const emptyMetadata = { favorites: new Map(), hidden: new Map(), ratings: new Map(), tagsByPath: new Map() };

    const result = await service.deleteImageByPath(relPath);

    expect(result).toEqual({ ok: true, deleted: 1, blacklisted: 1 });
    expect(existsSync(path.join(sourceDir, relPath))).toBe(true);
    expect(existsSync(path.join(thumbDir, `${relPath}.jpg`))).toBe(false);
    expect(addHashToBlacklist).toHaveBeenCalledTimes(1);
    expect(statements.upsertRemovedPath.run).toHaveBeenCalledWith(
      relPath,
      expect.any(String),
      PNG_1X1.length,
      expect.any(Number),
      expect.any(Number)
    );
    expect(statements.deleteTagsByPath.run).toHaveBeenCalledWith(relPath);
    expect(statements.deleteMeta.run).toHaveBeenCalledWith(relPath);

    const listed = await service.listImages(sourceDir, emptyMetadata);
    expect(listed.images).toHaveLength(0);
    await expect(service.buildImageItem(relPath, emptyMetadata)).resolves.toBeNull();
  });

  it('shows a removed path again when a different file is written under that name', async () => {
    const { service, sourceDir } = await makeService();
    const relPath = 'again.png';
    await writeImage(path.join(sourceDir, relPath));
    await service.deleteImageByPath(relPath);
    await fs.writeFile(path.join(sourceDir, relPath), Buffer.concat([PNG_1X1, Buffer.from('changed')]));

    const listed = await service.listImages(sourceDir, {
      favorites: new Map(),
      hidden: new Map(),
      ratings: new Map(),
      tagsByPath: new Map()
    });
    expect(listed.images.map((image) => image.id)).toEqual([relPath]);
  });

  it('sync scans the source without copying anything into the data dir', async () => {
    const { service, sourceDir, dataDir } = await makeService();
    await writeImage(path.join(sourceDir, 'a.png'));
    await writeImage(path.join(sourceDir, 'sub', 'b.png'));

    const result = await service.syncSourceToData();

    expect(result.scanned).toBe(2);
    expect(result.copied).toBe(0);
    expect(existsSync(path.join(dataDir, 'a.png'))).toBe(false);
    expect(existsSync(path.join(dataDir, 'sub', 'b.png'))).toBe(false);
  });

  it('hides images blacklisted by older versions once, on first sync', async () => {
    const { service, sourceDir, statements } = await makeService({
      isHashBlacklisted: () => true,
      hasBlacklist: true
    });
    await writeImage(path.join(sourceDir, 'old-deleted.png'));

    await service.syncSourceToData();
    expect(statements.upsertRemovedPath.run).toHaveBeenCalledWith(
      'old-deleted.png',
      expect.any(String),
      PNG_1X1.length,
      expect.any(Number),
      expect.any(Number)
    );
    expect(statements.upsertAppState.run).toHaveBeenCalledWith('legacy_blacklist_migrated', expect.any(String));

    statements.upsertRemovedPath.run.mockClear();
    await service.syncSourceToData();
    expect(statements.upsertRemovedPath.run).not.toHaveBeenCalled();

    const listed = await service.listImages(sourceDir, {
      favorites: new Map(),
      hidden: new Map(),
      ratings: new Map(),
      tagsByPath: new Map()
    });
    expect(listed.images).toHaveLength(0);
  });

  it('lists videos alongside images with a media type', async () => {
    const { service, sourceDir } = await makeService();
    await writeImage(path.join(sourceDir, 'still.png'));
    await fs.writeFile(path.join(sourceDir, 'clip.mp4'), Buffer.from('not really a video'));
    await fs.writeFile(path.join(sourceDir, 'notes.txt'), 'ignored');

    const result = await service.listImages(sourceDir, {
      favorites: new Map(),
      hidden: new Map(),
      ratings: new Map(),
      tagsByPath: new Map()
    });
    const byId = Object.fromEntries(result.images.map((item) => [item.id, item]));
    expect(Object.keys(byId).sort()).toEqual(['clip.mp4', 'still.png']);
    expect(byId['clip.mp4'].mediaType).toBe('video');
    expect(byId['clip.mp4'].url).toBe('/images/clip.mp4');
    expect(byId['still.png'].mediaType).toBe('image');
  });

  it('builds video thumbnails from an extracted frame and survives unreadable videos', async () => {
    const extractVideoFrame = vi.fn(async (filePath) => {
      if (filePath.endsWith('broken.mp4')) throw new Error('ffmpeg could not read a frame');
      return PNG_1X1;
    });
    const { service, sourceDir, thumbDir } = await makeService({ extractVideoFrame });
    await fs.writeFile(path.join(sourceDir, 'good.mp4'), Buffer.from('video bytes'));
    await fs.writeFile(path.join(sourceDir, 'broken.mp4'), Buffer.from('bad bytes'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await service.syncSourceToData();

    expect(result.scanned).toBe(2);
    expect(extractVideoFrame).toHaveBeenCalledTimes(2);
    expect(existsSync(path.join(thumbDir, 'good.mp4.jpg'))).toBe(true);
    expect(existsSync(path.join(thumbDir, 'broken.mp4.jpg'))).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it('skips video thumbnails when no frame extractor is available', async () => {
    const { service, sourceDir, thumbDir } = await makeService();
    await fs.writeFile(path.join(sourceDir, 'clip.webm'), Buffer.from('video bytes'));
    const result = await service.syncSourceToData();
    expect(result.scanned).toBe(1);
    expect(existsSync(path.join(thumbDir, 'clip.webm.jpg'))).toBe(false);
  });

  it('hides VideoHelperSuite preview PNGs that sit next to a video', async () => {
    const emptyMetadata = { favorites: new Map(), hidden: new Map(), ratings: new Map(), tagsByPath: new Map() };
    const extractVideoFrame = vi.fn(async () => PNG_1X1);
    const { service, sourceDir, thumbDir } = await makeService({ extractVideoFrame });
    await fs.writeFile(path.join(sourceDir, 'clip_00001.mp4'), Buffer.from('video'));
    await writeImage(path.join(sourceDir, 'clip_00001.png'));
    await fs.mkdir(path.join(sourceDir, 'anim'), { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'anim', 'clip_00002-audio.webm'), Buffer.from('video'));
    await writeImage(path.join(sourceDir, 'anim', 'clip_00002.png'));
    // Same stem but a different folder, or a different stem: still shown.
    await writeImage(path.join(sourceDir, 'anim', 'clip_00001.png'));
    await writeImage(path.join(sourceDir, 'portrait.png'));

    const listed = await service.listImages(sourceDir, emptyMetadata);
    expect(listed.images.map((item) => item.id).sort()).toEqual([
      'anim/clip_00001.png',
      'anim/clip_00002-audio.webm',
      'clip_00001.mp4',
      'portrait.png'
    ]);
    await expect(service.buildImageItem('clip_00001.png', emptyMetadata)).resolves.toBeNull();
    await expect(service.buildImageItem('anim/clip_00002.png', emptyMetadata)).resolves.toBeNull();
    await expect(service.buildImageItem('portrait.png', emptyMetadata)).resolves.not.toBeNull();

    const result = await service.syncSourceToData();
    expect(result.scanned).toBe(4);
    expect(existsSync(path.join(thumbDir, 'clip_00001.png.jpg'))).toBe(false);
  });

  it('shows preview PNGs when hiding is turned off', async () => {
    const { service, sourceDir } = await makeService({ hideVideoPreviews: false });
    await fs.writeFile(path.join(sourceDir, 'clip_00001.mp4'), Buffer.from('video'));
    await writeImage(path.join(sourceDir, 'clip_00001.png'));
    const listed = await service.listImages(sourceDir, {
      favorites: new Map(),
      hidden: new Map(),
      ratings: new Map(),
      tagsByPath: new Map()
    });
    expect(listed.images).toHaveLength(2);
  });

  const noMetadata = () => ({ favorites: new Map(), hidden: new Map(), ratings: new Map(), tagsByPath: new Map() });

  it('serves the cached file list until it is refreshed', async () => {
    const { service, sourceDir } = await makeService({ listCacheMs: 60_000 });
    await writeImage(path.join(sourceDir, 'a.png'));
    expect((await service.listImages(sourceDir, noMetadata())).images).toHaveLength(1);

    await writeImage(path.join(sourceDir, 'b.png'));
    expect((await service.listImages(sourceDir, noMetadata())).images).toHaveLength(1);

    await service.refreshImageList(sourceDir);
    expect((await service.listImages(sourceDir, noMetadata())).images.map((item) => item.id).sort()).toEqual([
      'a.png',
      'b.png'
    ]);
  });

  it('returns a stale list at once and rescans in the background', async () => {
    const { service, sourceDir } = await makeService({ listCacheMs: 1 });
    await writeImage(path.join(sourceDir, 'a.png'));
    await service.listImages(sourceDir, noMetadata());
    await writeImage(path.join(sourceDir, 'b.png'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Stale: answered from the cache while the rescan starts.
    expect((await service.listImages(sourceDir, noMetadata())).images).toHaveLength(1);
    await service.refreshImageList(sourceDir);
    expect((await service.listImages(sourceDir, noMetadata())).images).toHaveLength(2);
  });

  it('applies removals immediately, even from a cached list', async () => {
    const { service, sourceDir } = await makeService({ listCacheMs: 60_000 });
    await writeImage(path.join(sourceDir, 'a.png'));
    await writeImage(path.join(sourceDir, 'b.png'));
    await service.listImages(sourceDir, noMetadata());

    await service.deleteImageByPath('a.png');
    expect((await service.listImages(sourceDir, noMetadata())).images.map((item) => item.id)).toEqual(['b.png']);
  });

  it('builds thumbnails on first request and only once for concurrent requests', async () => {
    const extractVideoFrame = vi.fn(async () => PNG_1X1);
    const { service, sourceDir, thumbDir } = await makeService({ extractVideoFrame });
    await writeImage(path.join(sourceDir, 'sub', 'a.png'));
    await fs.writeFile(path.join(sourceDir, 'clip.mp4'), Buffer.from('video bytes'));
    await fs.writeFile(path.join(sourceDir, 'notes.txt'), 'x');

    const listed = await service.listImages(sourceDir, noMetadata());
    expect(listed.images.find((item) => item.id === 'sub/a.png').thumbUrl).toBe('/images/.thumbs/sub/a.png.jpg');

    await expect(service.getThumbnail('sub/a.png')).resolves.toBe(path.join(thumbDir, 'sub', 'a.png.jpg'));
    expect(existsSync(path.join(thumbDir, 'sub', 'a.png.jpg'))).toBe(true);

    const [first, second] = await Promise.all([service.getThumbnail('clip.mp4'), service.getThumbnail('clip.mp4')]);
    expect(first).toBe(path.join(thumbDir, 'clip.mp4.jpg'));
    expect(second).toBe(first);
    expect(extractVideoFrame).toHaveBeenCalledTimes(1);

    // Already built: not rebuilt.
    await service.getThumbnail('clip.mp4');
    expect(extractVideoFrame).toHaveBeenCalledTimes(1);

    await expect(service.getThumbnail('notes.txt')).resolves.toBeNull();
    await expect(service.getThumbnail('../escape.png')).rejects.toThrow('Invalid path');
    await expect(service.getThumbnail('missing.png')).rejects.toMatchObject({ code: 'ENOENT' });
    const leftovers = (await fs.readdir(thumbDir)).filter((name) => name.includes('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('startup sync only indexes, leaving thumbnails for first request', async () => {
    const { service, sourceDir, thumbDir } = await makeService({ listCacheMs: 60_000 });
    await writeImage(path.join(sourceDir, 'a.png'));
    await writeImage(path.join(sourceDir, 'nested', 'b.png'));

    const result = await service.syncSourceToData({ thumbnails: false });
    expect(result.scanned).toBe(2);
    expect(existsSync(path.join(thumbDir, 'a.png.jpg'))).toBe(false);
    expect((await service.listImages(sourceDir, noMetadata())).images).toHaveLength(2);
  });
});

