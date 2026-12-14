import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractVideoPromptFromTags,
  findLabeledJson,
  scanVideoBuffer,
  parseA1111Parameters,
  readEmbeddedWorkflow,
  readImageMetadata,
  readPngInfo,
  summarizeComfyPrompt
} from './imageMetadata.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7YxYQAAAAASUVORK5CYII=',
  'base64'
);

// CRCs are not checked by the reader, so zeros are fine here.
function chunk(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, data, Buffer.alloc(4)]);
}

function textChunk(keyword, text) {
  return chunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')]));
}

function itxtChunk(keyword, text, compressed = false) {
  const body = compressed ? deflateSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8');
  return chunk(
    'iTXt',
    Buffer.concat([
      Buffer.from(keyword, 'latin1'),
      Buffer.from([0, compressed ? 1 : 0, 0]),
      Buffer.from([0]), // empty language tag
      Buffer.from([0]), // empty translated keyword
      body
    ])
  );
}

// Inserts extra chunks right after IHDR (signature 8 bytes + IHDR 25 bytes).
function pngWithChunks(...chunks) {
  return Buffer.concat([PNG_1X1.subarray(0, 33), ...chunks, PNG_1X1.subarray(33)]);
}

const SDXL_GRAPH = {
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl_base.safetensors' } },
  10: {
    class_type: 'LoraLoader',
    inputs: { lora_name: 'detail.safetensors', strength_model: 0.8, strength_clip: 0.6, model: ['4', 0], clip: ['4', 1] }
  },
  6: { class_type: 'CLIPTextEncode', inputs: { text: 'a cat in space', clip: ['10', 1] } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['10', 1] } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  3: {
    class_type: 'KSampler',
    inputs: {
      seed: 42,
      steps: 30,
      cfg: 7,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['10', 0],
      positive: ['6', 0],
      negative: ['7', 0],
      latent_image: ['5', 0]
    }
  }
};

const FLUX_GRAPH = {
  1: { class_type: 'UNETLoader', inputs: { unet_name: 'flux1-dev.safetensors', weight_dtype: 'default' } },
  2: { class_type: 'DualCLIPLoader', inputs: { clip_name1: 't5xxl.safetensors', clip_name2: 'clip_l.safetensors', type: 'flux' } },
  3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
  20: {
    class_type: 'Power Lora Loader (rgthree)',
    inputs: {
      lora_1: { on: true, lora: 'style.safetensors', strength: 0.9 },
      lora_2: { on: false, lora: 'off.safetensors', strength: 1 },
      model: ['1', 0],
      clip: ['2', 0]
    }
  },
  30: { class_type: 'PrimitiveString', inputs: { value: 'portrait of a fox' } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: ['30', 0], clip: ['20', 1] } },
  26: { class_type: 'FluxGuidance', inputs: { guidance: 3.5, conditioning: ['6', 0] } },
  22: { class_type: 'BasicGuider', inputs: { model: ['20', 0], conditioning: ['26', 0] } },
  40: { class_type: 'Seed (rgthree)', inputs: { seed: 123456 } },
  25: { class_type: 'RandomNoise', inputs: { noise_seed: ['40', 0] } },
  16: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
  17: { class_type: 'BasicScheduler', inputs: { scheduler: 'simple', steps: 20, denoise: 1, model: ['20', 0] } },
  27: { class_type: 'EmptySD3LatentImage', inputs: { width: 896, height: 1152, batch_size: 1 } },
  13: {
    class_type: 'SamplerCustomAdvanced',
    inputs: { noise: ['25', 0], guider: ['22', 0], sampler: ['16', 0], sigmas: ['17', 0], latent_image: ['27', 0] }
  }
};

describe('summarizeComfyPrompt', () => {
  it('extracts prompts, models, LoRAs and sampler settings from a KSampler graph', () => {
    expect(summarizeComfyPrompt(SDXL_GRAPH)).toEqual({
      positive: ['a cat in space'],
      negative: ['blurry'],
      models: [{ type: 'Checkpoint', name: 'sdxl_base.safetensors' }],
      loras: [{ name: 'detail.safetensors', strengthModel: 0.8, strengthClip: 0.6 }],
      samplers: [
        {
          nodeId: '3',
          classType: 'KSampler',
          seed: 42,
          steps: 30,
          cfg: 7,
          sampler: 'euler',
          scheduler: 'normal',
          denoise: 1
        }
      ],
      guidance: null,
      latentSize: { width: 1024, height: 1024, batchSize: 1 }
    });
  });

  it('follows SamplerCustomAdvanced, linked primitives, Flux guidance and rgthree LoRAs', () => {
    const summary = summarizeComfyPrompt(FLUX_GRAPH);
    expect(summary.positive).toEqual(['portrait of a fox']);
    expect(summary.negative).toEqual([]);
    expect(summary.models).toEqual([
      { type: 'Diffusion model', name: 'flux1-dev.safetensors' },
      { type: 'Text encoder', name: 't5xxl.safetensors' },
      { type: 'Text encoder', name: 'clip_l.safetensors' },
      { type: 'VAE', name: 'ae.safetensors' }
    ]);
    expect(summary.loras).toEqual([{ name: 'style.safetensors', strengthModel: 0.9, strengthClip: 0.9 }]);
    expect(summary.samplers[0]).toMatchObject({ seed: 123456, steps: 20, sampler: 'euler', scheduler: 'simple', denoise: 1 });
    expect(summary.guidance).toBe(3.5);
    expect(summary.latentSize).toEqual({ width: 896, height: 1152, batchSize: 1 });
  });

  it('follows the matching branch through nodes carrying both positive and negative', () => {
    const graph = {
      6: { class_type: 'CLIPTextEncode', inputs: { text: 'pos text' } },
      7: { class_type: 'CLIPTextEncode', inputs: { text: 'neg text' } },
      12: { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['6', 0], negative: ['7', 0], strength: 1 } },
      3: {
        class_type: 'KSampler',
        inputs: { seed: 1, positive: ['12', 0], negative: ['12', 1], latent_image: ['5', 0] }
      }
    };
    const summary = summarizeComfyPrompt(graph);
    expect(summary.positive).toEqual(['pos text']);
    expect(summary.negative).toEqual(['neg text']);
  });
});

