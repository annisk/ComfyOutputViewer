import { useEffect, useState } from 'react';
import { defaultComfyUiUrl, normalizeComfyUiUrl, setComfyUiUrl, useComfyUiUrl } from '../../utils/comfyUi';

// ComfyUI address used by "Open in ComfyUI". Saved when the field loses focus or on Enter.
export default function ComfyUiUrlSetting() {
  const comfyUiUrl = useComfyUiUrl();
  const [draft, setDraft] = useState(comfyUiUrl);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(comfyUiUrl);
  }, [comfyUiUrl]);

  const commit = () => {
    if (!draft.trim()) {
      setComfyUiUrl(null);
      setDraft(defaultComfyUiUrl());
      setError(null);
      return;
    }
    const normalized = normalizeComfyUiUrl(draft);
    if (!normalized) {
      setError('Enter an http(s) address, e.g. http://192.168.1.10:8188');
      return;
    }
    setError(null);
    setComfyUiUrl(normalized);
    setDraft(normalized);
  };

  return (
    <div className="space-y-1 text-sm">
      <label className="flex items-center justify-between gap-3">
        <span className="shrink-0">ComfyUI URL</span>
        <input
          type="url"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
          }}
          placeholder={defaultComfyUiUrl()}
          aria-label="ComfyUI URL"
          className="w-48 min-w-0 rounded-md border border-input bg-background px-2 py-1 text-sm"
        />
      </label>
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">Opened by “Send to ComfyUI”. Leave empty for the default.</p>
      )}
    </div>
  );
}
