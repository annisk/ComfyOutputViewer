import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { probeVideo } from './ffmpeg.js';

// Reads generation metadata embedded in image files and summarizes it:
// - ComfyUI PNGs: `prompt` (API graph) and `workflow` (UI graph) text chunks.
// - ComfyUI WebP/JPEG: EXIF strings of the form `prompt:{...}` / `workflow:{...}`.
// - A1111/Forge PNGs: the `parameters` text chunk.
// - Videos: ComfyUI SaveVideo/SaveWEBM `prompt`/`workflow` tags and the
//   VideoHelperSuite `comment` tag ({"prompt": "...", "workflow": {...}}),
//   read with ffprobe, or by scanning the file's head and tail without it.

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv']);
const VIDEO_SCAN_BYTES = 16 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_TEXT_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_DEPTH = 12;

const TEXT_KEYS = ['text', 'text_g', 'text_l', 't5xxl', 'clip_l', 'prompt', 'positive_prompt', 'wildcard_text'];
const STRING_SOURCE_KEYS = [...TEXT_KEYS, 'string', 'value', 'populated_text', 'Text', 'STRING'];
const SCALAR_KEYS = ['value', 'seed', 'noise_seed', 'int', 'float', 'number', 'string', 'text'];

const SETTING_KEYS = {
  seed: 'seed',
  noise_seed: 'seed',
  steps: 'steps',
  cfg: 'cfg',
  sampler_name: 'sampler',
  scheduler: 'scheduler',
  denoise: 'denoise'
};

// ---------------------------------------------------------------------------
// File readers
// ---------------------------------------------------------------------------

function decodeTextChunk(type, data) {
  const nul = data.indexOf(0);
  if (nul <= 0) return null;
  const keyword = data.toString('latin1', 0, nul);
  try {
    if (type === 'tEXt') {
      return { keyword, text: data.toString('latin1', nul + 1) };
    }
    if (type === 'zTXt') {
      return { keyword, text: inflateSync(data.subarray(nul + 2)).toString('latin1') };
    }
    if (type === 'iTXt') {
      const compressed = data[nul + 1] === 1;
      let cursor = nul + 3;
      const langEnd = data.indexOf(0, cursor);
      if (langEnd < 0) return null;
      const translatedEnd = data.indexOf(0, langEnd + 1);
      if (translatedEnd < 0) return null;
      cursor = translatedEnd + 1;
      const body = data.subarray(cursor);
      return { keyword, text: (compressed ? inflateSync(body) : body).toString('utf8') };
    }
  } catch {
    return null;
  }
  return null;
}

export async function readPngInfo(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const signature = Buffer.alloc(8);
    const { bytesRead } = await handle.read(signature, 0, 8, 0);
    if (bytesRead < 8 || !signature.equals(PNG_SIGNATURE)) return null;
    const text = {};
    let width = null;
    let height = null;
    let position = 8;
    const header = Buffer.alloc(8);
    for (;;) {
      const read = await handle.read(header, 0, 8, position);
      if (read.bytesRead < 8) break;
      const length = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      const dataPosition = position + 8;
      if (type === 'IHDR' && length >= 8) {
        const ihdr = Buffer.alloc(8);
        await handle.read(ihdr, 0, 8, dataPosition);
        width = ihdr.readUInt32BE(0);
        height = ihdr.readUInt32BE(4);
      } else if ((type === 'tEXt' || type === 'zTXt' || type === 'iTXt') && length <= MAX_TEXT_CHUNK_BYTES) {
        const data = Buffer.alloc(length);
        await handle.read(data, 0, length, dataPosition);
        const entry = decodeTextChunk(type, data);
        if (entry && !(entry.keyword in text)) {
          text[entry.keyword] = entry.text;
        }
      } else if (type === 'IEND') {
        break;
      }
      position = dataPosition + length + 4;
    }
    return { width, height, text };
  } finally {
    await handle.close();
  }
}

// Finds `label:{...}` in a buffer (ComfyUI's EXIF format for WebP/JPEG) and
// returns the balanced JSON object text that follows.
export function findLabeledJson(buffer, label) {
  const marker = Buffer.from(`${label}:{`, 'latin1');
  const start = buffer.indexOf(marker);
  if (start < 0) return null;
  return extractBalancedJson(buffer, start + marker.length - 1);
}

