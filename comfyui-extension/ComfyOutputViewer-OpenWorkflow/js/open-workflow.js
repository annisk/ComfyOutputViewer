// Loads a workflow linked from ComfyOutputViewer ("Open in ComfyUI").
// URL form: http://comfyui:8188/?cov_workflow=<encoded viewer workflow URL>
// The viewer URL must answer with { format: 'ui' | 'api', name, workflow }.
// The workflow is only loaded into the editor, never queued.
import { app } from "../../scripts/app.js";

const PARAM = "cov_workflow";

function takeLinkParam() {
  const url = new URL(window.location.href);
  const value = url.searchParams.get(PARAM);
  if (!value) return null;
  url.searchParams.delete(PARAM);
  // Drop the param so a reload doesn't load the same workflow again.
  window.history.replaceState(window.history.state, "", url.toString());
  return value;
}

function notify(message) {
  const toast = app.extensionManager?.toast;
  if (toast?.add) {
    toast.add({ severity: "error", summary: "Open in ComfyUI", detail: message, life: 8000 });
  } else {
    window.alert(`Open in ComfyUI: ${message}`);
  }
}

async function loadLinkedWorkflow(source) {
  let target;
  try {
    target = new URL(source);
  } catch {
    notify("The workflow link is not a valid URL.");
    return;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    notify("The workflow link must be http or https.");
    return;
  }

  let body;
  try {
    const response = await fetch(target.toString(), { credentials: "omit" });
    body = await response.json().catch(() => null);
    if (!response.ok) {
      notify(body?.error || `The viewer answered ${response.status}.`);
      return;
    }
  } catch (err) {
    notify(`Could not reach ComfyOutputViewer (${err?.message || err}).`);
    return;
  }

  const workflow = body?.workflow;
  if (!workflow || typeof workflow !== "object") {
    notify("The viewer did not return a workflow.");
    return;
  }
  const name = `${body.name || "workflow"}.json`;
  if (body.format === "api") {
    await app.loadApiJson(workflow, name);
  } else {
    await app.loadGraphData(workflow, true, true, name);
  }
}

app.registerExtension({
  name: "ComfyOutputViewer.OpenWorkflow",
  async setup() {
    const source = takeLinkParam();
    if (!source) return;
    // Let ComfyUI finish restoring the last open workflow first, so ours ends up in front.
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      await loadLinkedWorkflow(source);
    } catch (err) {
      console.error("[ComfyOutputViewer] failed to load workflow", err);
      notify(`Failed to load the workflow (${err?.message || err}).`);
    }
  }
});
