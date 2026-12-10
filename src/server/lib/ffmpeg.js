import { execFile, spawn } from 'node:child_process';

// Thin wrappers around the ffmpeg/ffprobe binaries used for video thumbnails
// and video metadata. Both are optional: when missing, videos still list and
// play, they just have no server thumbnail and less metadata.

const FFMPEG_PATH = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE_PATH = process.env.FFPROBE_PATH || 'ffprobe';

const availability = new Map();

function checkBinary(binary) {
  if (!availability.has(binary)) {
    availability.set(
      binary,
      new Promise((resolve) => {
        execFile(binary, ['-version'], { timeout: 10_000 }, (err) => {
          if (err) {
            console.warn(`${binary} not found; video thumbnails/metadata will be limited.`);
            resolve(false);
          } else {
            resolve(true);
          }
        });
      })
    );
  }
  return availability.get(binary);
}

export function isFfmpegAvailable() {
  return checkBinary(FFMPEG_PATH);
}

export function isFfprobeAvailable() {
  return checkBinary(FFPROBE_PATH);
}

// Returns the first frame of a video as a PNG buffer, or null if ffmpeg is unavailable.
export async function extractVideoFrame(filePath, { timeoutMs = 60_000 } = {}) {
  if (!(await isFfmpegAvailable())) return null;
  return new Promise((resolve, reject) => {
    const child = spawn(
      FFMPEG_PATH,
      ['-v', 'error', '-i', filePath, '-frames:v', '1', '-an', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const chunks = [];
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`ffmpeg timed out reading ${filePath}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const buffer = Buffer.concat(chunks);
      if (code === 0 && buffer.length > 0) resolve(buffer);
      else reject(new Error(`ffmpeg could not read a frame from ${filePath}: ${stderr.trim() || `exit ${code}`}`));
    });
  });
}

// Returns ffprobe's JSON (format + streams), or null if ffprobe is unavailable.
export async function probeVideo(filePath) {
  if (!(await isFfprobeAvailable())) return null;
  return new Promise((resolve, reject) => {
    execFile(
      FFPROBE_PATH,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 30_000, maxBuffer: 128 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        try {
          resolve(JSON.parse(stdout));
        } catch (parseErr) {
          reject(parseErr);
        }
      }
    );
  });
}
