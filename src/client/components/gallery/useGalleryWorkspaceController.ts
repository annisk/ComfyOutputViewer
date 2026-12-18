import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTags } from '../../contexts/TagsContext';
import { useElementSize } from '../../hooks/useElementSize';
import { useLocalStorageState } from '../../hooks/useLocalStorageState';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { api } from '../../lib/api';
import {
  bulkDelete,
  bulkFavorite,
  bulkHidden,
  bulkRating,
  bulkTags,
  deleteImage,
  setFavorite,
  setHidden,
  setRating,
  setTags
} from '../../lib/imagesApi';
import {
  COLUMN_MAX,
  COLUMN_MIN,
  MIN_TILE_SIZE,
  STORAGE_KEYS,
  TARGET_TILE_SIZE,
  TILE_GAP
} from '../../constants';
import { clamp, filterImages, sortImages } from '../../utils/images';
import { toggleSelectionWithRange } from '../../utils/selection';
import { normalizeTagInput, normalizeTags } from '../../utils/tags';
import {
  LIBRARY_BASE_PATH,
  buildImageViewPath,
  parseImageViewPath
} from '../../utils/libraryRoutes';
import {
  booleanSerializer,
  enumSerializer,
  numberSerializer,
  type StorageSerializer
} from '../../utils/storage';
import {
  DEFAULT_SORT,
  SORT_MODES,
  type ActiveTool,
  type ApiResponse,
  type ImageItem,
  type ImageLibrary,
  type ModalTool,
  type SlideshowSettings,
  type SortMode,
  type SyncResponse,
  type TileFit,
  type ToolPanel
} from '../../types';

const emptyData: ApiResponse = {
  images: [],
  sourceDir: '',
  dataDir: ''
};

const columnsSerializer: StorageSerializer<number> = {
  parse: (value) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 0;
    const rounded = Math.round(parsed);
    if (rounded < COLUMN_MIN) return 0;
    return clamp(rounded, COLUMN_MIN, COLUMN_MAX);
  },
  serialize: (value) => String(value)
};

const tileFitSerializer: StorageSerializer<TileFit> = {
  parse: (value) => {
    if (value === 'contain' || value === 'content') return 'contain';
    return 'cover';
  },
  serialize: (value) => value
};

const sortSerializer = enumSerializer<SortMode>(DEFAULT_SORT, SORT_MODES);

const LIBRARY_FOLDER_LABEL: Record<ImageLibrary, string> = {
  output: 'output folder',
  input: 'input folder'
};

