import {
  exportToBlob,
  exportToCanvas,
  loadFromBlob,
  newElementWith,
  restoreElements,
  serializeAsJSON
} from '@excalidraw/excalidraw';
import type {
  ExcalidrawElement,
  ExcalidrawTextElement
} from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import { isNoteAssetUrl } from '../../../shared/noteAssets';
import {
  drawingBounds,
  previewFrame,
  type DrawingFrame
} from '../components/BlockNoteEditor/drawingCamera';

export type DrawingScene = {
  elements: readonly ExcalidrawElement[];
  appState: Pick<AppState, 'viewBackgroundColor'>;
  files: BinaryFiles;
  frame?: DrawingFrame;
};

export type DrawingAssets = { sceneUrl: string; previewUrl: string };

const PNG_MIME = 'image/png';
const SVG_MIME = 'image/svg+xml';
const SCENE_MIME = 'application/vnd.excalidraw+json';
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_SCENE_BYTES = 16 * 1024 * 1024;
const MAX_PREVIEW_SIDE = 4096;
const PREVIEW_PADDING = 28;
const MAX_ELEMENTS = 4000;
const MAX_POINTS = 100000;
const DRAWING_TYPES = new Set([
  'rectangle',
  'diamond',
  'ellipse',
  'line',
  'draw',
  'arrow',
  'freedraw',
  'text',
  'image',
  'frame',
  'magicframe'
]);
const IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp|bmp|x-icon|avif|jfif|svg\+xml)$/;
const MIME_DATA = /^data:(image\/[a-z0-9+.-]+);base64,/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidScene(): never {
  throw new Error('The drawing contains unsupported or invalid Excalidraw content.');
}

async function readLocalAsset(url: string, limit: number) {
  if (!isNoteAssetUrl(url)) throw new Error('The drawing must use a local Revezone asset.');
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error('The drawing asset could not be opened.');
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('The drawing asset is too large.');
  }
  const blob = await response.blob();
  if (blob.size > limit) throw new Error('The drawing asset is too large.');
  return blob;
}

function byteString(bytes: Uint8Array) {
  let result = '';
  for (let index = 0; index < bytes.length; index += 16384) {
    result += String.fromCharCode(...bytes.subarray(index, index + 16384));
  }
  return result;
}

function pngSceneChunk(bytes: Uint8Array) {
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return;
  const lengths = new DataView(bytes.buffer);
  const keyword = SCENE_MIME + '\0';
  for (let index = PNG_SIGNATURE.length; index + 12 <= bytes.length; ) {
    const length = lengths.getUint32(index);
    const type = byteString(bytes.subarray(index + 4, index + 8));
    const start = index + 8;
    const end = start + length;
    if (end + 4 > bytes.length || type === 'IEND') return;
    if (
      type === 'tEXt' &&
      length >= keyword.length &&
      byteString(bytes.subarray(start, start + keyword.length)) === keyword
    ) {
      if (length > MAX_SCENE_BYTES) invalidScene();
      return { start: index, end: end + 4, textStart: start + keyword.length };
    }
    index = end + 4;
  }
  return undefined;
}

async function svgMetadata(image: Blob) {
  const svg = await image.text();
  if (!svg.includes(`<!-- payload-type:${SCENE_MIME} -->`)) return;
  const encoded = svg.match(/<!-- payload-start -->\s*([A-Za-z0-9+/=]+)\s*<!-- payload-end -->/);
  if (!encoded) return;
  if (encoded[1].length > MAX_SCENE_BYTES * (4 / 3) + 4) invalidScene();
  const decoded = atob(encoded[1]);
  if (/<!-- payload-version:[2-9]\d* -->/.test(svg)) return decoded;
  return new TextDecoder().decode(Uint8Array.from(decoded, (character) => character.charCodeAt(0)));
}

async function sceneFromImage(image: Blob) {
  if (image.size > MAX_IMAGE_BYTES) throw new Error('The drawing image is too large.');
  let metadata: string | undefined;
  let dimensions: [number, number] | undefined;
  if (image.type === PNG_MIME) {
    const bytes = new Uint8Array(await image.arrayBuffer());
    const chunk = pngSceneChunk(bytes);
    if (chunk) {
      metadata = byteString(bytes.subarray(chunk.textStart, chunk.end - 4));
      const view = new DataView(bytes.buffer);
      dimensions = [view.getUint32(16), view.getUint32(20)];
    }
  } else if (image.type === SVG_MIME) {
    metadata = await svgMetadata(image);
  }
  if (!metadata) throw new Error('This image has no editable Excalidraw scene.');
  const payload: unknown = JSON.parse(metadata);
  if (!object(payload)) invalidScene();
  const scene = Object.hasOwn(payload, 'encoded') ? await decodeScene(payload) : payload;
  const validated = validateSceneJson(scene);
  // Check that the native editor can load the scene before keeping the original elements.
  const { elements } = await loadFromBlob(sceneBlob(validated), null, null);
  return sceneBlob({
    ...validated,
    frame: validated.frame ?? (dimensions && previewFrame(elements, ...dimensions))
  });
}

