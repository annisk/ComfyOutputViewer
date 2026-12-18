export function createImageService({
  path,
  fs,
  createHash,
  createReadStream,
  existsSync,
  imageExtensions,
  videoExtensions = new Set(),
  extractVideoFrame = null,
  hideVideoPreviews = true,
  dataDir,
  sourceDir,
  thumbDir,
  inputsDir,
  thumbMax,
  thumbQuality,
  statements,
  addHashToBlacklist,
  isHashBlacklisted,
  // How long a scanned file list is served before a background rescan starts.
  // 0 or less rescans on every request (used by tests).
  listCacheMs = 10000,
  thumbConcurrency = 4,
  statConcurrency = 32,
  // A service can index a second folder (ComfyUI's input folder) next to the
  // output folder. Its items get ids with this prefix, so favorites, tags and
  // removals stored by id never collide with output paths.
  idPrefix = '',
  // URL prefix the folder's files (and `/.thumbs/`) are served under.
  urlBase = '/images',
  // Only the output folder has data from older versions to migrate/clean up.
  legacyMigration = true
}) {
  const toId = (relPath) => `${idPrefix}${relPath}`;
  // Encodes each path segment, so names with `#`, `?` or `%` still form valid URLs.
  const encodePath = (relPath) => relPath.split('/').map(encodeURIComponent).join('/');
  const fileUrl = (relPath) => `${urlBase}/${encodePath(relPath)}`;
  let sharpModule;

  async function ensureDir(dirPath) {
    await fs.mkdir(dirPath, { recursive: true });
  }

  function isImageFile(fileName) {
    const ext = path.extname(fileName).toLowerCase();
    return imageExtensions.has(ext);
  }

  function isVideoFile(fileName) {
    const ext = path.extname(fileName).toLowerCase();
    return videoExtensions.has(ext);
  }

  // Anything shown in the library: images and videos.
  function isMediaFile(fileName) {
    return isImageFile(fileName) || isVideoFile(fileName);
  }

  function getMediaType(fileName) {
    return isVideoFile(fileName) ? 'video' : 'image';
  }

  // VideoHelperSuite saves a PNG preview (prompt + workflow) next to each video
  // with the same name, e.g. clip_00001.png beside clip_00001.mp4 (and
  // clip_00001-audio.mp4 when audio is added). Those PNGs are hidden.
  function stemOf(fileName) {
    return path.basename(fileName, path.extname(fileName));
  }

  function collectVideoStems(fileNames) {
    const stems = new Set();
    if (!hideVideoPreviews) return stems;
    for (const name of fileNames) {
      if (!isVideoFile(name)) continue;
      const stem = stemOf(name);
      stems.add(stem);
      if (stem.endsWith('-audio')) stems.add(stem.slice(0, -'-audio'.length));
    }
    return stems;
  }

  function isVideoPreview(fileName, videoStems) {
    return path.extname(fileName).toLowerCase() === '.png' && videoStems.has(stemOf(fileName));
  }

  function hasSiblingVideo(fullPath) {
    if (!hideVideoPreviews || path.extname(fullPath).toLowerCase() !== '.png') return false;
    const base = path.join(path.dirname(fullPath), stemOf(fullPath));
    for (const ext of videoExtensions) {
      if (existsSync(`${base}${ext}`) || existsSync(`${base}-audio${ext}`)) return true;
    }
    return false;
  }

  function resolveImageExtension(originalName, contentType) {
    const ext = path.extname(originalName || '').toLowerCase();
    if (imageExtensions.has(ext)) return ext;
    const type = (contentType || '').split(';')[0].trim().toLowerCase();
    switch (type) {
      case 'image/jpeg':
      case 'image/jpg':
        return '.jpg';
      case 'image/png':
        return '.png';
      case 'image/webp':
        return '.webp';
      case 'image/gif':
        return '.gif';
      case 'image/bmp':
        return '.bmp';
      case 'image/tiff':
        return '.tiff';
      case 'image/svg+xml':
        return '.svg';
      default:
        return '';
    }
  }

  async function findExistingInputByHash(hash) {
    try {
      const entries = await fs.readdir(inputsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!entry.name.startsWith(`${hash}.`)) continue;
        if (!isImageFile(entry.name)) continue;
        return entry.name;
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
    return null;
  }

  // The source (ComfyUI output) folder is read-only: images removed in the app
  // are recorded here and filtered out instead of being deleted from disk.
  function loadRemovedPaths() {
    const removed = new Map();
    const rows = statements.selectRemovedPaths?.all?.() ?? [];
    for (const row of rows) {
      removed.set(row.path, row);
    }
    return removed;
  }

  function isRemovedPath(removed, relPath, stats) {
    const entry = removed.get(relPath);
    if (!entry) return false;
    // A different file written later under the same name is shown again.
    if (entry.size === null || entry.size === undefined || entry.mtime_ms === null || entry.mtime_ms === undefined) {
      return true;
    }
    return entry.size === stats.size && Math.abs(entry.mtime_ms - stats.mtimeMs) < 1;
  }

  // Runs `worker` over `items` with at most `limit` in flight. Keeps the
  // per-file stat calls of a scan from running one at a time, which is slow on
  // network and WSL-mounted folders.
  async function mapLimit(items, limit, worker) {
    const results = new Array(items.length);
    let next = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await worker(items[index], index);
      }
    });
    await Promise.all(runners);
    return results;
  }

  function createdMsOf(stats) {
    return Number.isFinite(stats.birthtimeMs) && stats.birthtimeMs > 0
      ? stats.birthtimeMs
      : Number.isFinite(stats.ctimeMs) && stats.ctimeMs > 0
        ? stats.ctimeMs
        : stats.mtimeMs;
  }

  // Walks the source folder and returns one record per media file (no
  // favorites/tags; those are merged in per request).
  async function scanSourceFiles(root) {
    const files = [];
    async function scanDir(currentDir, relDir) {
      const entries = await fs.readdir(currentDir, { withFileTypes: true });
      const videoStems = collectVideoStems(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
      const media = [];
      const subdirs = [];
      for (const entry of entries) {
        if (entry.name === '.comfy_viewer.json' || entry.name === '.comfy_viewer.sqlite') continue;
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (entry.name !== '.thumbs') subdirs.push({ dir: path.join(currentDir, entry.name), relPath });
        } else if (entry.isFile() && isMediaFile(entry.name) && !isVideoPreview(entry.name, videoStems)) {
          media.push({ fullPath: path.join(currentDir, entry.name), relPath, name: entry.name });
        }
      }
      const records = await mapLimit(media, statConcurrency, async (item) => {
        try {
          const stats = await fs.stat(item.fullPath);
          return {
            relPath: item.relPath,
            name: item.name,
            mediaType: getMediaType(item.name),
            createdMs: createdMsOf(stats),
            mtimeMs: stats.mtimeMs,
            size: stats.size
          };
        } catch {
          return null; // deleted mid-scan
        }
      });
      for (const record of records) {
        if (record) files.push(record);
      }
      for (const subdir of subdirs) {
        await scanDir(subdir.dir, subdir.relPath);
      }
    }
    await scanDir(root, '');
    return files;
  }

  // Scanned file list, cached per root. A stale list is still served at once
  // while a rescan runs in the background (stale-while-revalidate), so only
  // the very first load waits for a full scan.
  const listCache = new Map();

  function startScan(root) {
    const entry = listCache.get(root) ?? { files: null, scannedAt: 0, scanning: null };
    listCache.set(root, entry);
    if (!entry.scanning) {
      entry.scanning = scanSourceFiles(root)
        .then((files) => {
          entry.files = files;
          entry.scannedAt = Date.now();
          return files;
        })
        .finally(() => {
          entry.scanning = null;
        });
    }
    return entry.scanning;
  }

  async function getSourceFiles(root) {
    const entry = listCache.get(root);
    if (listCacheMs <= 0 || !entry?.files) {
      return startScan(root);
    }
    if (Date.now() - entry.scannedAt > listCacheMs && !entry.scanning) {
      startScan(root).catch((err) => {
        console.warn('Background rescan of the output folder failed:', err instanceof Error ? err.message : err);
      });
    }
    return entry.files;
  }

  // Marks the cached list stale and rescans now (in the background unless awaited).
  function refreshImageList(root = sourceDir) {
    if (!existsSync(root)) return Promise.resolve([]);
    const entry = listCache.get(root);
    if (entry) entry.scannedAt = 0;
    return startScan(root);
  }

  async function listImages(root, metadata) {
    if (!existsSync(root)) {
      return { images: [] };
    }
    const files = await getSourceFiles(root);
    const removed = loadRemovedPaths();
    const images = [];
    for (const file of files) {
      const relPath = file.relPath;
      const id = toId(relPath);
      if (isRemovedPath(removed, id, file)) continue;
      images.push({
        id,
        name: file.name,
        mediaType: file.mediaType,
        url: fileUrl(relPath),
        thumbUrl: getThumbUrl(relPath),
        favorite: metadata.favorites.has(id),
        hidden: metadata.hidden.has(id),
        rating: metadata.ratings.get(id) ?? 0,
        tags: metadata.tagsByPath.get(id) || [],
        createdMs: file.createdMs,
        mtimeMs: file.mtimeMs,
        size: file.size
      });
    }
    return { images };
  }

  // Thumbnails are built on first request (see getThumbnail), so every item
  // gets a URL unless sharp turned out to be unavailable.
  function getThumbUrl(relPath) {
    if (sharpModule === null) return undefined;
    return `${urlBase}/.thumbs/${encodePath(`${relPath}.jpg`)}`;
  }

  async function buildImageItem(relPath, metadata) {
    const fullPath = resolveImagePath(relPath);
    if (!existsSync(fullPath) || hasSiblingVideo(fullPath)) return null;
    const stats = await fs.stat(fullPath);
    const id = toId(relPath);
    if (isRemovedPath(loadRemovedPaths(), id, stats)) return null;
    const createdMs = createdMsOf(stats);
    return {
      id,
      name: path.basename(relPath),
      mediaType: getMediaType(relPath),
      url: fileUrl(relPath),
      thumbUrl: getThumbUrl(relPath),
      favorite: metadata.favorites.has(id),
      hidden: metadata.hidden.has(id),
      rating: metadata.ratings.get(id) ?? 0,
      tags: metadata.tagsByPath.get(id) || [],
      createdMs,
      mtimeMs: stats.mtimeMs,
      size: stats.size
    };
  }

  function resolvePathWithinRoot(rootDir, relPath) {
    const resolved = path.resolve(rootDir, relPath);
    const relative = path.relative(rootDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Invalid path');
    }
    return resolved;
  }

  function resolveDataPath(relPath) {
    return resolvePathWithinRoot(dataDir, relPath);
  }

  function resolveSourcePath(relPath) {
    return resolvePathWithinRoot(sourceDir, relPath);
  }

  // Library images are read straight from the (read-only) source folder.
  function resolveImagePath(relPath) {
    return resolveSourcePath(relPath);
  }

  async function removeFileIfExists(filePath) {
    try {
      await fs.unlink(filePath);
    } catch (err) {
      if (err && err.code === 'ENOENT') return;
      throw err;
    }
  }

  async function hashFile(filePath) {
    return new Promise((resolve, reject) => {
      const hash = createHash('sha256');
      const stream = createReadStream(filePath);
      stream.on('error', reject);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
    });
  }

  async function deleteImageByPath(relPath) {
    const outcome = await deleteSingleImage(relPath);
    return {
      ok: true,
      deleted: outcome.deleted ? 1 : 0,
      blacklisted: outcome.blacklisted ? 1 : 0
    };
  }

  async function deleteImagesByPath(paths) {
    const results = [];
    for (const relPath of paths) {
      if (typeof relPath !== 'string' || !relPath) continue;
      const outcome = await deleteSingleImage(relPath);
      results.push(outcome);
    }
    const deleted = results.filter((entry) => entry.deleted).length;
    const blacklisted = results.filter((entry) => entry.blacklisted).length;
    return { ok: true, deleted, blacklisted };
  }

  async function deleteSingleImage(relPath) {
    // Never touches the source folder: the image is removed from the library
    // (recorded in removed_paths) and its app-owned files are cleaned up.
    const sourcePath = resolveSourcePath(relPath);
    const thumbPath = path.join(thumbDir, `${relPath}.jpg`);
    let hash = null;
    let stats = null;
    if (existsSync(sourcePath)) {
      stats = await fs.stat(sourcePath);
      hash = await hashFile(sourcePath);
    }
    await removeFileIfExists(thumbPath);
    if (legacyMigration) {
      // Copy left behind by older versions that mirrored the source into the data dir.
      await removeFileIfExists(resolveDataPath(relPath));
    }
    const id = toId(relPath);
    statements.upsertRemovedPath?.run?.(id, hash, stats?.size ?? null, stats?.mtimeMs ?? null, Date.now());
    if (hash) {
      addHashToBlacklist(hash);
    }
    statements.deleteTagsByPath.run(id);
    statements.deleteMeta.run(id);
    return { ok: true, deleted: true, blacklisted: Boolean(hash) };
  }

  // Older versions deleted the mirrored copy and blacklisted its hash. Those
  // originals still exist in the source folder, so hide them once on upgrade.
  async function migrateLegacyBlacklist() {
    if (!legacyMigration) return;
    const stateKey = 'legacy_blacklist_migrated';
    if (!statements.selectAppState || !statements.upsertAppState) return;
    if (statements.selectAppState.get(stateKey)) return;
    if (statements.hasBlacklist?.get?.() && existsSync(sourceDir)) {
      console.log('Hiding images removed before the switch to read-only source; hashing source folder once…');
      const now = Date.now();
      await forEachSourceImage(sourceDir, '', async (filePath, relPath) => {
        const hash = await hashFile(filePath);
        if (!isHashBlacklisted(hash)) return;
        const stats = await fs.stat(filePath);
        statements.upsertRemovedPath?.run?.(relPath, hash, stats.size, stats.mtimeMs, now);
      });
    }
    statements.upsertAppState.run(stateKey, String(Date.now()));
  }

  async function forEachSourceImage(currentDir, relDir, visit) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const videoStems = collectVideoStems(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === '.thumbs') continue;
        await forEachSourceImage(entryPath, relPath, visit);
      } else if (entry.isFile() && isMediaFile(entry.name)) {
        if (isVideoPreview(entry.name, videoStems)) continue;
        await visit(entryPath, relPath);
      }
    }
  }

  // Indexes the read-only source folder: nothing is copied, only thumbnails
  // are generated into the data dir. `copied` is kept for API compatibility.
  // With `thumbnails: false` (server startup) it only refreshes the file list;
  // thumbnails are then built on first request instead.
  async function syncSourceToData({ thumbnails: buildThumbnails = true } = {}) {
    const result = { scanned: 0, copied: 0, thumbnails: 0 };
    if (!existsSync(sourceDir)) {
      return result;
    }
    await migrateLegacyBlacklist();
    if (!buildThumbnails) {
      const files = await refreshImageList(sourceDir);
      result.scanned = files.length;
      return result;
    }
    const removed = loadRemovedPaths();
    await forEachSourceImage(sourceDir, '', async (filePath, relPath) => {
      result.scanned += 1;
      const stats = await fs.stat(filePath);
      if (isRemovedPath(removed, toId(relPath), stats)) return;
      try {
        await ensureThumbnail(filePath, relPath, stats, result);
      } catch (err) {
        // One unreadable file should not stop the whole scan.
        console.warn(`Failed to create thumbnail for ${relPath}:`, err instanceof Error ? err.message : err);
      }
    });
    await refreshImageList(sourceDir);
    return result;
  }

  async function getSharp() {
    if (sharpModule !== undefined) return sharpModule;
    try {
      const mod = await import('sharp');
      sharpModule = mod.default ?? mod;
    } catch (err) {
      console.warn('Sharp not available, thumbnails disabled.', err);
      sharpModule = null;
    }
    return sharpModule;
  }

  // Thumbnail jobs in flight, by relPath, so the background scan and an
  // on-demand request never build the same thumbnail twice at once.
  const thumbJobs = new Map();
  let activeThumbJobs = 0;
  const thumbQueue = [];

  async function withThumbSlot(task) {
    if (activeThumbJobs >= thumbConcurrency) {
      // Wait for a running job to hand over its slot.
      await new Promise((resolve) => thumbQueue.push(resolve));
    } else {
      activeThumbJobs += 1;
    }
    try {
      return await task();
    } finally {
      const next = thumbQueue.shift();
      if (next) next();
      else activeThumbJobs -= 1;
    }
  }

  function thumbPathFor(relPath) {
    return path.join(thumbDir, `${relPath}.jpg`);
  }

  async function ensureThumbnail(targetPath, relPath, sourceStat, result) {
    const thumbPath = thumbPathFor(relPath);
    try {
      const thumbStat = await fs.stat(thumbPath);
      if (thumbStat.mtimeMs >= sourceStat.mtimeMs) return;
    } catch {
      // missing: generate
    }
    let job = thumbJobs.get(relPath);
    if (!job) {
      job = withThumbSlot(() => generateThumbnail(targetPath, thumbPath)).finally(() => {
        thumbJobs.delete(relPath);
      });
      thumbJobs.set(relPath, job);
    }
    if (await job) result.thumbnails += 1;
  }

  async function generateThumbnail(targetPath, thumbPath) {
    const sharp = await getSharp();
    if (!sharp) return false;
    let input = targetPath;
    if (isVideoFile(targetPath)) {
      // Videos: thumbnail from the first frame (needs ffmpeg; skipped without it).
      if (!extractVideoFrame) return false;
      input = await extractVideoFrame(targetPath);
      if (!input) return false;
    }
    await ensureDir(path.dirname(thumbPath));
    // Write then rename, so a half-written thumbnail is never served.
    const tempPath = `${thumbPath}.${process.pid}.${Date.now()}.tmp.jpg`;
    try {
      await sharp(input)
        .rotate()
        .resize({
          width: thumbMax,
          height: thumbMax,
          fit: 'inside',
          withoutEnlargement: true
        })
        .jpeg({ quality: thumbQuality })
        .toFile(tempPath);
      await fs.rename(tempPath, thumbPath);
    } catch (err) {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      throw err;
    }
    return true;
  }

  // For GET /images/.thumbs/<relPath>.jpg: builds the thumbnail on first
  // request. Returns its path, or null when none can be made.
  async function getThumbnail(relPath) {
    const sourcePath = resolveSourcePath(relPath);
    if (!isMediaFile(sourcePath)) return null;
    const stats = await fs.stat(sourcePath);
    await ensureThumbnail(sourcePath, relPath, stats, { thumbnails: 0 });
    const thumbPath = thumbPathFor(relPath);
    return existsSync(thumbPath) ? thumbPath : null;
  }

  return {
    ensureDir,
    resolveImageExtension,
    findExistingInputByHash,
    listImages,
    getThumbUrl,
    buildImageItem,
    resolveDataPath,
    resolveSourcePath,
    resolveImagePath,
    isVideoFile,
    removeFileIfExists,
    hashFile,
    deleteImageByPath,
    deleteImagesByPath,
    syncSourceToData,
    ensureThumbnail,
    getThumbnail,
    refreshImageList
  };
}
