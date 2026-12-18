export function registerImageRoutes(app, deps) {
  const {
    express,
    DATA_DIR,
    SOURCE_DIR,
    statements,
    path,
    fs,
    createHash,
    Transform,
    pipeline,
    createWriteStream,
    existsSync,
    MAX_INPUT_UPLOAD_BYTES,
    INPUTS_DIR,
    loadMetadata,
    listImages,
    setFavorite,
    setBulkFavorite,
    setHidden,
    setBulkHidden,
    setRating,
    normalizeRating,
    setBulkRating,
    setTagsForPath,
    normalizeTags,
    setBulkTags,
    deleteImageByPath,
    deleteImagesByPath,
    syncSourceToData,
    getThumbnail,
    buildImageItem,
    removeFileIfExists,
    findExistingInputByHash,
    resolveImageExtension,
    readImageMetadataForPath,
    readEmbeddedWorkflowForPath,
    saveWorkflowToComfy,
    // Optional second folder (ComfyUI's input folder): { dir, listImages,
    // syncSourceToData, getThumbnail }. Its files are served at /input-images
    // and listed with `?source=input`.
    inputLibrary = null
  } = deps;

const outputLibrary = { dir: SOURCE_DIR, listImages, syncSourceToData, getThumbnail };

// `?source=input` picks the input folder; anything else is the output folder.
function libraryForRequest(req) {
  if (req.query?.source !== 'input') return outputLibrary;
  return inputLibrary;
}

// Thumbnails live in the writable data dir and are built on first request;
// images are served read-only from the source folder.
function serveThumbnail(library) {
  return async (req, res) => {
    const thumbRel = req.params[0] || '';
    if (!thumbRel.endsWith('.jpg')) {
      return res.status(404).end();
    }
    try {
      const thumbPath = await library.getThumbnail(thumbRel.slice(0, -'.jpg'.length));
      if (!thumbPath) {
        return res.status(404).end();
      }
      res.sendFile(thumbPath, { headers: { 'Cache-Control': 'no-cache' } });
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return res.status(404).end();
      }
      if (err instanceof Error && err.message === 'Invalid path') {
        return res.status(400).end();
      }
      console.warn(`Thumbnail failed for ${thumbRel}:`, err instanceof Error ? err.message : err);
      res.status(500).end();
    }
  };
}
app.get('/images/.thumbs/*', serveThumbnail(outputLibrary));
app.use('/images', express.static(SOURCE_DIR));
if (inputLibrary) {
  app.get('/input-images/.thumbs/*', serveThumbnail(inputLibrary));
  app.use('/input-images', express.static(inputLibrary.dir));
}

app.get('/api/images', async (req, res) => {
  try {
    const library = libraryForRequest(req);
    if (!library) {
      return res.status(404).send('Input folder is not configured');
    }
    const metadata = loadMetadata();
    const { images } = await library.listImages(library.dir, metadata);
    res.json({
      images,
      sourceDir: library.dir,
      dataDir: DATA_DIR
    });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to list images');
  }
});

app.post('/api/favorite', async (req, res) => {
  try {
    const { path: relPath, value } = req.body || {};
    if (!relPath) return res.status(400).send('Missing path');
    setFavorite(relPath, Boolean(value));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update favorite');
  }
});

app.post('/api/favorite/bulk', async (req, res) => {
  try {
    const { paths, value } = req.body || {};
    if (!Array.isArray(paths) || paths.length === 0) {
      return res.status(400).send('Missing paths');
    }
    setBulkFavorite(paths, Boolean(value));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update favorites');
  }
});

app.post('/api/hidden', async (req, res) => {
  try {
    const { path: relPath, value } = req.body || {};
    if (!relPath) return res.status(400).send('Missing path');
    setHidden(relPath, Boolean(value));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update hidden state');
  }
});

app.post('/api/hidden/bulk', async (req, res) => {
  try {
    const { paths, value } = req.body || {};
    if (!Array.isArray(paths) || paths.length === 0) {
      return res.status(400).send('Missing paths');
    }
    setBulkHidden(paths, Boolean(value));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update hidden state');
  }
});

app.post('/api/rating', async (req, res) => {
  try {
    const { path: relPath, value } = req.body || {};
    if (!relPath) return res.status(400).send('Missing path');
    setRating(relPath, normalizeRating(value));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update rating');
  }
});

