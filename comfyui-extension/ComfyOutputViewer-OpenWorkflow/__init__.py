"""ComfyOutputViewer: open workflows from the viewer.

A frontend-only extension (no nodes). When ComfyUI is opened with
``?cov_workflow=<url>``, it fetches that workflow JSON from ComfyOutputViewer
and loads it into the editor. It never queues anything.
"""

WEB_DIRECTORY = "./js"
NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