// Returns the balanced JSON object text starting at `jsonStart` (a `{`).
export function extractBalancedJson(buffer, jsonStart) {
  if (buffer[jsonStart] !== 0x7b) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = jsonStart; i < buffer.length; i += 1) {
    const ch = buffer[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === 0x5c) escaped = true;
      else if (ch === 0x22) inString = false;
      continue;
    }
    if (ch === 0x22) inString = true;
    else if (ch === 0x7b) depth += 1;
    else if (ch === 0x7d) {
      depth -= 1;
      if (depth === 0) return buffer.toString('utf8', jsonStart, i + 1);
    }
  }
  return null;
}

function parseJsonObject(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function readEmbeddedChunks(filePath, fileSize) {
  const png = await readPngInfo(filePath);
  if (png) {
    return {
      format: 'png',
      width: png.width,
      height: png.height,
      promptText: png.text.prompt ?? null,
      workflowText: png.text.workflow ?? null,
      parametersText: png.text.parameters ?? null
    };
  }
  if (fileSize > MAX_SCAN_BYTES) {
    return { format: null, width: null, height: null, promptText: null, workflowText: null, parametersText: null };
  }
  const handle = await open(filePath, 'r');
  let buffer;
  try {
    buffer = Buffer.alloc(fileSize);
    await handle.read(buffer, 0, fileSize, 0);
  } finally {
    await handle.close();
  }
  return {
    format: null,
    width: null,
    height: null,
    promptText: findLabeledJson(buffer, 'prompt') ?? findLabeledJson(buffer, 'Prompt'),
    workflowText: findLabeledJson(buffer, 'workflow') ?? findLabeledJson(buffer, 'Workflow'),
    parametersText: null
  };
}

// ---------------------------------------------------------------------------
// ComfyUI API graph summary
// ---------------------------------------------------------------------------

function isLink(value) {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    (typeof value[0] === 'string' || typeof value[0] === 'number') &&
    Number.isInteger(value[1])
  );
}

function getNode(graph, link) {
  const node = graph[String(link[0])];
  return node && typeof node === 'object' ? node : null;
}

function resolveScalar(graph, value, depth = 0) {
  if (!isLink(value)) return value;
  if (depth > MAX_DEPTH) return undefined;
  const node = getNode(graph, value);
  const inputs = node?.inputs ?? {};
  for (const key of SCALAR_KEYS) {
    if (key in inputs) {
      const resolved = resolveScalar(graph, inputs[key], depth + 1);
      if (resolved !== undefined && !isLink(resolved)) return resolved;
    }
  }
  for (const candidate of Object.values(inputs)) {
    if (typeof candidate === 'number' || typeof candidate === 'string' || typeof candidate === 'boolean') {
      return candidate;
    }
  }
  return undefined;
}

function resolveString(graph, value, depth = 0) {
  if (typeof value === 'string') return value;
  if (!isLink(value) || depth > MAX_DEPTH) return null;
  const inputs = getNode(graph, value)?.inputs ?? {};
  for (const key of STRING_SOURCE_KEYS) {
    if (key in inputs) {
      const resolved = resolveString(graph, inputs[key], depth + 1);
      if (typeof resolved === 'string') return resolved;
    }
  }
  // Concatenate-style nodes: string_a/string_b, text_a/text_b, text1/text2…
  const parts = Object.keys(inputs)
    .filter((key) => /^(string|text)_?[a-z0-9]+$/i.test(key))
    .sort()
    .map((key) => resolveString(graph, inputs[key], depth + 1))
    .filter((part) => typeof part === 'string' && part.length > 0);
  if (parts.length > 0) {
    const delimiter = typeof inputs.delimiter === 'string' ? inputs.delimiter : ' ';
    return parts.join(delimiter);
  }
  return null;
}

