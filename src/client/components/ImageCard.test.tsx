import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ImageCard from './ImageCard';
import type { ImageItem } from '../types';

const image: ImageItem = {
  id: 'img-1',
  name: 'Sample',
  url: '/images/full.png',
  thumbUrl: '/images/thumb.png',
  favorite: false,
  hidden: false,
  rating: 3,
  tags: ['portrait'],
  createdMs: 1,
  mtimeMs: 1,
  size: 1
};

describe('ImageCard', () => {
  it('selects card and toggles favorite/hidden actions', () => {
    const onSelectImage = vi.fn();
    const onToggleFavorite = vi.fn();
    const onToggleHidden = vi.fn();
    const onImageLoad = vi.fn();
    render(
      <ImageCard
        image={image}
        tileSize={180}
        tileFit="cover"
        selected={false}
        multiSelect={false}
        onSelectImage={onSelectImage}
        onToggleFavorite={onToggleFavorite}
        onToggleHidden={onToggleHidden}
        onImageLoad={onImageLoad}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /favorite/i }));
    fireEvent.click(screen.getByRole('button', { name: /hide/i }));
    fireEvent.click(screen.getByRole('button', { name: /sample/i }));

    expect(onToggleFavorite).toHaveBeenCalledWith(image);
    expect(onToggleHidden).toHaveBeenCalledWith(image);
    expect(onSelectImage).toHaveBeenCalledWith('img-1', { shiftKey: false });
  });

  it('falls back to original image when thumbnail fails', () => {
    const { container } = render(
      <ImageCard
        image={image}
        tileSize={180}
        tileFit="cover"
        selected={false}
        multiSelect={false}
        onSelectImage={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleHidden={vi.fn()}
        onImageLoad={vi.fn()}
      />
    );
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toContain('/images/thumb.png');

    fireEvent.error(img as HTMLImageElement);

    expect(img?.getAttribute('src')).toContain('/images/full.png');
  });

  it('marks videos and shows their server thumbnail', () => {
    const { container } = render(
      <ImageCard
        image={{ ...image, id: 'clip.mp4', name: 'clip.mp4', url: '/images/clip.mp4', thumbUrl: '/images/.thumbs/clip.mp4.jpg', mediaType: 'video' }}
        tileSize={180}
        tileFit="cover"
        selected={false}
        multiSelect={false}
        onSelectImage={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleHidden={vi.fn()}
        onImageLoad={vi.fn()}
      />
    );
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/images/.thumbs/clip.mp4.jpg');
    expect(screen.getByLabelText('Video')).toBeInTheDocument();

    // A failed video thumbnail falls back to a <video> preview, never the video as an <img>.
    fireEvent.error(img as HTMLImageElement);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('video')?.getAttribute('src')).toBe('/images/clip.mp4#t=0.1');
  });

  it('uses a video element as the preview when a video has no thumbnail', () => {
    const { container } = render(
      <ImageCard
        image={{ ...image, id: 'clip.webm', name: 'clip.webm', url: '/images/clip.webm', thumbUrl: undefined, mediaType: 'video' }}
        tileSize={180}
        tileFit="cover"
        selected={false}
        multiSelect={false}
        onSelectImage={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleHidden={vi.fn()}
        onImageLoad={vi.fn()}
      />
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('video')?.getAttribute('src')).toBe('/images/clip.webm#t=0.1');
  });
});
