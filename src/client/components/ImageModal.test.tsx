import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImageItem, ModalTool } from '../types';
import ImageModal from './ImageModal';

const apiMock = vi.fn();
const navigateMock = vi.fn();

vi.mock('../lib/api', () => ({
  api: (...args: unknown[]) => apiMock(...args)
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock
  };
});

vi.mock('react-zoom-pan-pinch', async () => {
  const React = await import('react');
  const TransformWrapper = React.forwardRef(
    (
      {
        children,
        onInit
      }: {
        children: ReactNode;
        onInit?: () => void;
      },
      ref
    ) => {
      React.useImperativeHandle(ref, () => ({
        zoomIn: vi.fn(),
        zoomOut: vi.fn(),
        zoomToElement: vi.fn(),
        resetTransform: vi.fn(),
        instance: {
          wrapperComponent: null,
          contentComponent: null
        },
        state: {
          scale: 1,
          positionX: 0,
          positionY: 0
        }
      }));
      React.useEffect(() => {
        onInit?.();
      }, [onInit]);
      return <div>{children}</div>;
    }
  );
  TransformWrapper.displayName = 'TransformWrapperMock';

  return {
    TransformWrapper,
    TransformComponent: ({ children }: { children: ReactNode }) => <div>{children}</div>
  };
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const buildImage = (id: string): ImageItem => ({
  id,
  name: id.split('/').pop() || id,
  url: `/images/${id}`,
  favorite: false,
  hidden: false,
  rating: 0,
  tags: [],
  createdMs: 0,
  mtimeMs: 0,
  size: 0
});

const buildPromptData = (imagePath: string) => ({
  imagePath,
  jobId: 1,
  workflowId: 12,
  promptData: {
    workflowId: 12,
    inputJson: {
      prompt: `prompt for ${imagePath}`
    }
  },
  createdAt: Date.now()
});

const buildMetadata = () => ({
  source: 'comfyui',
  format: 'png',
  width: 1024,
  height: 768,
  fileSize: 2048,
  modifiedAt: Date.now(),
  hasWorkflow: true,
  summary: {
    positive: ['a cat in space'],
    negative: ['blurry'],
    models: [{ type: 'Checkpoint', name: 'sdxl_base.safetensors' }],
    loras: [{ name: 'detail.safetensors', strengthModel: 0.8, strengthClip: 0.6 }],
    samplers: [
      { nodeId: '3', classType: 'KSampler', seed: 42, steps: 30, cfg: 7, sampler: 'euler', scheduler: 'normal', denoise: 1 }
    ],
    guidance: null,
    latentSize: { width: 1024, height: 1024, batchSize: 1 }
  },
  prompt: { '3': { class_type: 'KSampler', inputs: {} } },
  parameters: null
});

type RenderParams = {
  image: ImageItem;
  modalTool?: ModalTool;
};

const renderModal = ({ image, modalTool = null }: RenderParams) =>
  render(
    <ImageModal
      image={image}
      index={0}
      total={1}
      modalTool={modalTool}
      availableTags={[]}
      onUpdateTags={() => {}}
      onToggleTags={() => {}}
      onToggleRating={() => {}}
      onTogglePrompt={() => {}}
      onToggleFavorite={() => {}}
      onToggleHidden={() => {}}
      onRate={() => {}}
      onDelete={() => {}}
      onClose={() => {}}
      onPrev={() => {}}
      onNext={() => {}}
    />
  );

describe('ImageModal prompt loading', () => {
  beforeEach(() => {
    apiMock.mockReset();
    navigateMock.mockReset();
  });

  it('aborts stale prompt requests when switching images', async () => {
    const firstImage = buildImage('set-one/first.png');
    const secondImage = buildImage('set-two/second.png');
    const firstDeferred = createDeferred<ReturnType<typeof buildPromptData>>();
    const secondDeferred = createDeferred<ReturnType<typeof buildPromptData>>();
    let firstSignal: AbortSignal | undefined;
    let secondSignal: AbortSignal | undefined;

    apiMock.mockImplementation((path: string, options?: { signal?: AbortSignal }) => {
      if (path.includes(encodeURIComponent(firstImage.id))) {
        firstSignal = options?.signal;
        return firstDeferred.promise;
      }
      if (path.includes(encodeURIComponent(secondImage.id))) {
        secondSignal = options?.signal;
        return secondDeferred.promise;
      }
      throw new Error(`Unexpected API path: ${path}`);
    });

    const view = renderModal({ image: firstImage });

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledTimes(1);
    });

    view.rerender(
      <ImageModal
        image={secondImage}
        index={0}
        total={1}
        modalTool={null}
        availableTags={[]}
        onUpdateTags={() => {}}
        onToggleTags={() => {}}
        onToggleRating={() => {}}
        onTogglePrompt={() => {}}
        onToggleFavorite={() => {}}
        onToggleHidden={() => {}}
        onRate={() => {}}
        onDelete={() => {}}
        onClose={() => {}}
        onPrev={() => {}}
        onNext={() => {}}
      />
    );

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledTimes(2);
      expect(firstSignal?.aborted).toBe(true);
      expect(secondSignal?.aborted).toBe(false);
    });

    secondDeferred.resolve(buildPromptData(secondImage.id));

    await waitFor(() => {
      expect(screen.getByLabelText('View prompt data')).toBeInTheDocument();
    });

    firstDeferred.resolve(buildPromptData(firstImage.id));

    await waitFor(() => {
      expect(screen.getByLabelText('View prompt data')).toBeInTheDocument();
    });
  });

  it('retries prompt loading when prompt panel is opened after a silent preload failure', async () => {
    const image = buildImage('set-one/retry.png');
    let callCount = 0;
    const capturedSignals: AbortSignal[] = [];

    apiMock.mockImplementation((path: string, options?: { signal?: AbortSignal }) => {
      if (!path.includes(encodeURIComponent(image.id))) {
        throw new Error(`Unexpected API path: ${path}`);
      }
      if (path.endsWith('/metadata')) {
        return Promise.resolve(buildMetadata());
      }
      if (options?.signal) {
        capturedSignals.push(options.signal);
      }
      callCount += 1;
      if (callCount === 1) {
        return Promise.reject(new Error('No prompt data found'));
      }
      return Promise.resolve(buildPromptData(image.id));
    });

    const view = renderModal({ image, modalTool: null });

    await waitFor(() => {
      expect(callCount).toBe(1);
      expect(screen.queryByText('No prompt data found')).not.toBeInTheDocument();
    });

    view.rerender(
      <ImageModal
        image={image}
        index={0}
        total={1}
        modalTool="prompt"
        availableTags={[]}
        onUpdateTags={() => {}}
        onToggleTags={() => {}}
        onToggleRating={() => {}}
        onTogglePrompt={() => {}}
        onToggleFavorite={() => {}}
        onToggleHidden={() => {}}
        onRate={() => {}}
        onDelete={() => {}}
        onClose={() => {}}
        onPrev={() => {}}
        onNext={() => {}}
      />
    );

    await waitFor(() => {
      expect(callCount).toBe(2);
    });

    await waitFor(() => {
      expect(screen.getByLabelText('Image info')).toBeInTheDocument();
      expect(screen.getByLabelText('View prompt data')).toBeInTheDocument();
    });

    expect(capturedSignals).toHaveLength(2);
    expect(capturedSignals[1].aborted).toBe(false);
  });

  it('shows the info button even when the image has no app job prompt data', async () => {
    const image = buildImage('plain/no-job.png');
    apiMock.mockImplementation(() => Promise.reject(new Error('No prompt data found for this image')));

    renderModal({ image });

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalled();
    });
    expect(screen.getByLabelText('View prompt data')).toBeInTheDocument();
  });

  it('shows embedded generation metadata in the info panel', async () => {
    const image = buildImage('set-one/meta.png');
    apiMock.mockImplementation((path: string) => {
      if (path === `/api/images/${encodeURIComponent(image.id)}/metadata`) {
        return Promise.resolve(buildMetadata());
      }
      return Promise.reject(new Error('No prompt data found for this image'));
    });

    renderModal({ image, modalTool: 'prompt' });

    await waitFor(() => {
      expect(screen.getByText('a cat in space')).toBeInTheDocument();
    });
    expect(screen.getByText('blurry')).toBeInTheDocument();
    expect(screen.getByText('sdxl_base.safetensors')).toBeInTheDocument();
    expect(screen.getByText('detail.safetensors')).toBeInTheDocument();
    expect(screen.getByText('model 0.8 · clip 0.6')).toBeInTheDocument();
    expect(screen.getByText('euler')).toBeInTheDocument();
    expect(screen.getByText('1024 × 768')).toBeInTheDocument();
    expect(screen.queryByText('No prompt data found for this image')).not.toBeInTheDocument();
  });

  it('says so when an image has no embedded metadata', async () => {
    const image = buildImage('set-one/bare.png');
    apiMock.mockImplementation((path: string) => {
      if (path.endsWith('/metadata')) {
        return Promise.resolve({ ...buildMetadata(), source: null, summary: null, prompt: null });
      }
      return Promise.reject(new Error('No prompt data found for this image'));
    });

    renderModal({ image, modalTool: 'prompt' });

    await waitFor(() => {
      expect(screen.getByText('No generation metadata is embedded in this image.')).toBeInTheDocument();
    });
  });

  it('saves the workflow to ComfyUI, then points the new tab at ComfyUI', async () => {
    window.localStorage.setItem('cov_comfyui_url', 'http://gpu-box:8188');
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, path: 'from-viewer/set-one - first.json' }), { status: 200 }));
    apiMock.mockReturnValue(new Promise(() => {}));

    renderModal({ image: buildImage('set-one/first.png') });
    fireEvent.click(screen.getByRole('button', { name: 'Send workflow to ComfyUI' }));

    await waitFor(() => {
      expect(tab.location.href).toBe('http://gpu-box:8188/');
    });
    expect(openSpy).toHaveBeenCalledWith('', '_blank');
    expect(tab.opener).toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith('/api/images/set-one/first.png/send-to-comfy', { method: 'POST' });
    expect(screen.getByRole('status')).toHaveTextContent('from-viewer/set-one - first.json');

    openSpy.mockRestore();
    fetchSpy.mockRestore();
    window.localStorage.removeItem('cov_comfyui_url');
  });

  it('closes the new tab and shows the error when the save fails', async () => {
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ error: 'No workflow is embedded in this file.' }), { status: 404 }));
    apiMock.mockReturnValue(new Promise(() => {}));

    renderModal({ image: buildImage('set-one/bare.png') });
    fireEvent.click(screen.getByRole('button', { name: 'Send workflow to ComfyUI' }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('No workflow is embedded in this file.');
    });
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe('');

    openSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it('shows the file name and its folder in the top bar', () => {
    apiMock.mockReturnValue(new Promise(() => {}));
    renderModal({ image: buildImage('set-one/first.png') });

    const name = screen.getByTestId('image-modal-name');
    expect(name).toHaveTextContent('set-one/first.png');
    expect(name).toHaveAttribute('title', 'set-one/first.png');
  });
});

