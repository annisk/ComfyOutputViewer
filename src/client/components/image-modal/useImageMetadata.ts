import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

export type ImageModelEntry = { type: string; name: string };

export type ImageLoraEntry = {
  name: string;
  strengthModel: number | null;
  strengthClip: number | null;
};

export type ImageSamplerEntry = {
  nodeId: string | null;
  classType: string | null;
  seed?: number | string;
  steps?: number | string;
  cfg?: number | string;
  sampler?: string;
  scheduler?: string;
  denoise?: number | string;
};

export type ImageMetadataSummary = {
  positive: string[];
  negative: string[];
  models: ImageModelEntry[];
  loras: ImageLoraEntry[];
  samplers: ImageSamplerEntry[];
  guidance: number | null;
  latentSize: { width: number; height: number; batchSize: number | null } | null;
};

export type ImageMetadata = {
  mediaType?: 'image' | 'video';
  source: 'comfyui' | 'a1111' | null;
  format: string | null;
  width: number | null;
  height: number | null;
  /** Videos only: length in seconds and frames per second. */
  duration?: number | null;
  frameRate?: number | null;
  fileSize: number;
  modifiedAt: number;
  hasWorkflow: boolean;
  summary: ImageMetadataSummary | null;
  prompt: Record<string, unknown> | null;
  parameters: string | null;
};

export type UseImageMetadataResult = {
  metadata: ImageMetadata | null;
  metadataLoading: boolean;
  metadataError: string | null;
};

// Loads the generation metadata embedded in the image file. Only fetches while
// `enabled` is true (the info panel is open) and refetches when the image changes.
export function useImageMetadata(imageId: string, enabled: boolean): UseImageMetadataResult {
  const [state, setState] = useState<{ imageId: string | null } & UseImageMetadataResult>({
    imageId: null,
    metadata: null,
    metadataLoading: false,
    metadataError: null
  });

  useEffect(() => {
    if (!enabled) return;
    if (state.imageId === imageId && (state.metadata || state.metadataError)) return;
    const controller = new AbortController();
    setState({ imageId, metadata: null, metadataLoading: true, metadataError: null });
    api<ImageMetadata>(`/api/images/${encodeURIComponent(imageId)}/metadata`, {
      signal: controller.signal
    })
      .then((metadata) => {
        if (controller.signal.aborted) return;
        setState({ imageId, metadata, metadataLoading: false, metadataError: null });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setState({
          imageId,
          metadata: null,
          metadataLoading: false,
          metadataError: err instanceof Error ? err.message : 'Failed to read image metadata'
        });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, imageId]);

  if (state.imageId !== imageId) {
    return { metadata: null, metadataLoading: enabled, metadataError: null };
  }
  return {
    metadata: state.metadata,
    metadataLoading: state.metadataLoading,
    metadataError: state.metadataError
  };
}