export function useGalleryWorkspaceController({
  goHomeSignal,
  library = 'output'
}: {
  goHomeSignal: number;
  library?: ImageLibrary;
}) {
  const { tagCounts, availableTags, updateFromImages } = useTags();
  const [data, setData] = useState<ApiResponse>(emptyData);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [showUntagged, setShowUntagged] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [minRating, setMinRating] = useLocalStorageState(
    STORAGE_KEYS.ratingMin,
    0,
    numberSerializer(0, { min: 0, max: 5, round: true })
  );
  const [maxRating, setMaxRating] = useLocalStorageState(
    STORAGE_KEYS.ratingMax,
    5,
    numberSerializer(5, { min: 0, max: 5, round: true })
  );
  // The open image comes from the URL (/view/<path>, /inputs/view/<path>), so
  // every image has its own link and the browser's back button closes the viewer.
  const location = useLocation();
  const navigate = useNavigate();
  const selectedId = useMemo(
    () => parseImageViewPath(library, location.pathname),
    [library, location.pathname]
  );
  // True when the viewer was opened from the grid (a history entry was pushed),
  // so closing can go back instead of adding another entry.
  const openedFromGallery = Boolean(
    (location.state as { fromGallery?: boolean } | null)?.fromGallery
  );
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const openedFromGalleryRef = useRef(openedFromGallery);
  openedFromGalleryRef.current = openedFromGallery;
  // Set while a history.back() is in flight, so a second close can't go back twice.
  const closingRef = useRef(false);
  useEffect(() => {
    closingRef.current = false;
  }, [location.key]);

  const setSelectedId = useCallback(
    (imageId: string | null) => {
      const currentId = selectedIdRef.current;
      if (imageId) {
        if (imageId === currentId) return;
        navigate(buildImageViewPath(imageId), {
          // Stepping between images replaces the entry; opening one adds an entry.
          replace: Boolean(currentId),
          state: { fromGallery: currentId ? openedFromGalleryRef.current : true }
        });
        return;
      }
      if (!currentId || closingRef.current) return;
      if (openedFromGalleryRef.current) {
        closingRef.current = true;
        navigate(-1);
      } else {
        navigate(LIBRARY_BASE_PATH[library], { replace: true });
      }
    },
    [library, navigate]
  );
  // An image opened by link that isn't in the loaded list yet (e.g. created
  // after the server's last folder scan) is fetched on its own.
  const [linkedImage, setLinkedImage] = useState<ImageItem | null>(null);
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeTool, setActiveTool] = useState<ActiveTool>(null);
  const [modalTool, setModalTool] = useState<ModalTool>(null);
  const { ref: topBarRef, height: topBarHeight } = useElementSize<HTMLElement>();
  const { ref: galleryRef, width: galleryWidth } = useElementSize<HTMLElement>();
  const [columns, setColumns] = useLocalStorageState(STORAGE_KEYS.columns, 0, columnsSerializer);
  const [tileFit, setTileFit] = useLocalStorageState(STORAGE_KEYS.tileFit, 'cover', tileFitSerializer);
  const [hideHidden, setHideHidden] = useLocalStorageState(
    STORAGE_KEYS.hideHidden,
    true,
    booleanSerializer(true)
  );
  const [sortMode, setSortMode] = useLocalStorageState(STORAGE_KEYS.sort, DEFAULT_SORT, sortSerializer);

  const [autoTagScope, setAutoTagScope] = useState<'selected' | 'view' | null>(null);

  const [showSlideshowSettings, setShowSlideshowSettings] = useState(false);
  const [slideshowActive, setSlideshowActive] = useState(false);
  const [slideshowSettings, setSlideshowSettings] = useState<SlideshowSettings | null>(null);

  const refresh = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await api<ApiResponse>(
        library === 'input' ? '/api/images?source=input' : '/api/images'
      );
      setData({
        ...response,
        images: response.images.map((image) => ({
          ...image,
          tags: normalizeTags(image.tags),
          rating: Number.isFinite(image.rating) ? clamp(Math.round(image.rating), 0, 5) : 0
        }))
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load images');
    } finally {
      setLoading(false);
    }
  }, [library]);

  const handleApiFailure = useCallback(
    async (err: unknown, fallback: string) => {
      const message = err instanceof Error ? err.message : fallback;
      await refresh();
      setError(message);
    },
    [refresh]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (minRating > maxRating) {
      setMaxRating(minRating);
    }
  }, [minRating, maxRating, setMaxRating]);

  const maxColumns = useMemo(() => {
    if (!galleryWidth) return COLUMN_MAX;
    const rawColumns = Math.floor((galleryWidth + TILE_GAP) / (MIN_TILE_SIZE + TILE_GAP));
    return clamp(rawColumns || COLUMN_MIN, COLUMN_MIN, COLUMN_MAX);
  }, [galleryWidth]);

  useEffect(() => {
    if (!galleryWidth || columns > 0) return;
    const rawColumns = Math.floor((galleryWidth + TILE_GAP) / (TARGET_TILE_SIZE + TILE_GAP));
    setColumns(clamp(rawColumns || COLUMN_MIN, COLUMN_MIN, COLUMN_MAX));
  }, [galleryWidth, columns, setColumns]);

  useEffect(() => {
    if (columns > maxColumns) {
      setColumns(maxColumns);
    }
  }, [columns, maxColumns, setColumns]);

  useEffect(() => {
    updateFromImages(data.images);
  }, [data.images, updateFromImages]);

  const untaggedCount = useMemo(
    () => data.images.filter((image) => image.tags.length === 0).length,
    [data.images]
  );

  const filteredImages = useMemo(() => {
    const filtered = filterImages(data.images, {
      selectedTags,
      showUntagged,
      favoritesOnly,
      hideHidden,
      minRating,
      maxRating
    });
    return sortImages(filtered, sortMode);
  }, [data.images, favoritesOnly, hideHidden, maxRating, minRating, selectedTags, showUntagged, sortMode]);

  const selectedIndex = selectedId
    ? filteredImages.findIndex((image) => image.id === selectedId)
    : -1;
  // An image opened by link can be outside the current filters (hidden, other
  // tags) or missing from the list; it is still shown, on its own.
  const selectedImage =
    selectedIndex >= 0
      ? filteredImages[selectedIndex]
      : selectedId
        ? data.images.find((image) => image.id === selectedId) ??
          (linkedImage?.id === selectedId ? linkedImage : null)
        : null;
  const selectedTotal = selectedIndex >= 0 ? filteredImages.length : 1;
  const modalIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const isDesktop = useMediaQuery('(pointer: fine)');
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // Stable refs so the gallery keyboard handler doesn't re-register on every render
  const filteredImagesRef = useRef(filteredImages);
  filteredImagesRef.current = filteredImages;
  const focusedIdRef = useRef(focusedId);
  focusedIdRef.current = focusedId;
  const effectiveColumnsRef = useRef(0);

  // Opened by link but not in the list: look the image up; if it doesn't
  // exist, go back to the grid.
  useEffect(() => {
    if (!selectedId || loading) return;
    if (data.images.some((image) => image.id === selectedId)) return;
    if (linkedImage?.id === selectedId) return;
    let cancelled = false;
    api<ImageItem>(`/api/images/${encodeURIComponent(selectedId)}`)
      .then((image) => {
        if (cancelled) return;
        setLinkedImage({
          ...image,
          tags: normalizeTags(image.tags),
          rating: Number.isFinite(image.rating) ? clamp(Math.round(image.rating), 0, 5) : 0
        });
      })
      .catch(() => {
        if (cancelled) return;
        setError('That image was not found. It may have been moved, renamed or removed.');
        navigate(LIBRARY_BASE_PATH[library], { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [data.images, library, linkedImage, loading, navigate, selectedId]);

  // Tab title shows the open image, so bookmarks and history entries are readable.
  useEffect(() => {
    if (!selectedImage) return;
    const previousTitle = document.title;
    document.title = `${selectedImage.name} · ComfyUI Viewer`;
    return () => {
      document.title = previousTitle;
    };
  }, [selectedImage?.name]);

  useEffect(() => {
    if (selectedId) {
      setModalTool(null);
    }
  }, [selectedId]);

  // Keep cursor in sync when the modal navigates to a different image
  useEffect(() => {
    if (selectedId) setFocusedId(selectedId);
  }, [selectedId]);

  // Clear cursor if the focused image is filtered out
  useEffect(() => {
    if (!focusedId) return;
    if (!filteredImages.some((image) => image.id === focusedId)) setFocusedId(null);
  }, [filteredImages, focusedId]);

  // Gallery keyboard navigation (desktop only, only when no modal is open)
  useEffect(() => {
    if (!isDesktop || selectedImage) return;
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;

      const key = event.key;
      const images = filteredImagesRef.current;
      const cols = effectiveColumnsRef.current || 1;
      const currId = focusedIdRef.current;
      const currIndex = currId ? images.findIndex((img) => img.id === currId) : -1;

      if (key === 'Enter' || key === ' ') {
        if (currId) { event.preventDefault(); setSelectedId(currId); }
        return;
      }

      const isNav = key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown'
        || key === 'h' || key === 'l' || key === 'k' || key === 'j'
        || key === 'H' || key === 'L' || key === 'K' || key === 'J';
      if (!isNav) return;

      event.preventDefault();
      if (!images.length) return;

      if (currIndex < 0) { setFocusedId(images[0].id); return; }

      let next = currIndex;
      if (key === 'ArrowLeft' || key === 'h' || key === 'H') next = Math.max(0, currIndex - 1);
      else if (key === 'ArrowRight' || key === 'l' || key === 'L') next = Math.min(images.length - 1, currIndex + 1);
      else if (key === 'ArrowUp' || key === 'k' || key === 'K') next = Math.max(0, currIndex - cols);
      else if (key === 'ArrowDown' || key === 'j' || key === 'J') next = Math.min(images.length - 1, currIndex + cols);

      if (next !== currIndex) setFocusedId(images[next].id);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isDesktop, selectedImage, setSelectedId]);

  useEffect(() => {
    if (!multiSelect) {
      setSelectedIds([]);
      setSelectionAnchorId(null);
    }
  }, [multiSelect]);

  useEffect(() => {
    if (!selectionAnchorId) return;
    if (!filteredImages.some((image) => image.id === selectionAnchorId)) {
      setSelectionAnchorId(null);
    }
  }, [filteredImages, selectionAnchorId]);

  const handleToggleFavorite = useCallback(async (image: ImageItem) => {
    const nextValue = !image.favorite;
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) =>
        item.id === image.id ? { ...item, favorite: nextValue } : item
      )
    }));
    try {
      await setFavorite(image.id, nextValue);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update favorite');
    }
  }, [handleApiFailure]);

  const handleToggleHidden = useCallback(async (image: ImageItem) => {
    const nextValue = !image.hidden;
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) =>
        item.id === image.id ? { ...item, hidden: nextValue } : item
      )
    }));
    try {
      await setHidden(image.id, nextValue);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update hidden state');
    }
  }, [handleApiFailure]);

  const handleUpdateRating = useCallback(async (image: ImageItem, rating: number) => {
    const nextRating = clamp(Math.round(rating), 0, 5);
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) =>
        item.id === image.id ? { ...item, rating: nextRating } : item
      )
    }));
    try {
      await setRating(image.id, nextRating);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update rating');
    }
  }, [handleApiFailure]);

  const handleAddSelectedTag = useCallback((value: string) => {
    const normalized = normalizeTagInput(value);
    if (!normalized) return;
    setShowUntagged(false);
    setSelectedTags((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]));
  }, []);

  const handleRemoveSelectedTag = useCallback((tag: string) => {
    setSelectedTags((prev) => prev.filter((entry) => entry !== tag));
  }, []);

  const handleClearSelectedTags = useCallback(() => {
    setSelectedTags([]);
  }, []);

  const handleMinRatingChange = useCallback((value: number) => {
    const nextValue = clamp(Math.round(value), 0, 5);
    setMinRating(nextValue);
    setMaxRating((prev) => (prev < nextValue ? nextValue : prev));
  }, [setMaxRating, setMinRating]);

  const handleMaxRatingChange = useCallback((value: number) => {
    const nextValue = clamp(Math.round(value), 0, 5);
    setMaxRating(nextValue);
    setMinRating((prev) => (prev > nextValue ? nextValue : prev));
  }, [setMaxRating, setMinRating]);

  const handleToggleDrawerTag = useCallback((tag: string) => {
    setShowUntagged(false);
    setSelectedTags((prev) => (prev.length === 1 && prev[0] === tag ? [] : [tag]));
  }, []);

  const handleSelectAllImages = useCallback(() => {
    setSelectedTags([]);
    setShowUntagged(false);
  }, []);

  const handleSelectUntagged = useCallback(() => {
    setSelectedTags([]);
    setShowUntagged(true);
  }, []);

  const handleGoHome = useCallback(() => {
    setSelectedTags([]);
    setShowUntagged(false);
    setFavoritesOnly(false);
    setMinRating(0);
    setMaxRating(5);
    setActiveTool(null);
    setDrawerOpen(false);
  }, [setMaxRating, setMinRating]);

  useEffect(() => {
    if (goHomeSignal > 0) {
      handleGoHome();
    }
  }, [goHomeSignal, handleGoHome]);

  const handleToggleMultiSelect = useCallback(() => {
    const next = !multiSelect;
    setMultiSelect(next);
    if (next) {
      setSelectedId(null);
      setActiveTool(null);
    }
  }, [multiSelect, setSelectedId]);

  const handleToggleSelectedId = useCallback(
    (imageId: string, options?: { shiftKey?: boolean }) => {
      const orderedIds = filteredImages.map((image) => image.id);
      setSelectedIds((prev) => {
        const next = toggleSelectionWithRange({
          orderedIds,
          selectedIds: prev,
          clickedId: imageId,
          anchorId: selectionAnchorId,
          shiftKey: options?.shiftKey
        });
        setSelectionAnchorId(next.anchorId);
        return next.selectedIds;
      });
    },
    [filteredImages, selectionAnchorId]
  );

  const handleClearSelection = useCallback(() => {
    setSelectedIds([]);
    setSelectionAnchorId(null);
  }, []);

  const handleUpdateTags = useCallback(async (imageId: string, nextTags: string[]) => {
    const normalized = normalizeTags(nextTags);
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) =>
        item.id === imageId ? { ...item, tags: normalized } : item
      )
    }));
    try {
      await setTags(imageId, normalized);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update tags');
    }
  }, [handleApiFailure]);

  const handleDeleteImage = useCallback(async (image: ImageItem) => {
    const confirmed = window.confirm(
      `Remove "${image.name}" from the library? The original file in the ComfyUI ${LIBRARY_FOLDER_LABEL[library]} is not deleted.`
    );
    if (!confirmed) return;
    setSelectedId(null);
    setModalTool(null);
    setSelectedIds((prev) => prev.filter((id) => id !== image.id));
    setData((prev) => ({
      ...prev,
      images: prev.images.filter((item) => item.id !== image.id)
    }));
    try {
      const response = await deleteImage(image.id);
      setStatus(`Removed "${image.name}" from the library.`);
    } catch (err) {
      await handleApiFailure(err, 'Failed to delete image');
    }
  }, [handleApiFailure, library, setSelectedId]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCount = selectedIds.length;

  const handleBulkFavorite = useCallback(async () => {
    if (!selectedCount) return;
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) =>
        selectedIdSet.has(item.id) ? { ...item, favorite: true } : item
      )
    }));
    try {
      await bulkFavorite(selectedIds, true);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update favorites');
    }
  }, [handleApiFailure, selectedCount, selectedIdSet, selectedIds]);

  const handleBulkHidden = useCallback(async () => {
    if (!selectedCount) return;
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) =>
        selectedIdSet.has(item.id) ? { ...item, hidden: true } : item
      )
    }));
    try {
      await bulkHidden(selectedIds, true);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update hidden state');
    }
  }, [handleApiFailure, selectedCount, selectedIdSet, selectedIds]);

  const handleBulkRating = useCallback(async (rating: number) => {
    if (!selectedCount) return;
    const nextRating = clamp(Math.round(rating), 0, 5);
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) =>
        selectedIdSet.has(item.id) ? { ...item, rating: nextRating } : item
      )
    }));
    try {
      await bulkRating(selectedIds, nextRating);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update ratings');
    }
  }, [handleApiFailure, selectedCount, selectedIdSet, selectedIds]);

  const handleBulkDelete = useCallback(async () => {
    if (!selectedCount) return;
    const confirmed = window.confirm(
      `Remove ${selectedCount} images from the library? The original files in the ComfyUI output folder are not deleted.`
    );
    if (!confirmed) return;
    const paths = [...selectedIds];
    const selection = new Set(paths);
    setSelectedIds([]);
    setSelectionAnchorId(null);
    setData((prev) => ({
      ...prev,
      images: prev.images.filter((item) => !selection.has(item.id))
    }));
    try {
      const response = await bulkDelete(paths);
      setStatus(`Removed ${response.deleted} images from the library.`);
    } catch (err) {
      await handleApiFailure(err, 'Failed to delete images');
    }
  }, [handleApiFailure, selectedCount, selectedIds]);

  const handleBulkTag = useCallback(async (value: string) => {
    const normalized = normalizeTagInput(value);
    if (!normalized || !selectedCount) return;
    const updates = data.images
      .filter((item) => selectedIdSet.has(item.id))
      .map((item) => ({ path: item.id, tags: normalizeTags([...item.tags, normalized]) }));
    const updateMap = new Map(updates.map((entry) => [entry.path, entry.tags]));
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) => {
        const nextTags = updateMap.get(item.id);
        if (!nextTags) return item;
        return { ...item, tags: nextTags };
      })
    }));
    if (updates.length === 0) return;
    try {
      await bulkTags(updates);
    } catch (err) {
      await handleApiFailure(err, 'Failed to update tags');
    }
  }, [data.images, handleApiFailure, selectedCount, selectedIdSet]);

  const handleOpenAutoTag = useCallback(() => {
    if (!selectedCount) return;
    setAutoTagScope('selected');
  }, [selectedCount]);

  const handleOpenAutoTagView = useCallback(() => {
    if (!filteredImages.length) return;
    setAutoTagScope('view');
  }, [filteredImages.length]);

  const handleAutoTagApply = useCallback(async (updates: Array<{ path: string; tags: string[] }>) => {
    setAutoTagScope(null);
    if (updates.length === 0) return;
    const normalized = updates.map((u) => ({ path: u.path, tags: normalizeTags(u.tags) }));
    const updateMap = new Map(normalized.map((entry) => [entry.path, entry.tags]));
    setData((prev) => ({
      ...prev,
      images: prev.images.map((item) => {
        const nextTags = updateMap.get(item.id);
        if (!nextTags) return item;
        return { ...item, tags: nextTags };
      })
    }));
    try {
      await bulkTags(normalized);
      setStatus(`Auto-tagged ${normalized.length} image${normalized.length !== 1 ? 's' : ''}.`);
    } catch (err) {
      await handleApiFailure(err, 'Failed to apply auto-tags');
    }
  }, [handleApiFailure]);

  const handleSync = useCallback(async () => {
    try {
      setStatus(`Scanning ${LIBRARY_FOLDER_LABEL[library]}...`);
      const result = await api<SyncResponse>(
        library === 'input' ? '/api/sync?source=input' : '/api/sync',
        { method: 'POST' }
      );
      const thumbText = typeof result.thumbnails === 'number' ? `, ${result.thumbnails} thumbs` : '';
      setStatus(`Scanned ${result.scanned} images${thumbText ? ` (${thumbText.slice(2)} created)` : ''}.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync');
    }
  }, [library, refresh]);

  const movePrev = useCallback(() => {
    if (!filteredImages.length || selectedIndex < 0) return;
    const nextIndex = (selectedIndex - 1 + filteredImages.length) % filteredImages.length;
    setSelectedId(filteredImages[nextIndex].id);
  }, [filteredImages, selectedIndex, setSelectedId]);

  const moveNext = useCallback(() => {
    if (!filteredImages.length || selectedIndex < 0) return;
    const nextIndex = (selectedIndex + 1) % filteredImages.length;
    setSelectedId(filteredImages[nextIndex].id);
  }, [filteredImages, selectedIndex, setSelectedId]);

  const toggleTool = useCallback((tool: ToolPanel) => {
    setActiveTool((current) => (current === tool ? null : tool));
  }, []);

  const handleOpenSlideshow = useCallback(() => {
    if (filteredImages.length === 0) return;
    setShowSlideshowSettings(true);
  }, [filteredImages.length]);

  const handleStartSlideshow = useCallback((settings: SlideshowSettings) => {
    setShowSlideshowSettings(false);
    setSlideshowSettings(settings);
    setSlideshowActive(true);
  }, []);

  const handleCloseSlideshow = useCallback(() => {
    setSlideshowActive(false);
    setSlideshowSettings(null);
  }, []);

  const currentFilterLabel = useMemo(() => {
    if (showUntagged) return 'Untagged';
    const extras: string[] = [];
    if (favoritesOnly) {
      extras.push('Favorites');
    }
    const hasMin = minRating > 0;
    const hasMax = maxRating < 5;
    if (hasMin || hasMax) {
      if (hasMin && hasMax && minRating === maxRating) {
        extras.push(`Rating ${minRating}`);
      } else if (hasMin && !hasMax) {
        extras.push(`Rating ${minRating}+`);
      } else if (!hasMin && hasMax) {
        extras.push(`Rating <=${maxRating}`);
      } else {
        extras.push(`Rating ${minRating}-${maxRating}`);
      }
    }
    let base = 'All images';
    if (selectedTags.length > 0) {
      const visible = selectedTags.slice(0, 2).join(' + ');
      const overflow = selectedTags.length - 2;
      base = overflow > 0 ? `Tags: ${visible} +${overflow}` : `Tags: ${visible}`;
    }
    return extras.length > 0 ? `${base} / ${extras.join(' / ')}` : base;
  }, [favoritesOnly, maxRating, minRating, selectedTags, showUntagged]);

  const effectiveColumns = columns > 0 ? columns : COLUMN_MIN;
  effectiveColumnsRef.current = effectiveColumns;

  const tileSize = useMemo(() => {
    if (!galleryWidth) return TARGET_TILE_SIZE;
    const totalGap = TILE_GAP * (effectiveColumns - 1);
    const available = Math.max(0, galleryWidth - totalGap);
    return Math.max(MIN_TILE_SIZE, Math.floor(available / effectiveColumns));
  }, [galleryWidth, effectiveColumns]);

  const galleryTileFit: TileFit = selectedTags.length > 0 || showUntagged ? 'cover' : tileFit;

  const handleSelectImageWithOptions = useCallback(
    (imageId: string, options?: { shiftKey?: boolean }) => {
      if (multiSelect) {
        handleToggleSelectedId(imageId, options);
      } else {
        setSelectedId(imageId);
      }
    },
    [handleToggleSelectedId, multiSelect, setSelectedId]
  );

  return {
    tagCounts,
    availableTags,
    data,
    loading,
    error,
    status,
    selectedTags,
    showUntagged,
    favoritesOnly,
    minRating,
    maxRating,
    selectedId,
    focusedId,
    multiSelect,
    selectedIds,
    drawerOpen,
    activeTool,
    modalTool,
    topBarRef,
    topBarHeight,
    galleryRef,
    columns,
    tileFit,
    hideHidden,
    sortMode,
    autoTagScope,
    showSlideshowSettings,
    slideshowActive,
    slideshowSettings,
    maxColumns,
    untaggedCount,
    filteredImages,
    selectedIndex,
    modalIndex,
    selectedTotal,
    selectedImage,
    selectedIdSet,
    selectedCount,
    currentFilterLabel,
    effectiveColumns,
    tileSize,
    galleryTileFit,
    setDrawerOpen,
    setActiveTool,
    setModalTool,
    setColumns,
    setTileFit,
    setSortMode,
    setFavoritesOnly,
    setHideHidden,
    setSelectedId,
    setAutoTagScope,
    setShowSlideshowSettings,
    handleToggleFavorite,
    handleToggleHidden,
    handleUpdateRating,
    handleAddSelectedTag,
    handleRemoveSelectedTag,
    handleClearSelectedTags,
    handleMinRatingChange,
    handleMaxRatingChange,
    handleToggleDrawerTag,
    handleSelectAllImages,
    handleSelectUntagged,
    handleToggleMultiSelect,
    handleClearSelection,
    handleBulkFavorite,
    handleBulkHidden,
    handleBulkRating,
    handleBulkDelete,
    handleBulkTag,
    handleOpenAutoTag,
    handleOpenAutoTagView,
    handleAutoTagApply,
    handleSync,
    movePrev,
    moveNext,
    toggleTool,
    handleOpenSlideshow,
    handleStartSlideshow,
    handleCloseSlideshow,
    handleSelectImageWithOptions,
    handleUpdateTags,
    handleDeleteImage
  };
}
