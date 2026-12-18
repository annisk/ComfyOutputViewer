import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

const { apiMock } = vi.hoisted(() => ({
  apiMock: vi.fn()
}));

vi.mock('../../contexts/TagsContext', () => ({
  useTags: () => ({
    tagCounts: [{ tag: 'portrait', count: 1 }],
    availableTags: ['portrait'],
    updateFromImages: vi.fn()
  })
}));

vi.mock('../../lib/api', () => ({
  api: (...args: unknown[]) => apiMock(...args)
}));

vi.mock('../../lib/imagesApi', () => ({
  setFavorite: vi.fn(async () => ({ ok: true })),
  setHidden: vi.fn(async () => ({ ok: true })),
  setRating: vi.fn(async () => ({ ok: true })),
  setTags: vi.fn(async () => ({ ok: true })),
  deleteImage: vi.fn(async () => ({ ok: true, deleted: 1, blacklisted: 1 })),
  bulkFavorite: vi.fn(async () => ({ ok: true })),
  bulkHidden: vi.fn(async () => ({ ok: true })),
  bulkRating: vi.fn(async () => ({ ok: true })),
  bulkTags: vi.fn(async () => ({ ok: true })),
  bulkDelete: vi.fn(async () => ({ ok: true, deleted: 1, blacklisted: 1 }))
}));

vi.mock('../TopBar', () => ({
  default: React.forwardRef(({ onOpenDrawer }: any, _ref: any) => (
    <button type="button" onClick={onOpenDrawer}>
      open-drawer
    </button>
  ))
}));

vi.mock('../TagDrawer', () => ({
  default: ({ open, onSync }: any) =>
    open ? (
      <button type="button" onClick={onSync}>
        sync-now
      </button>
    ) : null
}));

vi.mock('../Gallery', () => ({
  default: React.memo(
    React.forwardRef(({ images, onSelectImage }: any, _ref: any) =>
      images.length > 0 ? (
        <button type="button" onClick={() => onSelectImage(images[0].id)}>
          open-image
        </button>
      ) : null
    )
  )
}));

vi.mock('../ImageModal', () => ({
  default: ({ image, onClose, onNext }: any) => (
    <div data-testid="modal">
      <span data-testid="modal-image">{image.id}</span>
      <button type="button" onClick={onNext}>
        next-image
      </button>
      <button type="button" onClick={onClose}>
        close-image
      </button>
    </div>
  )
}));

vi.mock('../SlideshowSettingsModal', () => ({
  default: () => null
}));

vi.mock('../SlideshowView', () => ({
  default: () => null
}));

import GalleryWorkspace from './GalleryWorkspace';

function Layout() {
  return (
    <Outlet
      context={{
        themeMode: 'system',
        setThemeMode: vi.fn(),
        goHomeSignal: 0
      }}
    />
  );
}

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

const makeImage = (id: string, createdMs: number) => ({
  id,
  name: id.split('/').pop(),
  url: `/images/${id}`,
  favorite: false,
  hidden: false,
  rating: 0,
  tags: [],
  createdMs,
  mtimeMs: createdMs,
  size: 1
});

// Mirrors the gallery routes in main.tsx: the workspace stays mounted while
// the viewer URL changes.
function renderGallery(initialEntry: string, library: 'output' | 'input' = 'output') {
  const workspace = <GalleryWorkspace library={library} />;
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route element={<Layout />}>
          {library === 'output' ? (
            <Route element={workspace}>
              <Route index element={null} />
              <Route path="view/*" element={null} />
            </Route>
          ) : (
            <Route path="inputs" element={workspace}>
              <Route index element={null} />
              <Route path="view/*" element={null} />
            </Route>
          )}
        </Route>
      </Routes>
      <LocationDisplay />
    </MemoryRouter>
  );
}

