import type {
  ArrowShape,
  ShapeStyles,
  TDAsset,
  TDBinding,
  TDDocument,
  TDPage,
  TDShape
} from '@tldraw/tldraw';

type JsonObject = Record<string, unknown>;
type Point = [number, number];

type StoreRecord = JsonObject & { id: string; typeName: string };

// 1.29.2 stores a numeric document version, independent of its package version.
const DOCUMENT_VERSION = 15.5;

export class UnsupportedTldrawContentError extends Error {
  constructor(content: string) {
    super(`tldraw 1.29.2 cannot preserve ${content}.`);
    this.name = 'UnsupportedTldrawContentError';
  }
}

function unsupported(content: string): never {
  throw new UnsupportedTldrawContentError(content);
}

export function isObject(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): never {
  throw new Error('Invalid tldraw document.');
}

function text(value: unknown, fallback?: string) {
  if (typeof value === 'string') return value;
  if (value === undefined && fallback !== undefined) return fallback;
  return invalid();
}

function number(value: unknown, fallback?: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value === undefined && fallback !== undefined) return fallback;
  return invalid();
}

function dimension(value: unknown, fallback?: number) {
  const size = number(value, fallback);
  return size > 0 ? size : invalid();
}

function point(value: unknown): Point {
  if (!isObject(value)) return invalid();
  return [number(value.x), number(value.y)];
}

function isPointArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))
  );
}

function safeId(value: unknown) {
  return typeof value === 'string' && value.length > 0 && !Object.hasOwn(Object.prototype, value);
}

