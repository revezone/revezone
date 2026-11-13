import {
  AlignStyle,
  ColorStyle,
  DashStyle,
  FontStyle,
  SizeStyle,
  TDShapeType,
  TLDR
} from '@tldraw/tldraw';
import type { TDDocument, TDShape, TDBinding, TldrawApp, TldrawCommand } from '@tldraw/tldraw';
import { toTldrawDocument } from '@renderer/store/tldrawIndexeddb';
import type { JsonValue } from '../../../shared/versionHistory';
import { AiEditValidationError } from './editorRegistry';
import type { AiContext, AiEditorAdapter, AiOperation } from './editorRegistry';

const SNAPSHOT_FORMAT = 'revezone-tldraw-v1';
const MAX_CONTEXT_ITEMS = 100;
const NODE_WIDTH = 220;
const NODE_HEIGHT = 104;
const ARROW_GAP = 16;
const nodeTypes = {
  rectangle: TDShapeType.Rectangle,
  ellipse: TDShapeType.Ellipse,
  triangle: TDShapeType.Triangle
} as const;
const nodeStyle = {
  color: ColorStyle.Blue,
  size: SizeStyle.Medium,
  dash: DashStyle.Solid,
  font: FontStyle.Sans,
  textAlign: AlignStyle.Middle,
  isFilled: true
};

type ContextItem = AiContext['items'][number];
type Bounds = ReturnType<TldrawApp['getShapeBounds']>;
type Endpoint = { id: string; center: [number, number] };
type NativeArrowBinding = TDBinding & { type: 'arrow' };

function labelKey(shape: TDShape) {
  switch (shape.type) {
    case TDShapeType.Text:
    case TDShapeType.Sticky:
      return 'text';
    case TDShapeType.Rectangle:
    case TDShapeType.Ellipse:
    case TDShapeType.Triangle:
    case TDShapeType.Arrow:
      return 'label';
    default:
      return undefined;
  }
}

function shapeText(shape: TDShape) {
  const key = labelKey(shape);
  if (key === 'text' && 'text' in shape) return shape.text;
  if (key === 'label') return shape.label ?? '';
  return undefined;
}

function canonicalJson(value: unknown) {
  return JSON.stringify(value, (_key, entry) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((key) => [key, entry[key]])
        )
      : entry
  );
}

function isEditable(app: TldrawApp, shape: TDShape) {
  let parent = shape;
  const visited = new Set<string>();
  while (true) {
    if (app.readOnly || parent.isLocked || parent.isHidden || visited.has(parent.id)) return false;
    if (parent.parentId === app.currentPageId) return true;
    visited.add(parent.id);
    const next = app.page.shapes[parent.parentId];
    if (!next) return false;
    parent = next;
  }
}

function shapeItem(app: TldrawApp, shape: TDShape, bindings: TDBinding[]): ContextItem {
  const editable = isEditable(app, shape);
  const bounds = app.getShapeBounds(shape.id);
  const related = bindings.filter(({ fromId, toId }) => fromId === shape.id || toId === shape.id);
  const data = canonicalJson([shape, related, editable, bounds]);
  // Keep revisions compact for a drawing with many points.
  let hash = 0x811c9dc5;
  let second = 0x27d4eb2d;
  for (let i = 0; i < data.length; i++) {
    hash = Math.imul(hash ^ data.charCodeAt(i), 0x01000193);
    second = Math.imul(second ^ data.charCodeAt(i), 0x9e3779b1);
  }
  const item: ContextItem = {
    id: shape.id,
    type: shape.type,
    version: (hash >>> 0).toString(36) + ':' + (second >>> 0).toString(36),
    parentId: shape.parentId,
    ...(editable && labelKey(shape) ? { labelEditable: true } : {}),
    ...(editable && TLDR.getShapeUtil(shape).canBind ? { connectable: true } : {})
  };
  const label = shapeText(shape);
  if (label !== undefined) item.text = label.slice(0, 280);
  if (shape.type === TDShapeType.Arrow) {
    for (const binding of related) {
      if (binding.fromId !== shape.id) continue;
      if (binding.handleId === 'start') item.from = binding.toId;
      if (binding.handleId === 'end') item.to = binding.toId;
    }
  }
  return item;
}