async function decodeScene(payload: Record<string, unknown>): Promise<unknown> {
  const { encoded, encoding, compressed } = payload;
  if (encoding !== 'bstring' || typeof encoded !== 'string' || encoded.length > MAX_SCENE_BYTES) {
    invalidScene();
  }
  const bytes = Uint8Array.from(encoded, (character) => character.charCodeAt(0));
  const decoder = new TextDecoder();
  let json = '';
  if (compressed === true) {
    // Native PNG metadata is zlib-compressed. Limit decoded size before parsing or restoring.
    const unpacked = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    const reader = unpacked.getReader();
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_SCENE_BYTES) {
          await reader.cancel();
          invalidScene();
        }
        json += decoder.decode(value, { stream: true });
      }
      json += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  } else {
    json = decoder.decode(bytes);
  }
  return JSON.parse(json);
}

function sceneContent(
  elements: unknown,
  files: unknown
): {
  elements: ExcalidrawElement[];
  files: BinaryFiles;
} {
  if (!Array.isArray(elements) || elements.length > MAX_ELEMENTS || !object(files)) invalidScene();
  const ids = new Set<string>();
  const usedFiles = new Set<string>();
  let points = 0;
  const visible = elements.filter((element: unknown) => {
    if (
      !object(element) ||
      typeof element.id !== 'string' ||
      !element.id ||
      ids.has(element.id) ||
      typeof element.type !== 'string' ||
      !DRAWING_TYPES.has(element.type) ||
      !['x', 'y', 'width', 'height'].every(
        (key) => typeof element[key] === 'number' && Number.isFinite(element[key])
      )
    )
      invalidScene();
    ids.add(element.id);
    if (element.isDeleted === true) return false;
    if (
      element.type === 'line' ||
      element.type === 'arrow' ||
      element.type === 'draw' ||
      element.type === 'freedraw'
    ) {
      if (!Array.isArray(element.points)) invalidScene();
      points += element.points.length;
      if (
        points > MAX_POINTS ||
        !element.points.every(
          (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)
        )
      )
        invalidScene();
    }
    if (element.type === 'image') {
      if (typeof element.fileId !== 'string') invalidScene();
      usedFiles.add(element.fileId);
    }
    return true;
  });
  let imageBytes = 0;
  const assets = [...usedFiles].map((id) => {
    const file = Object.hasOwn(files, id) ? files[id] : undefined;
    if (
      !object(file) ||
      file.id !== id ||
      typeof file.mimeType !== 'string' ||
      !IMAGE_MIME.test(file.mimeType) ||
      typeof file.dataURL !== 'string' ||
      MIME_DATA.exec(file.dataURL)?.[1] !== file.mimeType
    )
      invalidScene();
    imageBytes += file.dataURL.length;
    if (imageBytes > MAX_SCENE_BYTES) invalidScene();
    return [id, file];
  });
  return { elements: visible, files: Object.fromEntries(assets) };
}

function backgroundColor(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 100 || !CSS.supports('color', value)) {
    return '#ffffff';
  }
  return value;
}

