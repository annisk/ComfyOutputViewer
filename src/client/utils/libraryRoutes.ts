import type { ImageLibrary } from '../types';
import { encodeImagePath } from './images';

// Ids of files in ComfyUI's input folder carry this prefix (the server adds it),
// so they never collide with output paths.
export const INPUT_ID_PREFIX = '@input/';

// Where each library's grid lives.
export const LIBRARY_BASE_PATH: Record<ImageLibrary, string> = {
  output: '/',
  input: '/inputs'
};

// Each image has its own viewer URL under these prefixes, e.g.
// /view/subfolder/ComfyUI_00001_.png or /inputs/view/example.png.
const VIEW_PREFIX: Record<ImageLibrary, string> = {
  output: '/view/',
  input: '/inputs/view/'
};

export function libraryOfImageId(id: string): ImageLibrary {
  return id.startsWith(INPUT_ID_PREFIX) ? 'input' : 'output';
}

/** The path of an image inside its folder (the id without the input-folder prefix). */
export function imageRelativePath(id: string): string {
  return id.startsWith(INPUT_ID_PREFIX) ? id.slice(INPUT_ID_PREFIX.length) : id;
}

/** The viewer URL for an image id. */
export function buildImageViewPath(id: string): string {
  return `${VIEW_PREFIX[libraryOfImageId(id)]}${encodeImagePath(imageRelativePath(id))}`;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The image id a viewer URL points at, or null when the URL is not a viewer URL of `library`. */
export function parseImageViewPath(library: ImageLibrary, pathname: string): string | null {
  const prefix = VIEW_PREFIX[library];
  if (!pathname.startsWith(prefix)) return null;
  const relPath = pathname
    .slice(prefix.length)
    .split('/')
    .filter(Boolean)
    .map(decodeSegment)
    .join('/');
  if (!relPath) return null;
  return library === 'input' ? `${INPUT_ID_PREFIX}${relPath}` : relPath;
}

/** True when `pathname` is the library's grid or one of its viewer URLs (for tab highlighting). */
export function isLibraryPath(library: ImageLibrary, pathname: string): boolean {
  if (library === 'input') {
    return pathname === '/inputs' || pathname.startsWith('/inputs/');
  }
  return pathname === '/' || pathname.startsWith(VIEW_PREFIX.output);
}