function boardContext(app: TldrawApp): AiContext {
  const selection = new Set(app.selectedIds);
  const shapes = app.shapes.filter((shape) => !shape.isHidden);
  const prioritized = shapes.sort(
    (a, b) => Number(selection.has(b.id)) - Number(selection.has(a.id))
  );
  const bindings = app.bindings;
  const items = prioritized
    .slice(0, MAX_CONTEXT_ITEMS - 1)
    .map((shape) => shapeItem(app, shape, bindings));
  return {
    kind: 'board',
    boardEngine: 'tldraw',
    selection: items.filter((item) => selection.has(item.id)).map((item) => item.id),
    truncated: shapes.length >= MAX_CONTEXT_ITEMS,
    items: [{ id: app.currentPageId, type: 'page', text: app.page.name?.slice(0, 280) }, ...items]
  };
}

function requiredText(value: JsonValue, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
    throw new AiEditValidationError('invalid', 'The model returned an invalid board operation.');
  }
  return value;
}

function isUsableBounds(bounds: Bounds) {
  return [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(Number.isFinite);
}

function planBoard(app: TldrawApp, operations: AiOperation[], base: AiContext) {
  if (
    base.kind !== 'board' ||
    base.boardEngine !== 'tldraw' ||
    app.readOnly ||
    app.session ||
    operations.length === 0 ||
    operations.length > 30
  ) {
    throw new AiEditValidationError('invalid', 'This board edit cannot be applied.');
  }
  const pageId = app.currentPageId;
  if (base.items.find((item) => item.type === 'page')?.id !== pageId) {
    throw new AiEditValidationError(
      'stale',
      'The active canvas page changed while the edit was prepared.'
    );
  }

  const expected = new Map(base.items.map((item) => [item.id, item]));
  const current = app.page.shapes;
  const currentBindings = app.bindings;
  const nodes = new Map<string, Endpoint>();
  const created: TDShape[] = [];
  const bindings: NativeArrowBinding[] = [];
  const labels = new Map<string, { before: TDShape; after: TDShape }>();
  const pageBounds = app.shapes
    .filter((shape) => !shape.isHidden)
    .map((shape) => app.getShapeBounds(shape.id))
    .filter(isUsableBounds);
  const right = pageBounds.reduce((value, bounds) => Math.max(value, bounds.maxX), -Infinity);
  const top = pageBounds.reduce((value, bounds) => Math.min(value, bounds.minY), Infinity);
  const x = Number.isFinite(right)
    ? right + 64
    : (app.viewport.minX + app.viewport.maxX - NODE_WIDTH) / 2;
  const y = Number.isFinite(top) ? top : (app.viewport.minY + app.viewport.maxY - NODE_HEIGHT) / 2;
  let childIndex = TLDR.getTopChildIndex(app.state, pageId);

  function getExisting(id: string, capability: 'labelEditable' | 'connectable') {
    const original = expected.get(id);
    const shape = Object.hasOwn(current, id) ? current[id] : undefined;
    if (!original?.[capability]) {
      throw new AiEditValidationError('target', 'This shape does not support the requested edit.');
    }
    const item = shape && shapeItem(app, shape, currentBindings);
    if (!shape || !item || original.version !== item.version) {
      throw new AiEditValidationError(
        'stale',
        'A target shape changed while the edit was prepared.'
      );
    }
    if (!item[capability]) {
      throw new AiEditValidationError('target', 'This shape does not support the requested edit.');
    }
    return shape;
  }

  function getEndpoint(id: string): Endpoint {
    const node = nodes.get(id);
    if (node) return node;
    const shape = getExisting(id, 'connectable');
    const bounds = app.getShapeBounds(shape.id);
    if (!isUsableBounds(bounds)) {
      throw new AiEditValidationError('target', 'This shape cannot be connected.');
    }
    return {
      id: shape.id,
      center: [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2]
    };
  }

  // Allocate nodes first so connections can refer to any node in the batch.
  for (const operation of operations) {
    if (operation.type !== 'addNode') continue;
    const key = requiredText(operation.key, 80);
    const label = requiredText(operation.text, 180);
    const geometry = operation.shape ?? 'rectangle';
    if (
      nodes.has(key) ||
      Object.hasOwn(current, key) ||
      expected.has(key) ||
      typeof geometry !== 'string' ||
      !Object.hasOwn(nodeTypes, geometry)
    ) {
      throw new AiEditValidationError('invalid', 'The model returned an invalid board node.');
    }
    const type = nodeTypes[geometry as keyof typeof nodeTypes];
    const nodeX = x + (nodes.size % 3) * (NODE_WIDTH + 80);
    const nodeY = y + Math.floor(nodes.size / 3) * (NODE_HEIGHT + 56);
    if (!Number.isFinite(nodeX) || !Number.isFinite(nodeY)) {
      throw new AiEditValidationError('target', 'There is no usable position for the new shape.');
    }
    const id = crypto.randomUUID();
    const shape = TLDR.getShapeUtil(type).getShape({
      id,
      type,
      parentId: pageId,
      childIndex: childIndex++,
      point: [nodeX, nodeY],
      label,
      style: nodeStyle,
      ...(type === TDShapeType.Ellipse
        ? { radius: [NODE_WIDTH / 2, NODE_HEIGHT / 2] }
        : { size: [NODE_WIDTH, NODE_HEIGHT] })
    });
    created.push(shape);
    nodes.set(key, { id, center: [nodeX + NODE_WIDTH / 2, nodeY + NODE_HEIGHT / 2] });
  }

  const relabeled = new Set<string>();
  for (const operation of operations) {
    if (operation.type === 'addNode') continue;
    if (operation.type === 'setLabel') {
      const id = requiredText(operation.id, 160);
      const label = requiredText(operation.text, 240);
      const shape = getExisting(id, 'labelEditable');
      const key = labelKey(shape);
      if (!key) throw new AiEditValidationError('target', 'This shape has no editable label.');
      if (relabeled.has(id)) {
        throw new AiEditValidationError('invalid', 'The model changed the same label twice.');
      }
      relabeled.add(id);
      if (shapeText(shape) !== label)
        labels.set(id, { before: shape, after: { ...shape, [key]: label } });
      continue;
    }
    if (operation.type === 'connect') {
      const start = getEndpoint(requiredText(operation.from, 160));
      const end = getEndpoint(requiredText(operation.to, 160));
      if (
        start.id === end.id ||
        (start.center[0] === end.center[0] && start.center[1] === end.center[1])
      ) {
        throw new AiEditValidationError('target', 'The connection needs two distinct positions.');
      }
      const id = crypto.randomUUID();
      const bindingIds = { start: crypto.randomUUID(), end: crypto.randomUUID() };
      const dx = end.center[0] - start.center[0];
      const dy = end.center[1] - start.center[1];
      created.push(
        TLDR.getShapeUtil(TDShapeType.Arrow).getShape({
          id,
          parentId: pageId,
          childIndex: childIndex++,
          point: start.center,
          style: { ...nodeStyle, isFilled: false },
          handles: {
            start: {
              id: 'start',
              index: 0,
              point: [0, 0],
              canBind: true,
              bindingId: bindingIds.start
            },
            end: { id: 'end', index: 1, point: [dx, dy], canBind: true, bindingId: bindingIds.end },
            bend: { id: 'bend', index: 2, point: [dx / 2, dy / 2] }
          }
        })
      );
      for (const [handleId, endpoint] of [
        ['start', start],
        ['end', end]
      ] as const) {
        bindings.push({
          id: bindingIds[handleId],
          type: 'arrow',
          fromId: id,
          toId: endpoint.id,
          handleId,
          point: [0.5, 0.5],
          distance: ARROW_GAP
        });
      }
      continue;
    }
    throw new AiEditValidationError('invalid', 'This board operation is unsupported.');
  }

  if (!created.length && !labels.size) {
    throw new AiEditValidationError('unchanged', 'This edit does not change the canvas.');
  }
  return { created, labels, bindings };
}

function applyPlan(app: TldrawApp, { created, labels, bindings }: ReturnType<typeof planBoard>) {
  const pageId = app.currentPageId;
  if (!labels.size) {
    app.create(created, bindings);
  } else if (!created.length) {
    app.updateShapes(...Array.from(labels.values(), ({ after }) => after));
  } else {
    // The SDK exposes create and update as separate undo steps. Save the mixed edit as one command.
    const command: TldrawCommand = {
      id: 'revezone-ai-edit',
      before: {
        document: {
          pages: {
            [pageId]: {
              shapes: Object.fromEntries([
                ...created.map(({ id }) => [id, undefined]),
                ...Array.from(labels, ([id, { before }]) => [id, before])
              ]),
              bindings: Object.fromEntries(bindings.map(({ id }) => [id, undefined]))
            }
          },
          pageStates: { [pageId]: { selectedIds: [...app.selectedIds] } }
        }
      },
      after: {
        document: {
          pages: {
            [pageId]: {
              shapes: Object.fromEntries([
                ...created.map((shape) => [shape.id, shape]),
                ...Array.from(labels, ([id, { after }]) => [id, after])
              ]),
              bindings: Object.fromEntries(bindings.map((binding) => [binding.id, binding]))
            }
          },
          pageStates: { [pageId]: { selectedIds: created.map(({ id }) => id) } }
        }
      }
    };
    app.patchState(command.after, command.id);
    app.history = [...app.history, command];
  }
  if (created.length && app.viewport.width > 0 && app.viewport.height > 0) {
    const viewport = app.viewport;
    const outsideViewport = created.some(({ id }) => {
      const bounds = app.getShapeBounds(id);
      return (
        bounds.minX < viewport.minX ||
        bounds.maxX > viewport.maxX ||
        bounds.minY < viewport.minY ||
        bounds.maxY > viewport.maxY
      );
    });
    if (outsideViewport) app.zoomToSelection();
  }
}

function readSnapshot(snapshot: JsonValue): TDDocument {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    snapshot.format !== SNAPSHOT_FORMAT
  ) {
    throw new Error('This canvas version has an unsupported format.');
  }
  return toTldrawDocument(snapshot.data);
}

