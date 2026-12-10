import { X } from 'lucide-react';
import { Button } from '../ui/button';
import type { PromptData } from './useImagePromptData';
import type { ImageMetadata } from './useImageMetadata';
import ImageMetadataDetails from './ImageMetadataDetails';

type ImagePromptOverlayProps = {
  imageName: string;
  promptData: PromptData | null;
  promptLoading: boolean;
  promptError: string | null;
  promptJson: Record<string, unknown> | null;
  promptWorkflowId: number | null;
  metadata: ImageMetadata | null;
  metadataLoading: boolean;
  metadataError: string | null;
  onLoadWorkflow: () => void;
  onClosePrompt: () => void;
};

export default function ImagePromptOverlay({
  imageName,
  promptData,
  promptLoading,
  promptError,
  promptJson,
  promptWorkflowId,
  metadata,
  metadataLoading,
  metadataError,
  onLoadWorkflow,
  onClosePrompt
}: ImagePromptOverlayProps) {
  return (
    <div
      className="absolute inset-0 z-20 flex items-center justify-center bg-black/70 p-4"
      onClick={onClosePrompt}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-lg border bg-background text-foreground"
        role="dialog"
        aria-label="Image info"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b p-4">
          <div className="min-w-0">
            <div className="text-sm font-semibold">Image info</div>
            <div className="truncate text-xs text-muted-foreground" title={imageName}>
              {imageName}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {promptWorkflowId ? (
              <Button size="sm" onClick={onLoadWorkflow}>
                Load Workflow
              </Button>
            ) : null}
            <button
              className="inline-flex h-8 w-8 items-center justify-center rounded-md hover:bg-accent"
              type="button"
              onClick={onClosePrompt}
              aria-label="Close prompt"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          <ImageMetadataDetails
            metadata={metadata}
            metadataLoading={metadataLoading}
            metadataError={metadataError}
          />

          {(promptData || (promptLoading && !metadata)) && (
            <section className="space-y-1.5 border-t pt-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Workflow run inputs
                </h3>
                {promptData && (
                  <span className="text-xs text-muted-foreground">
                    Generated {new Date(promptData.createdAt).toLocaleString()}
                  </span>
                )}
              </div>
              {promptLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
              {promptJson && (
                <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
                  {JSON.stringify(promptJson, null, 2)}
                </pre>
              )}
              {!promptJson && promptData && (
                <p className="text-sm text-muted-foreground">No input data recorded.</p>
              )}
            </section>
          )}
          {promptError && !metadata?.summary && (
            <p className="text-xs text-muted-foreground">{promptError}</p>
          )}
        </div>
      </div>
    </div>
  );
}