// Walks a conditioning chain back to its text encoders. `side` picks which
// branch to follow through nodes that carry both positive and negative.
function collectConditioningText(graph, link, side, seen = new Set(), depth = 0) {
  if (!isLink(link) || depth > MAX_DEPTH) return [];
  const id = String(link[0]);
  if (seen.has(id)) return [];
  seen.add(id);
  const node = getNode(graph, link);
  const inputs = node?.inputs ?? {};

  const texts = [];
  for (const key of TEXT_KEYS) {
    if (!(key in inputs)) continue;
    const text = resolveString(graph, inputs[key]);
    if (typeof text === 'string' && text.trim() && !texts.includes(text)) texts.push(text);
  }
  if (texts.length > 0) return texts;
  // Loader nodes (e.g. Efficient Loader) that take the prompt as a plain `positive`/`negative` string.
  if (typeof inputs[side] === 'string' && inputs[side].trim()) return [inputs[side]];

  const next = [];
  if (isLink(inputs.positive) && isLink(inputs.negative)) {
    next.push(inputs[side]);
  } else {
    for (const [key, value] of Object.entries(inputs)) {
      if (isLink(value) && /^(conditioning|cond|positive|negative|base_|refiner_)/i.test(key)) {
        next.push(value);
      }
    }
  }
  const results = [];
  for (const nextLink of next) {
    for (const text of collectConditioningText(graph, nextLink, side, seen, depth + 1)) {
      if (!results.includes(text)) results.push(text);
    }
  }
  return results;
}

function isSamplerNode(inputs) {
  const hasLatent = 'latent_image' in inputs || 'latent' in inputs;
  return (
    ('positive' in inputs && 'negative' in inputs && hasLatent) ||
    ('guider' in inputs && 'noise' in inputs)
  );
}

function toNumberOrValue(value) {
  return value === undefined || value === null || isLink(value) ? undefined : value;
}

function summarizeSampler(graph, nodeId, node) {
  const inputs = node.inputs ?? {};
  const settings = {};
  const applySettings = (sourceInputs) => {
    for (const [key, field] of Object.entries(SETTING_KEYS)) {
      if (settings[field] !== undefined || !(key in sourceInputs)) continue;
      const value = toNumberOrValue(resolveScalar(graph, sourceInputs[key]));
      if (value !== undefined) settings[field] = value;
    }
  };
  applySettings(inputs);

  // SamplerCustomAdvanced splits settings across noise/guider/sampler/sigmas nodes.
  let guiderInputs = null;
  const queue = ['noise', 'guider', 'sampler', 'sigmas']
    .filter((key) => isLink(inputs[key]))
    .map((key) => ({ link: inputs[key], key, depth: 0 }));
  const visited = new Set();
  while (queue.length > 0) {
    const { link, key, depth } = queue.shift();
    const id = String(link[0]);
    if (visited.has(id) || depth > 3) continue;
    visited.add(id);
    const upstream = getNode(graph, link)?.inputs ?? {};
    if (key === 'guider' && depth === 0) guiderInputs = upstream;
    applySettings(upstream);
    for (const [childKey, value] of Object.entries(upstream)) {
      if (isLink(value) && !/^(model|conditioning|cond|positive|negative|clip|vae)/i.test(childKey)) {
        queue.push({ link: value, key: childKey, depth: depth + 1 });
      }
    }
  }

  const positiveLink = inputs.positive ?? guiderInputs?.positive ?? guiderInputs?.conditioning ?? guiderInputs?.cond1;
  const negativeLink = inputs.negative ?? guiderInputs?.negative;
  return {
    nodeId: String(nodeId),
    classType: node.class_type ?? null,
    ...settings,
    positive: collectConditioningText(graph, positiveLink, 'positive'),
    negative: collectConditioningText(graph, negativeLink, 'negative')
  };
}

function numberOrNull(value) {
  const num = typeof value === 'string' ? Number(value) : value;
  return typeof num === 'number' && Number.isFinite(num) ? num : null;
}

function isUsableName(value) {
  return typeof value === 'string' && value.trim() !== '' && value !== 'None';
}