function captureDocument(app: TldrawApp): JsonValue {
  const pageStates = Object.fromEntries(
    Object.keys(app.document.pages).map((id) => [
      id,
      { id, camera: { point: [0, 0], zoom: 1 }, selectedIds: [] }
    ])
  );
  // Keep selection and viewport changes out of document history.
  const data = { ...app.document, pageStates };
  return JSON.parse(canonicalJson({ format: SNAPSHOT_FORMAT, data })) as JsonValue;
}

export function createTldrawAdapter(
  docId: string,
  app: TldrawApp,
  flush: () => Promise<void>
): AiEditorAdapter {
  return {
    docId,
    kind: 'tldraw',
    context: () => boardContext(app),
    capture: async () => captureDocument(app),
    validate: (operations, base) => {
      planBoard(app, operations, base);
    },
    apply: (operations, base) => applyPlan(app, planBoard(app, operations, base)),
    restore: async (snapshot) => {
      if (app.readOnly) throw new Error('This canvas is read-only.');
      const document = structuredClone(readSnapshot(snapshot));
      const currentPageId = app.currentPageId;
      for (const [id, state] of Object.entries(document.pageStates)) {
        if (Object.hasOwn(app.document.pageStates, id)) {
          state.camera = structuredClone(app.document.pageStates[id].camera);
        }
      }
      app.loadDocument(document);
      if (currentPageId !== app.currentPageId && Object.hasOwn(document.pages, currentPageId)) {
        app.changePage(currentPageId);
      }
    },
    preview(snapshot) {
      const document = readSnapshot(snapshot);
      const shapes = Object.values(document.pages).flatMap((page) => Object.values(page.shapes));
      const labels = shapes.flatMap((shape) => {
        const label = shapeText(shape);
        return label?.trim() ? [label.slice(0, 280)] : [];
      });
      if (labels.length) return labels.slice(0, 12);
      return shapes.length ? [`${shapes.length} ${shapes.length === 1 ? 'shape' : 'shapes'}`] : [];
    },
    subscribe: (listener) =>
      app.useStore.subscribe((current, previous) => {
        if (
          current.document.pages !== previous.document.pages ||
          current.document.assets !== previous.document.assets
        ) {
          listener();
        }
      }),
    flush,
    locate(ids) {
      const wanted = new Set(ids);
      const targets = app.shapes.filter((shape) => wanted.has(shape.id)).map(({ id }) => id);
      if (targets.length) app.select(...targets).zoomToSelection();
    }
  };
}
