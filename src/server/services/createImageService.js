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
  isHashBlacklisted
}) {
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

  async function listImages(root, metadata) {
    const images = [];

    if (!existsSync(root)) {
      return { images };
    }

    await walkDir(root, '', images, metadata, loadRemovedPaths());

    return { images };
  }

  async function walkDir(currentDir, relDir, images, metadata, removed) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const videoStems = collectVideoStems(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    for (const entry of entries) {
      if (entry.name === '.comfy_viewer.json' || entry.name === '.comfy_viewer.sqlite') continue;
      if (entry.isDirectory() && entry.name === '.thumbs') continue;
      const entryPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        await walkDir(entryPath, nextRel, images, metadata, removed);
      } else if (entry.isFile() && isMediaFile(entry.name)) {
        if (isVideoPreview(entry.name, videoStems)) continue;
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
        const thumbUrl = getThumbUrl(relPath);
        const stats = await fs.stat(entryPath);
        if (isRemovedPath(removed, relPath, stats)) continue;
        const createdMs = Number.isFinite(stats.birthtimeMs) && stats.birthtimeMs > 0
          ? stats.birthtimeMs
          : Number.isFinite(stats.ctimeMs) && stats.ctimeMs > 0
            ? stats.ctimeMs
            : stats.mtimeMs;
        images.push({
          id: relPath,
          name: entry.name,
          mediaType: getMediaType(entry.name),
          url: `/images/${encodeURI(relPath)}`,
          thumbUrl,
          favorite: metadata.favorites.has(relPath),
          hidden: metadata.hidden.has(relPath),
          rating: metadata.ratings.get(relPath) ?? 0,
          tags: metadata.tagsByPath.get(relPath) || [],
          createdMs,
          mtimeMs: stats.mtimeMs,
          size: stats.size
        });
      }
    }
  }

  function getThumbUrl(relPath) {
    const thumbRel = `${relPath}.jpg`;
    const thumbPath = path.join(thumbDir, thumbRel);
    return existsSync(thumbPath) ? `/images/.thumbs/${encodeURI(thumbRel)}` : undefined;
  }

  async function buildImageItem(relPath, metadata) {
    const fullPath = resolveImagePath(relPath);
    if (!existsSync(fullPath) || hasSiblingVideo(fullPath)) return null;
    const stats = await fs.stat(fullPath);
    if (isRemovedPath(loadRemovedPaths(), relPath, stats)) return null;
    const createdMs = Number.isFinite(stats.birthtimeMs) && stats.birthtimeMs > 0
      ? stats.birthtimeMs
      : Number.isFinite(stats.ctimeMs) && stats.ctimeMs > 0
        ? stats.ctimeMs
        : stats.mtimeMs;
    return {
      id: relPath,
      name: path.basename(relPath),
      mediaType: getMediaType(relPath),
      url: `/images/${encodeURI(relPath)}`,
      thumbUrl: getThumbUrl(relPath),
      favorite: metadata.favorites.has(relPath),
      hidden: metadata.hidden.has(relPath),
      rating: metadata.ratings.get(relPath) ?? 0,
      tags: metadata.tagsByPath.get(relPath) || [],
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
    // Copy left behind by older versions that mirrored the source into the data dir.
    await removeFileIfExists(resolveDataPath(relPath));
    statements.upsertRemovedPath?.run?.(relPath, hash, stats?.size ?? null, stats?.mtimeMs ?? null, Date.now());
    if (hash) {
      addHashToBlacklist(hash);
    }
    statements.deleteTagsByPath.run(relPath);
    statements.deleteMeta.run(relPath);
    return { ok: true, deleted: true, blacklisted: Boolean(hash) };
  }

  // Older versions deleted the mirrored copy and blacklisted its hash. Those
  // originals still exist in the source folder, so hide them once on upgrade.
  async function migrateLegacyBlacklist() {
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
  async function syncSourceToData() {
    const result = { scanned: 0, copied: 0, thumbnails: 0 };
    if (!existsSync(sourceDir)) {
      return result;
    }
    await migrateLegacyBlacklist();
    const removed = loadRemovedPaths();
    await forEachSourceImage(sourceDir, '', async (filePath, relPath) => {
      result.scanned += 1;
      const stats = await fs.stat(filePath);
      if (isRemovedPath(removed, relPath, stats)) return;
      try {
        await ensureThumbnail(filePath, relPath, stats, result);
      } catch (err) {
        // One unreadable file should not stop the whole scan.
        console.warn(`Failed to create thumbnail for ${relPath}:`, err instanceof Error ? err.message : err);
      }
    });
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

  async function ensureThumbnail(targetPath, relPath, sourceStat, result) {
    const thumbPath = path.join(thumbDir, `${relPath}.jpg`);
    await ensureDir(path.dirname(thumbPath));
    let shouldGenerate = true;
    try {
      const thumbStat = await fs.stat(thumbPath);
      if (thumbStat.mtimeMs >= sourceStat.mtimeMs) {
        shouldGenerate = false;
      }
    } catch {
      shouldGenerate = true;
    }
    if (!shouldGenerate) return;
    const sharp = await getSharp();
    if (!sharp) return;
    let input = targetPath;
    if (isVideoFile(targetPath)) {
      // Videos: thumbnail from the first frame (needs ffmpeg; skipped without it).
      if (!extractVideoFrame) return;
      input = await extractVideoFrame(targetPath);
      if (!input) return;
    }
    await sharp(input)
      .rotate()
      .resize({
        width: thumbMax,
        height: thumbMax,
        fit: 'inside',
        withoutEnlargement: true
      })
      .jpeg({ quality: thumbQuality })
      .toFile(thumbPath);
    result.thumbnails += 1;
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
    ensureThumbnail
  };
}