export function summarizeComfyPrompt(graph) {
  const models = [];
  const loras = [];
  const samplers = [];
  let guidance = null;
  let latentSize = null;

  const addModel = (type, name) => {
    if (!isUsableName(name)) return;
    if (!models.some((entry) => entry.type === type && entry.name === name)) {
      models.push({ type, name });
    }
  };
  const addLora = (name, strengthModel, strengthClip) => {
    if (!isUsableName(name)) return;
    if (loras.some((entry) => entry.name === name)) return;
    loras.push({ name, strengthModel: numberOrNull(strengthModel), strengthClip: numberOrNull(strengthClip) });
  };

  const entries = Object.entries(graph).sort(([a], [b]) => {
    const na = Number(a);
    const nb = Number(b);
    return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.localeCompare(b);
  });

  for (const [nodeId, node] of entries) {
    if (!node || typeof node !== 'object') continue;
    const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
    const classType = typeof node.class_type === 'string' ? node.class_type : '';

    addModel('Checkpoint', inputs.ckpt_name);
    addModel('Diffusion model', inputs.unet_name);
    if (typeof inputs.model_name === 'string') {
      addModel(/upscale/i.test(classType) ? 'Upscale model' : 'Model', inputs.model_name);
    }
    addModel('VAE', inputs.vae_name);
    for (const key of ['clip_name', 'clip_name1', 'clip_name2', 'clip_name3', 'clip_name4']) {
      addModel('Text encoder', inputs[key]);
    }
    addModel('ControlNet', inputs.control_net_name);

    if ('lora_name' in inputs) {
      const strengthModel = resolveScalar(graph, inputs.strength_model ?? inputs.strength);
      const strengthClip = resolveScalar(graph, inputs.strength_clip);
      addLora(resolveString(graph, inputs.lora_name), strengthModel, strengthClip);
    }
    // rgthree Power Lora Loader and similar: lora_1: { on, lora, strength, strengthTwo }
    for (const value of Object.values(inputs)) {
      if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.lora === 'string') {
        if (value.on === false) continue;
        addLora(value.lora, value.strength, value.strengthTwo ?? value.strength);
      }
    }

    if (/FluxGuidance/i.test(classType) && guidance === null) {
      guidance = numberOrNull(resolveScalar(graph, inputs.guidance));
    }
    if (!latentSize && /latent/i.test(classType)) {
      const width = numberOrNull(resolveScalar(graph, inputs.width));
      const height = numberOrNull(resolveScalar(graph, inputs.height));
      if (width && height) {
        latentSize = { width, height, batchSize: numberOrNull(resolveScalar(graph, inputs.batch_size)) };
      }
    }
    if (isSamplerNode(inputs)) {
      samplers.push(summarizeSampler(graph, nodeId, node));
    }
  }

  const unique = (lists) => {
    const out = [];
    for (const list of lists) for (const item of list) if (!out.includes(item)) out.push(item);
    return out;
  };

  return {
    positive: unique(samplers.map((sampler) => sampler.positive)),
    negative: unique(samplers.map((sampler) => sampler.negative)),
    models,
    loras,
    samplers: samplers.map(({ positive: _p, negative: _n, ...rest }) => rest),
    guidance,
    latentSize
  };
}

// ---------------------------------------------------------------------------
// A1111 / Forge "parameters" text
// ---------------------------------------------------------------------------