app.post('/api/rating/bulk', async (req, res) => {
  try {
    const { paths, value } = req.body || {};
    if (!Array.isArray(paths) || paths.length === 0) {
      return res.status(400).send('Missing paths');
    }
    setBulkRating(paths, normalizeRating(value));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update ratings');
  }
});

app.post('/api/tags', async (req, res) => {
  try {
    const { path: relPath, tags } = req.body || {};
    if (!relPath) return res.status(400).send('Missing path');
    const normalized = normalizeTags(tags);
    setTagsForPath(relPath, normalized);
    res.json({ ok: true, tags: normalized });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update tags');
  }
});

app.post('/api/tags/bulk', async (req, res) => {
  try {
    const { updates } = req.body || {};
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).send('Missing updates');
    }
    setBulkTags(updates);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to update tags');
  }
});

app.post('/api/delete', async (req, res) => {
  try {
    const { path: relPath } = req.body || {};
    if (!relPath) return res.status(400).send('Missing path');
    const result = await deleteImageByPath(relPath);
    res.json(result);
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to delete image');
  }
});

app.post('/api/delete/bulk', async (req, res) => {
  try {
    const { paths } = req.body || {};
    if (!Array.isArray(paths) || paths.length === 0) {
      return res.status(400).send('Missing paths');
    }
    const result = await deleteImagesByPath(paths);
    res.json(result);
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to delete images');
  }
});

app.post('/api/prompts/bulk', async (req, res) => {
  try {
    const { paths } = req.body || {};
    if (!Array.isArray(paths) || paths.length === 0) {
      return res.status(400).send('Missing paths');
    }
    if (paths.length > 1000) {
      return res.status(400).send('Too many paths (max 1000)');
    }
    const prompts = {};
    for (const imagePath of paths) {
      if (typeof imagePath !== 'string' || !imagePath) continue;
      const row = statements.selectImagePrompt.get(imagePath);
      if (!row) continue;
      try {
        const promptData = JSON.parse(row.prompt_data);
        const jobInputs = [];
        if (row.job_id) {
          for (const inputRow of statements.selectJobInputs.iterate(row.job_id)) {
            jobInputs.push({
              inputId: inputRow.input_id,
              value: inputRow.value,
              label: inputRow.label,
              inputType: inputRow.input_type,
              inputKey: inputRow.input_key
            });
          }
        }
        prompts[imagePath] = {
          imagePath: row.image_path,
          jobId: row.job_id,
          promptData,
          jobInputs,
          createdAt: row.created_at
        };
      } catch {
        // skip entries with invalid JSON
      }
    }
    res.json({ prompts });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to fetch prompts');
  }
});

app.post('/api/sync', async (req, res) => {
  try {
    const library = libraryForRequest(req);
    if (!library) {
      return res.status(404).send('Input folder is not configured');
    }
    const result = await library.syncSourceToData();
    res.json(result);
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to sync');
  }
});

app.get('/api/images/:path(*)/prompt', async (req, res) => {
  try {
    const imagePath = req.params.path;
    const row = statements.selectImagePrompt.get(imagePath);
    if (!row) {
      return res.status(404).send('No prompt data found for this image');
    }
    const promptData = JSON.parse(row.prompt_data);
    const jobRow = row.job_id ? statements.selectJobById.get(row.job_id) : null;
    if (jobRow && !promptData.workflowId) {
      promptData.workflowId = jobRow.workflow_id;
    }
    const jobInputs = [];
    if (row.job_id) {
      for (const inputRow of statements.selectJobInputs.iterate(row.job_id)) {
        jobInputs.push({
          inputId: inputRow.input_id,
          value: inputRow.value,
          label: inputRow.label,
          inputType: inputRow.input_type,
          inputKey: inputRow.input_key
        });
      }
    }
    res.json({
      imagePath: row.image_path,
      jobId: row.job_id,
      workflowId: promptData.workflowId ?? jobRow?.workflow_id ?? null,
      promptData,
      jobInputs,
      createdAt: row.created_at
    });
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to get prompt data');
  }
});

// Generation metadata embedded in the image file (prompt, models, LoRAs, sampler settings)
app.get('/api/images/:path(*)/metadata', async (req, res) => {
  try {
    const metadata = await readImageMetadataForPath(req.params.path);
    res.json(metadata);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return res.status(404).send('Image not found');
    }
    if (err instanceof Error && err.message === 'Invalid path') {
      return res.status(400).send('Invalid path');
    }
    res.status(500).send(err instanceof Error ? err.message : 'Failed to read image metadata');
  }
});