function validateFrame(value: unknown): DrawingFrame | undefined {
  if (!object(value)) return undefined;
  const { x, y, width, height, pixelWidth, pixelHeight } = value;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    ![x, y, width, height, x + width, y + height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  const frame: DrawingFrame = { x, y, width, height };
  if (
    typeof pixelWidth === 'number' &&
    typeof pixelHeight === 'number' &&
    Number.isInteger(pixelWidth) &&
    Number.isInteger(pixelHeight) &&
    pixelWidth > 0 &&
    pixelHeight > 0
  ) {
    frame.pixelWidth = pixelWidth;
    frame.pixelHeight = pixelHeight;
  }
  return frame;
}

function validateSceneJson(value: unknown) {
  if (
    !object(value) ||
    value.type !== 'excalidraw' ||
    (value.version !== 1 && value.version !== 2)
  ) {
    invalidScene();
  }
  const { elements, files } = sceneContent(value.elements, value.files ?? {});
  const appState = {
    viewBackgroundColor: backgroundColor(
      object(value.appState) && value.appState.viewBackgroundColor
    )
  };
  return {
    type: value.type,
    version: value.version,
    elements,
    files,
    appState,
    frame: validateFrame(value.frame)
  };
}

function sceneBlob(scene: ReturnType<typeof validateSceneJson>) {
  // Keep native element data as it appeared in the image. The Excalidraw
  // importer normalizes it only when the user opens the editor.
  const blob = new Blob([JSON.stringify(scene)], { type: SCENE_MIME });
  if (blob.size > MAX_SCENE_BYTES) throw new Error('The drawing scene is too large.');
  return blob;
}

async function persistAsset(blob: Blob) {
  const storage = window.noteAssets;
  if (!storage) throw new Error('Local attachment storage is unavailable.');
  const url = await storage.saveBytes(await blob.arrayBuffer(), blob.type);
  if (!isNoteAssetUrl(url)) throw new Error('The drawing asset could not be saved.');
  return url;
}

function serializedScene(scene: DrawingScene) {
  const data = JSON.parse(serializeAsJSON(scene.elements, scene.appState, scene.files, 'local'));
  return sceneBlob(validateSceneJson({ ...data, frame: scene.frame }));
}

export async function loadDrawingScene(
  sceneUrl: string,
  previousPreviewUrl?: string
): Promise<DrawingScene> {
  const scene = await readLocalAsset(sceneUrl, MAX_SCENE_BYTES);
  if (scene.type !== SCENE_MIME) invalidScene();
  const validated = validateSceneJson(JSON.parse(await scene.text()));
  const { elements, files } = await loadFromBlob(sceneBlob(validated), null, null);
  let frame = validated.frame;
  if (!frame && previousPreviewUrl && elements.length) {
    // Older editable blocks have no stored frame. Recover it from the preview
    // dimensions before updating a label so the regenerated image stays in place.
    const preview = await readLocalAsset(previousPreviewUrl, MAX_IMAGE_BYTES);
    if (preview.type === PNG_MIME) {
      const header = await preview.slice(0, 24).arrayBuffer();
      const bytes = new Uint8Array(header);
      if (bytes.length === 24 && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
        const dimensions = new DataView(header);
        frame = previewFrame(elements, dimensions.getUint32(16), dimensions.getUint32(20));
      }
    }
  }
  return { elements, appState: validated.appState, files, frame };
}

export async function updateDrawingLabels(
  scene: DrawingScene,
  labels: ReadonlyMap<string, string>
): Promise<DrawingScene> {
  const changes = scene.elements.filter(
    (element): element is ExcalidrawTextElement =>
      element.type === 'text' &&
      !element.isDeleted &&
      labels.has(element.id) &&
      (element.originalText || element.text) !== labels.get(element.id)
  );
  if (!changes.length) return scene;

  // Load the scene's fonts before Excalidraw measures the new text and wraps it
  // to the existing shape. A minimal export avoids making a second full preview.
  await exportToCanvas({
    elements: changes.map((element) => newElementWith(element, { text: labels.get(element.id)! })),
    files: null,
    getDimensions: () => ({ width: 1, height: 1 })
  });
  const changedIds = new Set(changes.map(({ id }) => id));
  const restored = restoreElements(
    scene.elements.map((element) =>
      element.type === 'text' && changedIds.has(element.id)
        ? { ...element, text: labels.get(element.id)!, originalText: labels.get(element.id)! }
        : element
    ),
    null,
    { repairBindings: true, refreshDimensions: true }
  );
  const measured = new Map(restored.map((element) => [element.id, element]));
  const elements = scene.elements.map((element) => {
    const next = measured.get(element.id);
    if (element.type !== 'text' || next?.type !== 'text' || !changedIds.has(element.id)) {
      return element;
    }
    const horizontal = element.textAlign === 'right' ? 1 : element.textAlign === 'center' ? 0.5 : 0;
    const vertical =
      element.verticalAlign === 'bottom' ? 1 : element.verticalAlign === 'middle' ? 0.5 : 0;
    return newElementWith(element, {
      text: next.text,
      originalText: next.originalText,
      width: next.width,
      height: next.height,
      x: element.x + (element.width - next.width) * horizontal,
      y: element.y + (element.height - next.height) * vertical
    });
  });
  return { ...scene, elements };
}

export async function convertDrawingImage(previewUrl: string): Promise<DrawingAssets> {
  const preview = await readLocalAsset(previewUrl, MAX_IMAGE_BYTES);
  const scene = await sceneFromImage(preview);
  return { previewUrl, sceneUrl: await persistAsset(scene) };
}

export async function saveGeneratedDrawing(image: Blob): Promise<DrawingAssets> {
  const scene = await sceneFromImage(image);
  const [previewUrl, sceneUrl] = await Promise.all([persistAsset(image), persistAsset(scene)]);
  return { previewUrl, sceneUrl };
}

function resizedFrame(frame: DrawingFrame, [left, top, right, bottom]: readonly number[]) {
  const previousRight = frame.x + frame.width;
  const previousBottom = frame.y + frame.height;
  const x = left < frame.x ? left - PREVIEW_PADDING : frame.x;
  const y = top < frame.y ? top - PREVIEW_PADDING : frame.y;
  const width = (right > previousRight ? right + PREVIEW_PADDING : previousRight) - x;
  const height = (bottom > previousBottom ? bottom + PREVIEW_PADDING : previousBottom) - y;
  if (
    x === frame.x &&
    y === frame.y &&
    width === frame.width &&
    height === frame.height &&
    frame.pixelWidth &&
    frame.pixelHeight &&
    Math.max(frame.pixelWidth, frame.pixelHeight) <= MAX_PREVIEW_SIDE
  ) {
    return { ...frame, pixelWidth: frame.pixelWidth, pixelHeight: frame.pixelHeight };
  }
  const scale = Math.min(
    frame.pixelWidth ? frame.pixelWidth / frame.width : 2,
    MAX_PREVIEW_SIDE / Math.max(width, height)
  );
  return {
    x,
    y,
    width,
    height,
    pixelWidth: Math.max(1, Math.min(MAX_PREVIEW_SIDE, Math.ceil(width * scale))),
    pixelHeight: Math.max(1, Math.min(MAX_PREVIEW_SIDE, Math.ceil(height * scale)))
  };
}

async function framedPreview(
  native: Blob,
  frame: DrawingFrame & { pixelWidth: number; pixelHeight: number },
  bounds: readonly [number, number, number, number] | undefined,
  sourceScale: number,
  background: string
) {
  const canvas = document.createElement('canvas');
  canvas.width = frame.pixelWidth;
  canvas.height = frame.pixelHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The drawing preview could not be rendered.');
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (bounds) {
    const source = await createImageBitmap(native);
    try {
      const [left, top] = bounds;
      const scale = frame.pixelWidth / frame.width;
      context.drawImage(
        source,
        (left - PREVIEW_PADDING - frame.x) * scale,
        (top - PREVIEW_PADDING - frame.y) * scale,
        (source.width * scale) / sourceScale,
        (source.height * scale) / sourceScale
      );
    } finally {
      source.close();
    }
  }
  const raster = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('The drawing preview could not be saved.')),
      PNG_MIME
    );
  });
  // Keep Excalidraw's existing metadata chunk (including its CRC), so the PNG
  // remains importable. Canvas's own PNG encoder emits a fixed 12-byte IEND.
  const bytes = new Uint8Array(await native.arrayBuffer());
  const chunk = pngSceneChunk(bytes);
  if (!chunk) throw new Error('The drawing preview is missing its scene.');
  return new Blob(
    [raster.slice(0, -12), bytes.subarray(chunk.start, chunk.end), raster.slice(-12)],
    { type: PNG_MIME }
  );
}