describe('GalleryWorkspace', () => {
  it('loads images, syncs, and opens the image modal', async () => {
    apiMock
      .mockResolvedValueOnce({
        images: [
          {
            id: 'img-1',
            name: 'Image 1',
            url: '/images/img-1.png',
            favorite: false,
            hidden: false,
            rating: 0,
            tags: [],
            createdMs: 1,
            mtimeMs: 1,
            size: 1
          }
        ],
        sourceDir: '/source',
        dataDir: '/data'
      })
      .mockResolvedValueOnce({ scanned: 1, copied: 1, thumbnails: 1 })
      .mockResolvedValueOnce({
        images: [
          {
            id: 'img-1',
            name: 'Image 1',
            url: '/images/img-1.png',
            favorite: false,
            hidden: false,
            rating: 0,
            tags: [],
            createdMs: 1,
            mtimeMs: 1,
            size: 1
          }
        ],
        sourceDir: '/source',
        dataDir: '/data'
      });

    renderGallery('/');

    // Wait for images to load — Gallery mock renders the open-image button only when images exist
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'open-image' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'open-drawer' }));
    fireEvent.click(screen.getByRole('button', { name: 'sync-now' }));

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/api/sync', { method: 'POST' });
    });

    fireEvent.click(screen.getByRole('button', { name: 'open-image' }));
    expect(screen.getByTestId('modal')).toBeInTheDocument();
  });

  it('gives each image its own URL and closes the viewer by going back', async () => {
    apiMock.mockReset();
    apiMock.mockResolvedValueOnce({
      images: [makeImage('sub dir/b.png', 2), makeImage('a.png', 1)],
      sourceDir: '/source',
      dataDir: '/data'
    });

    renderGallery('/');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'open-image' })).toBeInTheDocument();
    });

    // Newest first: "sub dir/b.png" is the first card.
    fireEvent.click(screen.getByRole('button', { name: 'open-image' }));
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/view/sub%20dir/b.png');
    });
    expect(screen.getByTestId('modal-image')).toHaveTextContent('sub dir/b.png');

    fireEvent.click(screen.getByRole('button', { name: 'next-image' }));
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/view/a.png');
    });

    fireEvent.click(screen.getByRole('button', { name: 'close-image' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/');
    });
    expect(screen.queryByTestId('modal')).not.toBeInTheDocument();
  });

  it('opens the image named in the URL directly', async () => {
    apiMock.mockReset();
    apiMock.mockResolvedValueOnce({
      images: [makeImage('sub dir/b.png', 2), makeImage('a.png', 1)],
      sourceDir: '/source',
      dataDir: '/data'
    });

    renderGallery('/view/a.png');

    await waitFor(() => {
      expect(screen.getByTestId('modal-image')).toHaveTextContent('a.png');
    });

    // Opened by link: closing goes to the grid without leaving the app.
    fireEvent.click(screen.getByRole('button', { name: 'close-image' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/');
    });
  });

  it('looks up a linked image missing from the list, and returns to the grid when it does not exist', async () => {
    apiMock.mockReset();
    apiMock.mockImplementation(async (url: string) => {
      if (url === '/api/images') {
        return { images: [makeImage('a.png', 1)], sourceDir: '/source', dataDir: '/data' };
      }
      if (url === `/api/images/${encodeURIComponent('new.png')}`) {
        return makeImage('new.png', 3);
      }
      throw new Error('Image not found');
    });

    const first = renderGallery('/view/new.png');
    await waitFor(() => {
      expect(screen.getByTestId('modal-image')).toHaveTextContent('new.png');
    });
    first.unmount();

    renderGallery('/view/missing.png');
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/');
    });
    expect(screen.queryByTestId('modal')).not.toBeInTheDocument();
  });

  it('lists the input folder in the Inputs tab with its own viewer URLs', async () => {
    apiMock.mockReset();
    apiMock.mockResolvedValueOnce({
      images: [{ ...makeImage('@input/pose.png', 1), url: '/input-images/pose.png' }],
      sourceDir: '/comfy/input',
      dataDir: '/data'
    });

    renderGallery('/inputs', 'input');
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/api/images?source=input');
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'open-image' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'open-image' }));
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/inputs/view/pose.png');
    });
    expect(screen.getByTestId('modal-image')).toHaveTextContent('@input/pose.png');
  });
});