// The workflow embedded in the file: { format: 'ui' | 'api', name, workflow }.
app.get('/api/images/:path(*)/workflow', async (req, res) => {
  try {
    const result = await readEmbeddedWorkflowForPath(req.params.path);
    if (!result) {
      return res.status(404).json({ error: 'No workflow is embedded in this file' });
    }
    res.json(result);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return res.status(404).json({ error: 'Image not found' });
    }
    if (err instanceof Error && err.message === 'Invalid path') {
      return res.status(400).json({ error: 'Invalid path' });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read workflow' });
  }
});

// Save the embedded workflow into ComfyUI's saved workflows (Workflows sidebar).
app.post('/api/images/:path(*)/send-to-comfy', async (req, res) => {
  try {
    res.json(await saveWorkflowToComfy(req.params.path));
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return res.status(404).json({ error: 'Image not found' });
    }
    if (err instanceof Error && err.message === 'Invalid path') {
      return res.status(400).json({ error: 'Invalid path' });
    }
    const status = Number.isInteger(err?.status) ? err.status : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Failed to save workflow to ComfyUI' });
  }
});

// Get metadata for a single image
app.get('/api/images/:path(*)', async (req, res) => {
  try {
    const imagePath = req.params.path;
    const metadata = loadMetadata();
    const image = await buildImageItem(imagePath, metadata);
    if (!image) {
      return res.status(404).send('Image not found');
    }
    res.json(image);
  } catch (err) {
    res.status(500).send(err instanceof Error ? err.message : 'Failed to get image');
  }
});

// Upload workflow input image to local inputs folder (hash-deduped)
app.post('/api/inputs/upload', async (req, res) => {
  let tempPath;
  try {
    const headerName = req.headers['x-file-name'];
    const queryName = req.query?.filename;
    const rawName =
      typeof headerName === 'string'
        ? headerName
        : Array.isArray(headerName)
          ? headerName[0]
          : typeof queryName === 'string'
            ? queryName
            : '';
    const originalName = rawName ? path.basename(rawName) : '';
    const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';
    const ext = resolveImageExtension(originalName, contentType);
    if (!ext) {
      return res.status(400).send('Unsupported image type');
    }
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_INPUT_UPLOAD_BYTES) {
      return res.status(413).send(
        `Input image exceeds size limit (${Math.round(MAX_INPUT_UPLOAD_BYTES / (1024 * 1024))} MB)`
      );
    }

    const tempName = `.upload-${Date.now()}-${Math.random().toString(16).slice(2)}${ext}`;
    tempPath = path.join(INPUTS_DIR, tempName);

    const hash = createHash('sha256');
    let size = 0;
    const hasher = new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        size += chunk.length;
        if (size > MAX_INPUT_UPLOAD_BYTES) {
          const error = new Error('Input upload exceeds configured size limit');
          error.code = 'INPUT_TOO_LARGE';
          callback(error);
          return;
        }
        callback(null, chunk);
      }
    });

    await pipeline(req, hasher, createWriteStream(tempPath));

    const digest = hash.digest('hex');
    const existing = await findExistingInputByHash(digest);
    if (existing) {
      await removeFileIfExists(tempPath);
      return res.json({
        ok: true,
        path: `inputs/${existing}`,
        hash: digest,
        reused: true,
        size
      });
    }

    const finalName = `${digest}${ext}`;
    const finalPath = path.join(INPUTS_DIR, finalName);
    if (existsSync(finalPath)) {
      await removeFileIfExists(tempPath);
      return res.json({
        ok: true,
        path: `inputs/${finalName}`,
        hash: digest,
        reused: true,
        size
      });
    }

    await fs.rename(tempPath, finalPath);
    res.json({
      ok: true,
      path: `inputs/${finalName}`,
      hash: digest,
      reused: false,
      size
    });
  } catch (err) {
    if (tempPath) {
      try {
        await removeFileIfExists(tempPath);
      } catch (cleanupErr) {
        console.warn('Failed to clean up temporary input upload:', cleanupErr);
      }
    }
    if (err?.code === 'INPUT_TOO_LARGE') {
      return res.status(413).send(
        `Input image exceeds size limit (${Math.round(MAX_INPUT_UPLOAD_BYTES / (1024 * 1024))} MB)`
      );
    }
    res.status(500).send(err instanceof Error ? err.message : 'Failed to upload input image');
  }
});
}
