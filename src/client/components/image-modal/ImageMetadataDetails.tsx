import { useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ImageMetadata, ImageSamplerEntry } from './useImageMetadata';

type ImageMetadataDetailsProps = {
  metadata: ImageMetadata | null;
  metadataLoading: boolean;
  metadataError: string | null;
};

async function copyText(text: string) {
  if (typeof window !== 'undefined' && window.isSecureContext && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  // Plain-http fallback (e.g. reaching the app by LAN IP).
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
  } finally {
    document.body.removeChild(textarea);
  }
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      aria-label={label}
      title={label}
      onClick={() => {
        void copyText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function PromptBlock({ title, texts }: { title: string; texts: string[] }) {
  if (texts.length === 0) return null;
  const joined = texts.join('\n\n');
  return (
    <Section title={title} action={<CopyButton text={joined} label={`Copy ${title.toLowerCase()}`} />}>
      <div className="space-y-2">
        {texts.map((text, index) => (
          <p key={index} className="whitespace-pre-wrap break-words rounded-md bg-muted p-2.5 text-sm">
            {text}
          </p>
        ))}
      </div>
    </Section>
  );
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds: number) {
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60).toString().padStart(2, '0');
  return `${minutes}:${rest}`;
}

function formatStrength(value: number | null) {
  return value === null ? null : Number(value.toFixed(3)).toString();
}

const SAMPLER_FIELDS: Array<[keyof ImageSamplerEntry, string]> = [
  ['seed', 'Seed'],
  ['steps', 'Steps'],
  ['cfg', 'CFG'],
  ['sampler', 'Sampler'],
  ['scheduler', 'Scheduler'],
  ['denoise', 'Denoise']
];

function SettingsGrid({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function ImageMetadataDetails({ metadata, metadataLoading, metadataError }: ImageMetadataDetailsProps) {
  if (metadataLoading) {
    return <p className="text-sm text-muted-foreground">Reading image metadata…</p>;
  }
  if (metadataError) {
    return <p className="text-sm text-destructive">{metadataError}</p>;
  }
  if (!metadata) return null;

  const summary = metadata.summary;
  const fileRows: Array<[string, string]> = [];
  if (metadata.width && metadata.height) fileRows.push(['Dimensions', `${metadata.width} × ${metadata.height}`]);
  if (metadata.duration) fileRows.push(['Duration', formatDuration(metadata.duration)]);
  if (metadata.frameRate) fileRows.push(['Frame rate', `${metadata.frameRate} fps`]);
  fileRows.push(['File size', formatBytes(metadata.fileSize)]);
  if (metadata.format) fileRows.push(['Format', metadata.format.toUpperCase()]);
  fileRows.push(['Modified', new Date(metadata.modifiedAt).toLocaleString()]);
  if (metadata.source) fileRows.push(['Source', metadata.source === 'comfyui' ? 'ComfyUI' : 'A1111 / Forge']);

  return (
    <div className="space-y-4">
      {!summary && (
        <p className="text-sm text-muted-foreground">
          No generation metadata is embedded in this {metadata.mediaType === 'video' ? 'video' : 'image'}.
        </p>
      )}

      {summary && (
        <>
          <PromptBlock title="Prompt" texts={summary.positive} />
          <PromptBlock title="Negative prompt" texts={summary.negative} />

          {summary.models.length > 0 && (
            <Section title="Models">
              <ul className="space-y-1 text-sm">
                {summary.models.map((model) => (
                  <li key={`${model.type}:${model.name}`} className="flex flex-wrap gap-x-2">
                    <span className="text-muted-foreground">{model.type}</span>
                    <span className="break-all">{model.name}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {summary.loras.length > 0 && (
            <Section title="LoRAs">
              <ul className="space-y-1 text-sm">
                {summary.loras.map((lora) => {
                  const model = formatStrength(lora.strengthModel);
                  const clip = formatStrength(lora.strengthClip);
                  const strength =
                    model !== null && clip !== null && clip !== model
                      ? `model ${model} · clip ${clip}`
                      : model ?? clip;
                  return (
                    <li key={lora.name} className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="break-all">{lora.name}</span>
                      {strength && <span className="text-xs text-muted-foreground">{strength}</span>}
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}

          {(summary.samplers.length > 0 || summary.guidance !== null || summary.latentSize) && (
            <Section title="Settings">
              <div className="space-y-3">
                {summary.samplers.map((sampler, index) => {
                  const rows = SAMPLER_FIELDS.filter(([key]) => sampler[key] !== undefined && sampler[key] !== null).map(
                    ([key, label]) => [label, String(sampler[key])] as [string, string]
                  );
                  if (rows.length === 0) return null;
                  return (
                    <div key={sampler.nodeId ?? index} className="space-y-1">
                      {summary.samplers.length > 1 && (
                        <div className="text-xs text-muted-foreground">
                          Pass {index + 1}
                          {sampler.classType ? ` · ${sampler.classType}` : ''}
                        </div>
                      )}
                      <SettingsGrid rows={rows} />
                    </div>
                  );
                })}
                {(summary.guidance !== null || summary.latentSize) && (
                  <SettingsGrid
                    rows={[
                      ...(summary.guidance !== null ? [['Guidance', String(summary.guidance)] as [string, string]] : []),
                      ...(summary.latentSize
                        ? [
                            [
                              'Latent size',
                              `${summary.latentSize.width} × ${summary.latentSize.height}${
                                summary.latentSize.batchSize && summary.latentSize.batchSize > 1
                                  ? ` (batch ${summary.latentSize.batchSize})`
                                  : ''
                              }`
                            ] as [string, string]
                          ]
                        : [])
                    ]}
                  />
                )}
              </div>
            </Section>
          )}
        </>
      )}

      <Section title="File">
        <SettingsGrid rows={fileRows} />
      </Section>

      {metadata.prompt && (
        <details className="rounded-md border">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground">
            Raw ComfyUI prompt (API format)
          </summary>
          <div className="flex justify-end px-2">
            <CopyButton text={JSON.stringify(metadata.prompt, null, 2)} label="Copy raw prompt JSON" />
          </div>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all px-3 pb-3 text-xs">
            {JSON.stringify(metadata.prompt, null, 2)}
          </pre>
        </details>
      )}
      {!metadata.prompt && metadata.parameters && (
        <details className="rounded-md border">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground">Raw parameters</summary>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all px-3 pb-3 text-xs">{metadata.parameters}</pre>
        </details>
      )}
    </div>
  );
}