export function parseA1111Parameters(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let settingsIndex = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/^Steps:\s/.test(lines[i])) {
      settingsIndex = i;
      break;
    }
  }
  const promptLines = settingsIndex >= 0 ? lines.slice(0, settingsIndex) : lines;
  const negativeIndex = promptLines.findIndex((line) => line.startsWith('Negative prompt:'));
  const positive = (negativeIndex >= 0 ? promptLines.slice(0, negativeIndex) : promptLines).join('\n').trim();
  const negative =
    negativeIndex >= 0
      ? promptLines.slice(negativeIndex).join('\n').replace(/^Negative prompt:\s*/, '').trim()
      : '';

  const fields = {};
  if (settingsIndex >= 0) {
    const pattern = /\s*([^:,]+):\s*("(?:\\.|[^\\"])*"|[^,]*)(?:,|$)/g;
    const line = lines.slice(settingsIndex).join(', ');
    let match;
    while ((match = pattern.exec(line)) !== null) {
      if (!match[0]) break;
      fields[match[1].trim()] = match[2].trim().replace(/^"(.*)"$/, '$1');
    }
  }

  const loras = [];
  for (const match of positive.matchAll(/<lora:([^:>]+)(?::([\d.]+))?[^>]*>/g)) {
    if (!loras.some((entry) => entry.name === match[1])) {
      loras.push({ name: match[1], strengthModel: numberOrNull(match[2] ?? 1), strengthClip: null });
    }
  }

  const models = [];
  if (fields.Model) models.push({ type: 'Checkpoint', name: fields.Model });
  if (fields.VAE) models.push({ type: 'VAE', name: fields.VAE });

  const [width, height] = (fields.Size ?? '').split('x').map((part) => numberOrNull(part));
  const sampler = {
    nodeId: null,
    classType: null,
    seed: numberOrNull(fields.Seed) ?? undefined,
    steps: numberOrNull(fields.Steps) ?? undefined,
    cfg: numberOrNull(fields['CFG scale']) ?? undefined,
    sampler: fields.Sampler,
    scheduler: fields['Schedule type'],
    denoise: numberOrNull(fields['Denoising strength']) ?? undefined
  };
  for (const key of Object.keys(sampler)) if (sampler[key] === undefined) delete sampler[key];

  return {
    positive: positive ? [positive] : [],
    negative: negative ? [negative] : [],
    models,
    loras,
    samplers: Object.keys(sampler).length > 2 ? [sampler] : [],
    guidance: numberOrNull(fields['Distilled CFG Scale']),
    latentSize: width && height ? { width, height, batchSize: null } : null
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Videos
// ---------------------------------------------------------------------------

function parseMaybeJson(value) {
  if (value && typeof value === 'object') return value;
  return parseJsonObject(value);
}

function getTag(tags, name) {
  if (!tags) return undefined;
  const key = Object.keys(tags).find((entry) => entry.toLowerCase() === name);
  return key === undefined ? undefined : tags[key];
}

// Pulls prompt/workflow out of container tags (any case), including the
// VideoHelperSuite comment tag that wraps both in one JSON object.
export function extractVideoPromptFromTags(tags) {
  let prompt = parseMaybeJson(getTag(tags, 'prompt'));
  let workflow = parseMaybeJson(getTag(tags, 'workflow'));
  const comment = parseJsonObject(getTag(tags, 'comment'));
  if (comment) {
    prompt = prompt ?? parseMaybeJson(comment.prompt);
    workflow = workflow ?? parseMaybeJson(comment.workflow);
  }
  return { prompt, workflow };
}

// Fallback without ffprobe: VHS comment JSON and Matroska PROMPT/WORKFLOW tags
// are stored as plain text, usually near the start or end of the file.
export function scanVideoBuffer(buffer) {
  let prompt = null;
  let workflow = null;
  const vhsMarker = Buffer.from('{"prompt": ', 'latin1');
  for (let index = buffer.indexOf(vhsMarker); index >= 0 && !prompt; index = buffer.indexOf(vhsMarker, index + 1)) {
    const extracted = extractVideoPromptFromTags({ comment: extractBalancedJson(buffer, index) });
    if (extracted.prompt) ({ prompt, workflow } = extracted);
  }
  const tagValue = (name) => {
    for (const label of [name.toUpperCase(), name]) {
      const marker = Buffer.from(label, 'latin1');
      for (let index = buffer.indexOf(marker); index >= 0; index = buffer.indexOf(marker, index + 1)) {
        const brace = buffer.indexOf(0x7b, index + marker.length);
        if (brace < 0 || brace - index - marker.length > 12) continue;
        const parsed = parseJsonObject(extractBalancedJson(buffer, brace));
        if (parsed) return parsed;
      }
    }
    return null;
  };
  prompt = prompt ?? tagValue('prompt');
  workflow = workflow ?? tagValue('workflow');
  return { prompt, workflow };
}

async function readHeadAndTail(filePath, fileSize) {
  const handle = await open(filePath, 'r');
  try {
    if (fileSize <= VIDEO_SCAN_BYTES * 2) {
      const buffer = Buffer.alloc(fileSize);
      await handle.read(buffer, 0, fileSize, 0);
      return buffer;
    }
    const head = Buffer.alloc(VIDEO_SCAN_BYTES);
    const tail = Buffer.alloc(VIDEO_SCAN_BYTES);
    await handle.read(head, 0, VIDEO_SCAN_BYTES, 0);
    await handle.read(tail, 0, VIDEO_SCAN_BYTES, fileSize - VIDEO_SCAN_BYTES);
    return Buffer.concat([head, Buffer.from([0]), tail]);
  } finally {
    await handle.close();
  }
}

function parseFrameRate(value) {
  if (typeof value !== 'string') return null;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !num) return null;
  const rate = den ? num / den : num;
  return Number.isFinite(rate) ? Number(rate.toFixed(3)) : null;
}

