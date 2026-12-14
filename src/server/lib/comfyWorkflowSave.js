// Saves a file's embedded workflow into ComfyUI's saved workflows
// (user/<user>/workflows/<folder>/<name>.json) through ComfyUI's user-data API,
// so it shows up in ComfyUI's Workflows sidebar. Nothing is installed in ComfyUI.

export class WorkflowSaveError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'WorkflowSaveError';
    this.status = status;
  }
}

const SAFE_NAME = /[^A-Za-z0-9 ._()+-]+/g;

// "2026-01/run 3/ComfyUI_00001_.png" -> "2026-01 - run 3 - ComfyUI_00001_".
// Folders are kept in the name so same-named files in different folders don't collide.
export function workflowFileName(relPath) {
  const withoutExt = String(relPath).replace(/^\/+/, '').replace(/\.[^./]+$/, '');
  const name = withoutExt
    .split('/')
    .map((part) => part.replace(SAFE_NAME, '_').replace(/^[ .]+|[ .]+$/g, ''))
    .filter(Boolean)
    .join(' - ')
    .slice(-150);
  return name || 'workflow';
}

export function normalizeWorkflowFolder(value) {
  const cleaned = String(value ?? '')
    .split('/')
    .map((part) => part.replace(SAFE_NAME, '_').replace(/^[ .]+|[ .]+$/g, ''))
    .filter(Boolean)
    .join('/');
  return cleaned || 'from-viewer';
}

export function createComfyWorkflowSaver({ comfyApiUrl, folder = 'from-viewer', readWorkflow, fetchImpl = fetch }) {
  const baseUrl = String(comfyApiUrl).replace(/\/+$/, '');
  const targetFolder = normalizeWorkflowFolder(folder);

  return async function saveWorkflowToComfy(relPath) {
    const embedded = await readWorkflow(relPath);
    if (!embedded) {
      throw new WorkflowSaveError('No workflow is embedded in this file.', 404);
    }
    if (embedded.format !== 'ui') {
      throw new WorkflowSaveError(
        'This file only has the API prompt, not the full workflow, so it cannot be saved to ComfyUI.',
        422
      );
    }

    const workflowPath = `${targetFolder}/${workflowFileName(relPath)}.json`;
    const url = `${baseUrl}/api/userdata/${encodeURIComponent(`workflows/${workflowPath}`)}?overwrite=true`;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(embedded.workflow),
        signal: AbortSignal.timeout(15000)
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new WorkflowSaveError(`Could not reach ComfyUI at ${baseUrl} (${reason}). Check COMFY_API_URL.`, 502);
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new WorkflowSaveError(
        `ComfyUI refused the save (${response.status}${text ? `: ${text.slice(0, 200)}` : ''}).`,
        502
      );
    }
    return { ok: true, path: workflowPath };
  };
}
