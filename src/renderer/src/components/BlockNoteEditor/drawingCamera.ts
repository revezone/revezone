import { getCommonBounds } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, NormalizedZoomValue } from '@excalidraw/excalidraw/types';

const REVEZONE_EXPORT_PADDING = 28;
const EXCALIDRAW_EXPORT_PADDING = 10;

type DrawingCamera = Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>;
export type DrawingFrame = {
  x: number;
  y: number;
  width: number;
  height: number;
  pixelWidth?: number;
  pixelHeight?: number;
};

function previewPadding(
  width: number,
  height: number,
  naturalWidth: number,
  naturalHeight: number
) {
  if (!naturalWidth || !naturalHeight) return REVEZONE_EXPORT_PADDING;

  function aspectError(padding: number) {
    const paddedWidth = width + 2 * padding;
    const paddedHeight = height + 2 * padding;
    const scale = Math.min(naturalWidth / paddedWidth, naturalHeight / paddedHeight);
    return Math.max(naturalWidth - paddedWidth * scale, naturalHeight - paddedHeight * scale);
  }

  const revezoneError = aspectError(REVEZONE_EXPORT_PADDING);
  const excalidrawError = aspectError(EXCALIDRAW_EXPORT_PADDING);
  // Raster dimensions round to whole pixels. Near square, compare the common
  // native 1× and Revezone 2× export sizes before falling back to the app's padding.
  if (Math.abs(revezoneError - excalidrawError) <= 1) {
    const nativeError = Math.max(
      Math.abs(width + 2 * EXCALIDRAW_EXPORT_PADDING - naturalWidth),
      Math.abs(height + 2 * EXCALIDRAW_EXPORT_PADDING - naturalHeight)
    );
    const appError = Math.max(
      Math.abs(2 * (width + 2 * REVEZONE_EXPORT_PADDING) - naturalWidth),
      Math.abs(2 * (height + 2 * REVEZONE_EXPORT_PADDING) - naturalHeight)
    );
    return nativeError <= 1 && appError > 1 ? EXCALIDRAW_EXPORT_PADDING : REVEZONE_EXPORT_PADDING;
  }
  return revezoneError < excalidrawError ? REVEZONE_EXPORT_PADDING : EXCALIDRAW_EXPORT_PADDING;
}

export function drawingBounds(
  elements: readonly ExcalidrawElement[]
): readonly [number, number, number, number] {
  const visible = elements.filter(({ isDeleted }) => !isDeleted);
  const frameIds = new Set(
    visible.filter(({ type }) => type === 'frame' || type === 'magicframe').map(({ id }) => id)
  );
  // The export viewport uses root elements; a child may extend past its frame.
  const roots = visible.filter(
    ({ id, frameId }) => frameIds.has(id) || !frameId || !frameIds.has(frameId)
  );
  return getCommonBounds(roots);
}

export function previewFrame(
  elements: readonly ExcalidrawElement[],
  naturalWidth: number,
  naturalHeight: number
): DrawingFrame | undefined {
  if (!elements.some(({ isDeleted }) => !isDeleted)) return undefined;
  const [left, top, right, bottom] = drawingBounds(elements);
  if (![left, top, right, bottom].every(Number.isFinite)) return undefined;
  const width = right - left;
  const height = bottom - top;
  const padding = previewPadding(width, height, naturalWidth, naturalHeight);
  return {
    x: left - padding,
    y: top - padding,
    width: width + 2 * padding,
    height: height + 2 * padding,
    ...(Number.isInteger(naturalWidth) &&
      naturalWidth > 0 &&
      Number.isInteger(naturalHeight) &&
      naturalHeight > 0 && { pixelWidth: naturalWidth, pixelHeight: naturalHeight })
  };
}

export function cameraForFrame(
  frame: DrawingFrame,
  displayWidth: number
): DrawingCamera | undefined {
  const zoom = displayWidth / frame.width;
  if (!Number.isFinite(zoom) || zoom <= 0) return undefined;

  return {
    scrollX: -frame.x,
    scrollY: -frame.y,
    zoom: { value: zoom as NormalizedZoomValue }
  };
}