export async function saveDrawingScene(
  scene: DrawingScene,
  keepFrame = false
): Promise<DrawingAssets> {
  const { elements, files } = sceneContent(scene.elements, scene.files);
  const appState = { viewBackgroundColor: backgroundColor(scene.appState.viewBackgroundColor) };
  const bounds = elements.length ? drawingBounds(elements) : undefined;
  const originalFrame = validateFrame(scene.frame);
  const frame =
    originalFrame &&
    resizedFrame(
      originalFrame,
      (!keepFrame && bounds) || [
        originalFrame.x,
        originalFrame.y,
        originalFrame.x + originalFrame.width,
        originalFrame.y + originalFrame.height
      ]
    );
  let sourceScale = 1;
  let preview = await exportToBlob({
    elements,
    files,
    appState: { ...appState, exportBackground: true, exportEmbedScene: true },
    mimeType: PNG_MIME,
    exportPadding: PREVIEW_PADDING,
    getDimensions(width, height) {
      if (!elements.length) return { width: 640, height: 360 };
      const scale = Math.min(2, MAX_PREVIEW_SIDE / Math.max(width, height));
      sourceScale = scale;
      return { width: Math.ceil(width * scale), height: Math.ceil(height * scale), scale };
    }
  });
  if (frame) {
    preview = await framedPreview(
      preview,
      frame,
      bounds,
      sourceScale,
      appState.viewBackgroundColor
    );
  }
  if (preview.size > MAX_IMAGE_BYTES) throw new Error('The drawing preview is too large.');
  const serialized = serializedScene({ elements, files, appState, frame });
  const [previewUrl, sceneUrl] = await Promise.all([
    persistAsset(preview),
    persistAsset(serialized)
  ]);
  return { previewUrl, sceneUrl };
}
