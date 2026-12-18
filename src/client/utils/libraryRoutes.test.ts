import { describe, expect, it } from 'vitest';
import {
  buildImageViewPath,
  imageRelativePath,
  isLibraryPath,
  libraryOfImageId,
  parseImageViewPath
} from './libraryRoutes';

describe('libraryRoutes', () => {
  it('builds viewer URLs for output and input images', () => {
    expect(buildImageViewPath('a.png')).toBe('/view/a.png');
    expect(buildImageViewPath('2026-01-05/my image #1.png')).toBe('/view/2026-01-05/my%20image%20%231.png');
    expect(buildImageViewPath('@input/masks/pose.png')).toBe('/inputs/view/masks/pose.png');
  });

  it('parses viewer URLs back to image ids', () => {
    expect(parseImageViewPath('output', '/view/2026-01-05/my%20image%20%231.png')).toBe('2026-01-05/my image #1.png');
    expect(parseImageViewPath('input', '/inputs/view/masks/pose.png')).toBe('@input/masks/pose.png');
    expect(parseImageViewPath('output', '/')).toBeNull();
    expect(parseImageViewPath('output', '/view/')).toBeNull();
    expect(parseImageViewPath('output', '/inputs/view/a.png')).toBeNull();
    expect(parseImageViewPath('input', '/view/a.png')).toBeNull();
  });

  it('round-trips ids through viewer URLs', () => {
    for (const id of ['a.png', 'sub/dir/b c.webp', '@input/x%y.png', 'weird?name&.png']) {
      const library = libraryOfImageId(id);
      expect(parseImageViewPath(library, buildImageViewPath(id))).toBe(id);
    }
  });

  it('strips the input prefix for display and matches tab paths', () => {
    expect(imageRelativePath('@input/a/b.png')).toBe('a/b.png');
    expect(imageRelativePath('a/b.png')).toBe('a/b.png');
    expect(isLibraryPath('output', '/')).toBe(true);
    expect(isLibraryPath('output', '/view/a.png')).toBe(true);
    expect(isLibraryPath('output', '/workflows')).toBe(false);
    expect(isLibraryPath('input', '/inputs')).toBe(true);
    expect(isLibraryPath('input', '/inputs/view/a.png')).toBe(true);
    expect(isLibraryPath('input', '/')).toBe(false);
  });
});