export async function readVideoMetadata(filePath, fileStat, { probe = probeVideo, includeWorkflow = false } = {}) {
  let probed = null;
  try {
    probed = await probe(filePath);
  } catch (err) {
    console.warn(`ffprobe failed for ${filePath}:`, err instanceof Error ? err.message : err);
  }

  let prompt = null;
  let workflow = null;
  let width = null;
  let height = null;
  let duration = null;
  let frameRate = null;
  let format = path.extname(filePath).slice(1).toLowerCase() || null;

  if (probed) {
    const videoStream = (probed.streams ?? []).find((stream) => stream.codec_type === 'video');
    width = numberOrNull(videoStream?.width);
    height = numberOrNull(videoStream?.height);
    frameRate = parseFrameRate(videoStream?.avg_frame_rate) ?? parseFrameRate(videoStream?.r_frame_rate);
    duration = numberOrNull(probed.format?.duration) ?? numberOrNull(videoStream?.duration);
    const tags = { ...(videoStream?.tags ?? {}), ...(probed.format?.tags ?? {}) };
    ({ prompt, workflow } = extractVideoPromptFromTags(tags));
  }
  if (!prompt) {
    const scanned = scanVideoBuffer(await readHeadAndTail(filePath, fileStat.size));
    prompt = scanned.prompt;
    workflow = workflow ?? scanned.workflow;
  }

  return {
    mediaType: 'video',
    source: prompt ? 'comfyui' : null,
    format,
    width,
    height,
    duration,
    frameRate,
    fileSize: fileStat.size,
    modifiedAt: fileStat.mtimeMs,
    hasWorkflow: Boolean(workflow),
    summary: prompt ? summarizeComfyPrompt(prompt) : null,
    prompt,
    parameters: null,
    ...(includeWorkflow ? { workflow } : {})
  };
}

export async function readImageMetadata(filePath, options = {}) {
  const fileStat = await stat(filePath);
  if (VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return readVideoMetadata(filePath, fileStat, options);
  }
  const chunks = await readEmbeddedChunks(filePath, fileStat.size);
  const prompt = parseJsonObject(chunks.promptText);
  const workflow = parseJsonObject(chunks.workflowText);

  let source = null;
  let summary = null;
  if (prompt) {
    source = 'comfyui';
    summary = summarizeComfyPrompt(prompt);
  } else if (chunks.parametersText) {
    source = 'a1111';
    summary = parseA1111Parameters(chunks.parametersText);
  }

  return {
    mediaType: 'image',
    source,
    format: chunks.format,
    width: chunks.width,
    height: chunks.height,
    fileSize: fileStat.size,
    modifiedAt: fileStat.mtimeMs,
    hasWorkflow: Boolean(workflow),
    summary,
    prompt,
    parameters: chunks.parametersText,
    ...(options.includeWorkflow ? { workflow } : {})
  };
}

// The graph to open in the ComfyUI editor: the UI workflow when embedded,
// otherwise the API prompt (ComfyUI can lay that out itself). Null when the
// file carries neither.
export async function readEmbeddedWorkflow(filePath, options = {}) {
  const metadata = await readImageMetadata(filePath, { ...options, includeWorkflow: true });
  const name = path.basename(filePath, path.extname(filePath));
  if (metadata.workflow && typeof metadata.workflow === 'object') {
    return { format: 'ui', name, workflow: metadata.workflow };
  }
  if (metadata.prompt && typeof metadata.prompt === 'object') {
    return { format: 'api', name, workflow: metadata.prompt };
  }
  return null;
}