function isMediaSource(src: unknown, type: 'image' | 'video') {
  return (
    typeof src === 'string' &&
    (/^https?:\/\//i.test(src) || src.toLowerCase().startsWith(`data:${type}/`))
  );
}

function isNativeDocument(value: unknown): value is JsonObject & { pages: unknown } {
  return isObject(value) && Object.hasOwn(value, 'pages');
}

function nativeDocument(value: JsonObject): TDDocument {
  const { pages, pageStates, assets } = value;
  if (!isObject(pages) || !Object.keys(pages).length || !isObject(pageStates)) return invalid();
  if (number(value.version, 0) > DOCUMENT_VERSION)
    return unsupported('this newer document version');

  const nativeTypes = [
    'rectangle',
    'ellipse',
    'triangle',
    'draw',
    'arrow',
    'text',
    'group',
    'sticky',
    'image',
    'video'
  ];
  for (const [id, page] of Object.entries(pages)) {
    if (
      !safeId(id) ||
      !isObject(page) ||
      page.id !== id ||
      !isObject(page.shapes) ||
      !isObject(page.bindings)
    ) {
      return invalid();
    }
    const state = pageStates[id];
    if (
      !isObject(state) ||
      state.id !== id ||
      !Array.isArray(state.selectedIds) ||
      !isObject(state.camera) ||
      !isPointArray(state.camera.point)
    ) {
      return invalid();
    }
    dimension(state.camera.zoom);
    const shapes = page.shapes;
    for (const [shapeId, shape] of Object.entries(shapes)) {
      if (
        !safeId(shapeId) ||
        !isObject(shape) ||
        shape.id !== shapeId ||
        !isPointArray(shape.point) ||
        !isObject(shape.style) ||
        typeof shape.type !== 'string'
      ) {
        return invalid();
      }
      if (!nativeTypes.includes(shape.type)) return unsupported(`the ${shape.type} shape`);
      const visited = new Set([shapeId]);
      let parentId = text(shape.parentId);
      while (parentId !== id) {
        const parent = shapes[parentId];
        if (visited.has(parentId) || !isObject(parent) || parent.type !== 'group') return invalid();
        visited.add(parentId);
        parentId = text(parent.parentId);
      }
      switch (shape.type) {
        case 'rectangle':
        case 'triangle':
        case 'sticky':
        case 'group':
        case 'image':
        case 'video':
          if (!isPointArray(shape.size)) return invalid();
          break;
        case 'ellipse':
          if (!isPointArray(shape.radius)) return invalid();
          break;
        case 'draw':
          if (!Array.isArray(shape.points) || !shape.points.every(isPointArray)) return invalid();
          break;
        case 'arrow':
          if (!isObject(shape.handles)) return invalid();
          for (const terminal of ['start', 'end', 'bend']) {
            const handle = shape.handles[terminal];
            if (!isObject(handle) || !isPointArray(handle.point)) return invalid();
            if (typeof handle.bindingId === 'string') {
              const binding = page.bindings[handle.bindingId];
              if (
                !isObject(binding) ||
                binding.fromId !== shapeId ||
                (binding.handleId !== terminal && number(value.version, 0) > 13)
              ) {
                return invalid();
              }
            }
          }
          break;
        case 'text':
          text(shape.text);
          break;
      }
      if (
        shape.type === 'group' &&
        (!Array.isArray(shape.children) ||
          shape.children.some(
            (child) =>
              !safeId(child) ||
              !isObject(shapes[child as string]) ||
              (shapes[child as string] as JsonObject).parentId !== shapeId
          ))
      ) {
        return invalid();
      }
      if (shape.type === 'image' || shape.type === 'video') {
        const assetId = text(shape.assetId);
        const asset = isObject(assets) ? assets[assetId] : undefined;
        if (
          !isObject(asset) ||
          asset.id !== assetId ||
          asset.type !== shape.type ||
          !isPointArray(asset.size)
        )
          return invalid();
        if (!isMediaSource(asset.src, shape.type))
          return unsupported('a media asset without an embedded or web source');
      }
    }
    for (const [bindingId, binding] of Object.entries(page.bindings)) {
      if (
        !safeId(bindingId) ||
        !isObject(binding) ||
        binding.id !== bindingId ||
        !Object.hasOwn(shapes, text(binding.fromId)) ||
        !Object.hasOwn(shapes, text(binding.toId))
      ) {
        return invalid();
      }
    }
  }
  if (Object.keys(pageStates).some((id) => !Object.hasOwn(pages, id))) return invalid();
  if (assets !== undefined && !isObject(assets)) return invalid();
  // The MIT loader may migrate older native files in place. Keep that isolated from storage.
  return structuredClone(value) as unknown as TDDocument;
}

export function makeTldrawFile(document: TDDocument) {
  return { name: document.name, fileHandle: null, document };
}

function pageState(id: string, camera?: JsonObject): TDDocument['pageStates'][string] {
  return {
    id,
    selectedIds: [],
    camera: camera
      ? { point: [number(camera.x), number(camera.y)], zoom: dimension(camera.z) }
      : { point: [0, 0], zoom: 1 }
  };
}

export function blankTldrawDocument(): TDDocument {
  return {
    id: 'doc',
    name: 'New Document',
    version: DOCUMENT_VERSION,
    pages: { page: { id: 'page', name: 'Page 1', childIndex: 1, shapes: {}, bindings: {} } },
    pageStates: { page: pageState('page') },
    assets: {}
  };
}

function byIndex(a: StoreRecord, b: StoreRecord) {
  const left = text(a.index);
  const right = text(b.index);
  return left < right ? -1 : left > right ? 1 : 0;
}

function modernText(props: JsonObject) {
  if (props.richText === undefined) return text(props.text, '');
  const rich = props.richText;
  if (!isObject(rich) || rich.type !== 'doc' || !Array.isArray(rich.content)) return invalid();
  return rich.content
    .map((paragraph: unknown) => {
      if (!isObject(paragraph) || paragraph.type !== 'paragraph')
        return unsupported('rich text formatting');
      if (paragraph.content === undefined) return '';
      if (!Array.isArray(paragraph.content)) return invalid();
      return paragraph.content
        .map((part: unknown) => {
          if (
            !isObject(part) ||
            (part.type !== 'text' && part.type !== 'hardBreak') ||
            (Array.isArray(part.marks) && part.marks.length)
          ) {
            return unsupported('rich text formatting');
          }
          return part.type === 'hardBreak' ? '\n' : text(part.text);
        })
        .join('');
    })
    .join('\n');
}

function modernStyle(props: JsonObject): ShapeStyles {
  const colors = {
    black: 'black',
    grey: 'gray',
    'light-violet': 'violet',
    violet: 'violet',
    blue: 'blue',
    'light-blue': 'cyan',
    yellow: 'yellow',
    orange: 'orange',
    green: 'green',
    'light-green': 'green',
    'light-red': 'red',
    red: 'red',
    white: 'white',
    'semi-transparent': 'black'
  } as const;
  const color = text(props.color, 'black');
  if (!Object.hasOwn(colors, color)) return unsupported(`the ${color} color`);
  const size = text(props.size, 'm');
  const dash = text(props.dash, 'draw');
  const font = text(props.font, 'draw');
  if (
    !['s', 'm', 'l', 'xl'].includes(size) ||
    !['draw', 'solid', 'dashed', 'dotted'].includes(dash) ||
    !['draw', 'sans', 'serif', 'mono'].includes(font)
  ) {
    return unsupported('a newer drawing style');
  }
  const align = text(props.textAlign ?? props.align, 'middle').replace('-legacy', '');
  if (!['start', 'middle', 'end', 'justify'].includes(align))
    return unsupported('this text alignment');
  return {
    color: colors[color as keyof typeof colors],
    size: size === 's' ? 'small' : size === 'm' ? 'medium' : 'large',
    dash,
    font: font === 'draw' ? 'script' : font,
    textAlign: align,
    isFilled: props.fill !== undefined && props.fill !== 'none',
    scale: dimension(props.scale, 1)
  } as ShapeStyles;
}

function propsOf(record: StoreRecord): JsonObject {
  return isObject(record.props) ? record.props : invalid();
}

function readRecord(value: unknown): StoreRecord {
  if (!isObject(value) || !safeId(value.id) || typeof value.typeName !== 'string') return invalid();
  return value as StoreRecord;
}

function convertAsset(record: StoreRecord): TDAsset {
  if (record.type !== 'image' && record.type !== 'video')
    return unsupported(`the ${text(record.type)} media asset`);
  const props = propsOf(record);
  const src = text(props.src);
  if (!isMediaSource(src, record.type)) {
    return unsupported('a media asset without an embedded or web source');
  }
  return {
    id: record.id,
    type: record.type,
    src,
    fileName: text(props.name, record.id),
    size: [dimension(props.w), dimension(props.h)]
  } as TDAsset;
}

function arrowHandles(start: Point, end: Point, bend: number): ArrowShape['handles'] {
  const delta: Point = [end[0] - start[0], end[1] - start[1]];
  const length = Math.hypot(...delta);
  const curve = length === 0 ? 0 : bend / length;
  return {
    start: { id: 'start', index: 0, point: start, canBind: true },
    end: { id: 'end', index: 1, point: end, canBind: true },
    bend: {
      id: 'bend',
      index: 2,
      point: [
        (start[0] + end[0]) / 2 + delta[1] * curve,
        (start[1] + end[1]) / 2 - delta[0] * curve
      ]
    }
  };
}

function arrowTerminal(value: unknown): Point {
  if (!isObject(value)) return invalid();
  if (value.type === 'binding') return [0, 0];
  return point(value);
}

function arrowDecoration(value: unknown) {
  if (value === undefined || value === 'none') return undefined;
  if (value === 'arrow') return value;
  return unsupported(`the ${text(value)} arrowhead`);
}

function convertShape(
  record: StoreRecord,
  parentId: string,
  childIndex: number,
  at: Point
): TDShape {
  const type = text(record.type);
  const props = propsOf(record);
  const base = {
    id: record.id,
    parentId,
    childIndex,
    point: at,
    rotation: number(record.rotation, 0),
    name: type,
    isLocked: record.isLocked === true,
    style: modernStyle(props)
  };
  if (
    props.url ||
    props.altText ||
    props.crop ||
    props.flipX ||
    props.flipY ||
    number(record.opacity, 1) !== 1
  ) {
    return unsupported('linked, cropped, flipped or translucent objects');
  }
  switch (type) {
    case 'geo': {
      const geometry = text(props.geo);
      if (!['rectangle', 'ellipse', 'triangle'].includes(geometry))
        return unsupported(`the ${geometry} shape`);
      const scale = dimension(props.scale, 1);
      const width = dimension(props.w) * scale;
      const height = dimension(number(props.h) + number(props.growY, 0)) * scale;
      const label = modernText(props);
      // The modern editor defaults labels to black. The MIT editor uses the shape color.
      if (
        label &&
        props.labelColor &&
        props.labelColor !== 'black' &&
        props.color !== props.labelColor
      )
        return unsupported('separate shape label colors');
      const x = base.style.textAlign === 'start' ? 0.2 : base.style.textAlign === 'end' ? 0.8 : 0.5;
      const y = props.verticalAlign === 'start' ? 0.2 : props.verticalAlign === 'end' ? 0.8 : 0.5;
      const labelPoint = [x, y];
      return (
        geometry === 'ellipse'
          ? { ...base, type: geometry, radius: [width / 2, height / 2], label, labelPoint }
          : { ...base, type: geometry, size: [width, height], label, labelPoint }
      ) as TDShape;
    }
    case 'text':
      return { ...base, type, text: modernText(props) } as TDShape;
    case 'note': {
      const scale = dimension(props.scale, 1);
      return {
        ...base,
        type: 'sticky',
        size: [200 * scale, (200 + number(props.growY, 0)) * scale],
        text: modernText(props)
      } as TDShape;
    }
    case 'image':
    case 'video':
      return {
        ...base,
        type,
        assetId: text(props.assetId),
        size: [dimension(props.w), dimension(props.h)],
        ...(type === 'video' && {
          isPlaying: props.playing === true,
          currentTime: number(props.time, 0)
        })
      } as TDShape;
    case 'draw': {
      if (!Array.isArray(props.segments)) return invalid();
      const points = props.segments.flatMap((segment: unknown) => {
        if (!isObject(segment)) return invalid();
        if (!Array.isArray(segment.points)) return unsupported('compressed drawing paths');
        return segment.points.map((entry: unknown) => {
          const [x, y] = point(entry);
          return isObject(entry) && entry.z !== undefined ? [x, y, number(entry.z)] : [x, y];
        });
      });
      if (!points.length) return invalid();
      return { ...base, type, points, isComplete: props.isComplete !== false } as TDShape;
    }
    case 'line': {
      const handles = props.points ?? props.handles;
      if (!isObject(handles)) return invalid();
      const points = Object.values(handles)
        .map((handle) => {
          if (!isObject(handle)) return invalid();
          return { index: text(handle.index), point: point(handle.point ?? handle) };
        })
        .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
      if (points.length !== 2) return unsupported('a line with multiple segments');
      return {
        ...base,
        type: 'arrow',
        bend: 0,
        handles: arrowHandles(points[0].point, points[1].point, 0),
        decorations: {}
      } as TDShape;
    }
    case 'arrow': {
      if (props.kind === 'elbow') return unsupported('an elbow arrow');
      const start = arrowTerminal(props.start);
      const end = arrowTerminal(props.end);
      const bend = number(props.bend, 0);
      const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
      return {
        ...base,
        type,
        handles: arrowHandles(start, end, bend),
        bend: length ? (2 * bend) / length : 0,
        label: modernText(props),
        labelPoint: [number(props.labelPosition, 0.5), 0.5],
        decorations: {
          start: arrowDecoration(props.arrowheadStart),
          end: arrowDecoration(props.arrowheadEnd)
        }
      } as TDShape;
    }
    case 'group':
      return { ...base, type, size: [1, 1], children: [] } as TDShape;
    default:
      return unsupported(`the ${type} shape`);
  }
}

function shapeBox(shape: TDShape) {
  if ('size' in shape) return shape.size;
  if ('radius' in shape) return [shape.radius[0] * 2, shape.radius[1] * 2];
  if ('points' in shape)
    return [Math.max(...shape.points.map(([x]) => x)), Math.max(...shape.points.map(([, y]) => y))];
  return [1, 1];
}

function fillGroupBounds(
  group: Extract<TDShape, { children: string[] }>,
  shapes: TDPage['shapes']
) {
  const children = group.children.map((id) => shapes[id]);
  if (!children.length) return;
  const bounds = children.map((child) => {
    if (child.type === 'group') fillGroupBounds(child, shapes);
    const [width, height] = shapeBox(child);
    const [x, y] = child.point;
    return [x, y, x + width, y + height];
  });
  const x = Math.min(...bounds.map((bound) => bound[0]));
  const y = Math.min(...bounds.map((bound) => bound[1]));
  group.point = [x, y];
  group.size = [
    Math.max(1, Math.max(...bounds.map((bound) => bound[2])) - x),
    Math.max(1, Math.max(...bounds.map((bound) => bound[3])) - y)
  ];
}

function bindArrow(
  page: TDPage,
  arrow: ArrowShape,
  terminal: 'start' | 'end',
  id: string,
  toId: string,
  props: JsonObject
) {
  const target = Object.hasOwn(page.shapes, toId) ? page.shapes[toId] : undefined;
  if (
    !target ||
    target.id === arrow.id ||
    Object.hasOwn(page.bindings, id) ||
    arrow.handles[terminal].bindingId
  )
    return invalid();
  if (props.isExact === true || (props.snap && props.snap !== 'none' && props.snap !== 'center'))
    return unsupported('exact arrow anchors');
  const anchor = props.isPrecise === false ? [0.5, 0.5] : point(props.normalizedAnchor);
  const [width, height] = shapeBox(target);
  const coordinate = [
    target.point[0] + width * anchor[0] - arrow.point[0],
    target.point[1] + height * anchor[1] - arrow.point[1]
  ];
  arrow.handles[terminal].point = coordinate;
  arrow.handles[terminal].bindingId = id;
  page.bindings[id] = {
    id,
    fromId: arrow.id,
    toId,
    handleId: terminal,
    distance: 16,
    point: anchor
  } as TDBinding;
}

function modernDocument(value: JsonObject): TDDocument {
  const holder =
    isObject(value.document) && isObject(value.document.store) ? value.document : value;
  const schema = holder.schema;
  if (!isObject(schema) || ![1, 2].includes(number(schema.schemaVersion))) return invalid();
  const store = holder.store;
  const records = isObject(store)
    ? Object.entries(store).map(([key, entry]) => {
        const record = readRecord(entry);
        return record.id === key ? record : invalid();
      })
    : holder.tldrawFileFormatVersion === 1 && Array.isArray(holder.records)
    ? holder.records.map(readRecord)
    : invalid();
  if (new Set(records.map(({ id }) => id)).size !== records.length) return invalid();
  if (!records.length) return blankTldrawDocument();
  const byType = (type: string) => records.filter((record) => record.typeName === type);
  const pages = byType('page').sort(byIndex);
  const assetRecords = byType('asset');
  const shapes = byType('shape').sort(byIndex);
  const bindings = byType('binding');
  const supportingTypes = [
    'document',
    'page',
    'shape',
    'asset',
    'binding',
    'camera',
    'instance',
    'instance_page_state',
    'instance_presence',
    'pointer',
    'user'
  ];
  const other = records.find(({ typeName }) => !supportingTypes.includes(typeName));
  if (other) return unsupported(`the ${other.typeName} record`);
  if (!pages.length) return invalid();

  const document = blankTldrawDocument();
  const metadata = byType('document')[0];
  document.id = metadata?.id ?? document.id;
  document.name = text(metadata?.name, document.name) || document.name;
  const session = isObject(value.session) ? value.session : undefined;
  const storedPageStates = session?.pageStates;
  const pageStates = Array.isArray(storedPageStates) ? storedPageStates : [];
  const current =
    session?.currentPageId ??
    (isObject(value.instanceState) ? value.instanceState.currentPageId : undefined);
  const indexedPages = new Map(pages.map(({ id }, index) => [id, index]));
  if (typeof current === 'string' && indexedPages.has(current)) {
    const index = indexedPages.get(current)!;
    pages.unshift(pages.splice(index, 1)[0]);
  }
  document.pages = Object.fromEntries(
    pages.map(({ id, name }) => [
      id,
      {
        id,
        name: text(name, 'Page'),
        childIndex: indexedPages.get(id)! + 1,
        shapes: {},
        bindings: {}
      }
    ])
  );
  const cameras = new Map(byType('camera').map((camera) => [camera.id, camera]));
  document.pageStates = Object.fromEntries(
    pages.map(({ id }) => {
      const state = pageStates.find((entry) => isObject(entry) && entry.pageId === id);
      return [
        id,
        pageState(id, isObject(state?.camera) ? state.camera : cameras.get(`camera:${id}`))
      ];
    })
  );
  document.assets = Object.fromEntries(
    assetRecords.map((asset) => [asset.id, convertAsset(asset)])
  );
  const shapesById = new Map(shapes.map((shape) => [shape.id, shape]));
  const pageOf = new Map<string, TDPage>();
  shapes.forEach((record, index) => {
    const parent = text(record.parentId);
    let pageId = parent;
    const at: Point = [number(record.x), number(record.y)];
    const visited = new Set([record.id]);
    while (!indexedPages.has(pageId)) {
      const group = shapesById.get(pageId);
      if (!group || visited.has(pageId)) return invalid();
      if (group.type !== 'group' || number(group.rotation, 0) !== 0)
        return unsupported('nested shapes inside rotated groups or frames');
      visited.add(pageId);
      at[0] += number(group.x);
      at[1] += number(group.y);
      pageId = text(group.parentId);
    }
    const page = document.pages[pageId];
    const shape = convertShape(record, parent, index + 1, at);
    if (shape.type === 'image' || shape.type === 'video') {
      if (
        !Object.hasOwn(document.assets, shape.assetId) ||
        String(document.assets[shape.assetId].type) !== shape.type
      )
        return invalid();
    }
    page.shapes[shape.id] = shape;
    pageOf.set(shape.id, page);
  });
  for (const page of Object.values(document.pages)) {
    for (const shape of Object.values(page.shapes)) {
      if (shape.parentId === page.id) continue;
      const parent = page.shapes[shape.parentId];
      if (parent.type !== 'group') return invalid();
      parent.children.push(shape.id);
    }
    for (const shape of Object.values(page.shapes)) {
      if (shape.type === 'group' && shape.parentId === page.id) fillGroupBounds(shape, page.shapes);
    }
  }
  for (const binding of bindings) {
    if (binding.type !== 'arrow') return unsupported(`the ${text(binding.type)} binding`);
    const page = pageOf.get(text(binding.fromId));
    const arrow = page?.shapes[text(binding.fromId)];
    const props = propsOf(binding);
    const { terminal } = props;
    if (!page || arrow?.type !== 'arrow' || (terminal !== 'start' && terminal !== 'end'))
      return invalid();
    bindArrow(page, arrow, terminal, binding.id, text(binding.toId), props);
  }
  for (const record of shapes) {
    if (record.type !== 'arrow') continue;
    const page = pageOf.get(record.id)!;
    const shape = page.shapes[record.id] as ArrowShape;
    const props = propsOf(record);
    for (const terminal of ['start', 'end'] as const) {
      const endpoint = props[terminal];
      if (isObject(endpoint) && endpoint.type === 'binding') {
        bindArrow(
          page,
          shape,
          terminal,
          `${record.id}-${terminal}`,
          text(endpoint.boundShapeId),
          endpoint
        );
      }
    }
    const { start, end, bend } = shape.handles;
    const displacement = number(props.bend, 0);
    const length = Math.hypot(end.point[0] - start.point[0], end.point[1] - start.point[1]);
    shape.bend = length ? (2 * displacement) / length : 0;
    bend.point = arrowHandles(start.point as Point, end.point as Point, displacement).bend.point;
  }
  return document;
}

export function toTldrawDocument(value: unknown): TDDocument {
  if (!isObject(value)) return invalid();
  if (isNativeDocument(value)) return nativeDocument(value);
  if (isNativeDocument(value.document)) return nativeDocument(value.document);
  return modernDocument(value);
}

export function getOriginalTldrawSnapshot(value: JsonObject): JsonObject | undefined {
  if (isObject(value.revezoneOriginal)) return value.revezoneOriginal;
  if (isNativeDocument(value) || isNativeDocument(value.document)) return undefined;
  return value;
}