describe('parseA1111Parameters', () => {
  it('parses prompts, settings and inline LoRAs', () => {
    const text =
      'masterpiece, a dog <lora:cute:0.7>\n' +
      'Negative prompt: lowres, bad hands\n' +
      'Steps: 25, Sampler: DPM++ 2M, Schedule type: Karras, CFG scale: 6, Seed: 99, Size: 832x1216, ' +
      'Model: juggernaut, Lora hashes: "cute: 123, x: 4", Version: f1';
    const summary = parseA1111Parameters(text);
    expect(summary.positive).toEqual(['masterpiece, a dog <lora:cute:0.7>']);
    expect(summary.negative).toEqual(['lowres, bad hands']);
    expect(summary.models).toEqual([{ type: 'Checkpoint', name: 'juggernaut' }]);
    expect(summary.loras).toEqual([{ name: 'cute', strengthModel: 0.7, strengthClip: null }]);
    expect(summary.samplers[0]).toMatchObject({ seed: 99, steps: 25, cfg: 6, sampler: 'DPM++ 2M', scheduler: 'Karras' });
    expect(summary.latentSize).toEqual({ width: 832, height: 1216, batchSize: null });
  });
});

describe('file readers', () => {
  const tempRoots = [];

  afterEach(async () => {
    await Promise.all(tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  async function writeTemp(name, data) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cov-meta-'));
    tempRoots.push(root);
    const filePath = path.join(root, name);
    await fs.writeFile(filePath, data);
    return filePath;
  }

  it('reads tEXt and compressed iTXt chunks from PNGs', async () => {
    const filePath = await writeTemp(
      'a.png',
      pngWithChunks(textChunk('prompt', JSON.stringify(SDXL_GRAPH)), itxtChunk('workflow', '{"nodes":["é"]}', true))
    );
    const info = await readPngInfo(filePath);
    expect(info.width).toBe(1);
    expect(info.height).toBe(1);
    expect(JSON.parse(info.text.prompt)).toEqual(JSON.parse(JSON.stringify(SDXL_GRAPH)));
    expect(info.text.workflow).toBe('{"nodes":["é"]}');
  });

  it('summarizes a ComfyUI PNG end to end', async () => {
    const filePath = await writeTemp('b.png', pngWithChunks(textChunk('prompt', JSON.stringify(SDXL_GRAPH))));
    const metadata = await readImageMetadata(filePath);
    expect(metadata.source).toBe('comfyui');
    expect(metadata.format).toBe('png');
    expect(metadata.hasWorkflow).toBe(false);
    expect(metadata.summary.positive).toEqual(['a cat in space']);
    expect(metadata.prompt['3'].class_type).toBe('KSampler');
  });

  it('falls back to A1111 parameters and reports images without metadata', async () => {
    const a1111 = await writeTemp('c.png', pngWithChunks(textChunk('parameters', 'hello\nSteps: 10, Seed: 5')));
    const parsed = await readImageMetadata(a1111);
    expect(parsed.source).toBe('a1111');
    expect(parsed.summary.positive).toEqual(['hello']);

    const bare = await readImageMetadata(await writeTemp('d.png', PNG_1X1));
    expect(bare.source).toBeNull();
    expect(bare.summary).toBeNull();
    expect(bare.fileSize).toBe(PNG_1X1.length);
  });

  it('finds ComfyUI EXIF-style prompt JSON in non-PNG files', async () => {
    const payload = Buffer.concat([
      Buffer.from('RIFF....WEBPEXIF\0\0'),
      Buffer.from(`prompt:${JSON.stringify(SDXL_GRAPH)}`),
      Buffer.from([0]),
      Buffer.from('workflow:{"nodes":[{"title":"has } brace"}]}'),
      Buffer.from([0])
    ]);
    expect(JSON.parse(findLabeledJson(payload, 'workflow'))).toEqual({ nodes: [{ title: 'has } brace' }] });

    const metadata = await readImageMetadata(await writeTemp('e.webp', payload));
    expect(metadata.source).toBe('comfyui');
    expect(metadata.hasWorkflow).toBe(true);
    expect(metadata.summary.samplers[0].seed).toBe(42);
  });

  it('returns the UI workflow for ComfyUI, falling back to the API prompt', async () => {
    const withWorkflow = await writeTemp(
      'wf.png',
      pngWithChunks(textChunk('prompt', JSON.stringify(SDXL_GRAPH)), textChunk('workflow', '{"nodes":[{"id":1}],"links":[]}'))
    );
    expect(await readEmbeddedWorkflow(withWorkflow)).toEqual({
      format: 'ui',
      name: 'wf',
      workflow: { nodes: [{ id: 1 }], links: [] }
    });
    expect((await readImageMetadata(withWorkflow)).workflow).toBeUndefined();

    const promptOnly = await writeTemp('api.png', pngWithChunks(textChunk('prompt', JSON.stringify(SDXL_GRAPH))));
    const api = await readEmbeddedWorkflow(promptOnly);
    expect(api.format).toBe('api');
    expect(api.workflow['3'].class_type).toBe('KSampler');

    expect(await readEmbeddedWorkflow(await writeTemp('none.png', PNG_1X1))).toBeNull();
  });
});

describe('video metadata', () => {
  const tempRoots = [];

  afterEach(async () => {
    await Promise.all(tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  async function writeTemp(name, data) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cov-video-'));
    tempRoots.push(root);
    const filePath = path.join(root, name);
    await fs.writeFile(filePath, data);
    return filePath;
  }

  it('reads core SaveVideo prompt/workflow tags in any case', () => {
    const { prompt, workflow } = extractVideoPromptFromTags({
      PROMPT: JSON.stringify(SDXL_GRAPH),
      workflow: '{"nodes":[]}'
    });
    expect(prompt['3'].class_type).toBe('KSampler');
    expect(workflow).toEqual({ nodes: [] });
  });

  it('unwraps the VideoHelperSuite comment tag', () => {
    const comment = JSON.stringify({ prompt: JSON.stringify(SDXL_GRAPH), workflow: { nodes: [1] } });
    const { prompt, workflow } = extractVideoPromptFromTags({ comment });
    expect(prompt['6'].inputs.text).toBe('a cat in space');
    expect(workflow).toEqual({ nodes: [1] });
  });

  it('finds VHS comments and Matroska tags by scanning raw bytes', () => {
    const vhs = Buffer.concat([
      Buffer.from('....ftypisom....moov..udta..\xa9cmt..data....'),
      Buffer.from(JSON.stringify({ prompt: JSON.stringify(SDXL_GRAPH), workflow: { nodes: [] } }).replace('{"prompt":', '{"prompt": ')),
      Buffer.from('....')
    ]);
    expect(scanVideoBuffer(vhs).prompt['3'].inputs.seed).toBe(42);

    const matroska = Buffer.concat([
      Buffer.from([0x45, 0xa3, 0x86]),
      Buffer.from('PROMPT'),
      Buffer.from([0x44, 0x87, 0x40, 0x10]),
      Buffer.from(JSON.stringify(SDXL_GRAPH)),
      Buffer.from([0])
    ]);
    expect(scanVideoBuffer(matroska).prompt['7'].inputs.text).toBe('blurry');
  });

  it('combines ffprobe stream info with embedded prompt data', async () => {
    const filePath = await writeTemp('clip.mp4', Buffer.from('fake video'));
    const probe = async () => ({
      streams: [
        { codec_type: 'audio' },
        { codec_type: 'video', width: 832, height: 480, avg_frame_rate: '16/1' }
      ],
      format: {
        duration: '5.062500',
        tags: { comment: JSON.stringify({ prompt: JSON.stringify(SDXL_GRAPH), workflow: {} }) }
      }
    });
    const metadata = await readImageMetadata(filePath, { probe });
    expect(metadata).toMatchObject({
      mediaType: 'video',
      source: 'comfyui',
      format: 'mp4',
      width: 832,
      height: 480,
      frameRate: 16,
      duration: 5.0625,
      hasWorkflow: true
    });
    expect(metadata.summary.positive).toEqual(['a cat in space']);
  });

  it('falls back to scanning when ffprobe is unavailable', async () => {
    const filePath = await writeTemp(
      'clip.webm',
      Buffer.concat([Buffer.from('xxPROMPT'), Buffer.from([0x44, 0x87]), Buffer.from(JSON.stringify(SDXL_GRAPH))])
    );
    const metadata = await readImageMetadata(filePath, { probe: async () => null });
    expect(metadata.mediaType).toBe('video');
    expect(metadata.width).toBeNull();
    expect(metadata.summary.samplers[0].steps).toBe(30);

    const bare = await readImageMetadata(await writeTemp('bare.mp4', Buffer.from('nothing here')), {
      probe: async () => null
    });
    expect(bare.source).toBeNull();
    expect(bare.summary).toBeNull();
  });
});
