import {
  AI_DRAWING_LABEL_LIMIT,
  isAiDiagramOperation,
  isAiDrawingLabelOperation,
  isAiDrawingReplacementOperation,
  type AiDiagramOperation,
  type AiDrawingContext,
  type AiDrawingReplacementOperation
} from '../../../shared/ai';
import { isNoteAssetUrl } from '../../../shared/noteAssets';
import { blockNoteStorage, type BlockNoteDocument } from '@renderer/store/blockNoteStorage';
import type {
  NoteBlock as Block,
  NoteEditor as BlockNoteEditor,
  NotePartialBlock as PartialBlock
} from '@renderer/store/drawingBlockSchema';
import { parseResearchParagraphs } from './communityResearch';
import {
  AiEditValidationError,
  type AiContext,
  type AiEditorAdapter,
  type AiOperation
} from './editorRegistry';

type NoteItem = AiContext['items'][number];
type Inline = Extract<Block['content'], unknown[]>[number];
type TextRun = Extract<Inline, { type: 'text' }>;

const CONTEXT_ITEMS = 120;
const CONTEXT_BUDGET = 30_000;
const TEXT_LIMIT = 3200;
const MAX_DRAWINGS = 6;
const MAX_DRAWING_LABELS = 80;
const DRAWING_CONTEXT_BUDGET = 8_000;

const editableTypes = new Set([
  'paragraph',
  'heading',
  'quote',
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'toggleListItem'
]);

function inlineText(content: Inline) {
  return content.type === 'link' ? content.content.map((run) => run.text).join('') : content.text;
}

function textOf(block: Block) {
  if (Array.isArray(block.content)) return block.content.map(inlineText).join('');
  if (block.content?.type === 'tableContent') {
    return block.content.rows
      .map(({ cells }) =>
        cells
          .map((cell) => (Array.isArray(cell) ? cell : cell.content).map(inlineText).join(''))
          .join('\t')
      )
      .join('\n');
  }
  if ('caption' in block.props) {
    return [block.props.name, block.props.caption].filter(Boolean).join(' ');
  }
  return '';
}

function revision(block: Block) {
  const input = JSON.stringify(block.type === 'drawing' ? block.props : block.content ?? null);
  let hash = 2166136261;
  for (let index = 0; index < input.length; index++) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(16);
}

function indexBlocks(blocks: Block[], docId: string) {
  const index = new Map<string, { block: Block; parentId: string }>();
  function visit(children: Block[], parentId: string) {
    for (const block of children) {
      index.set(block.id, { block, parentId });
      visit(block.children, block.id);
    }
  }
  visit(blocks, docId);
  return index;
}

function itemOf(block: Block, parentId: string): NoteItem {
  const text = textOf(block);
  const type = editableTypes.has(block.type)
    ? block.type.endsWith('ListItem')
      ? 'list'
      : 'paragraph'
    : block.type;
  return {
    id: block.id,
    parentId,
    type,
    ...(type !== block.type ? { blockType: block.type } : {}),
    text: text.slice(0, TEXT_LIMIT),
    textRevision: revision(block),
    ...(text.length > TEXT_LIMIT ? { textTruncated: true } : {})
  };
}

function contextFor(docId: string, editor: BlockNoteEditor, title: string): AiContext {
  const blocks = indexBlocks(editor.document, docId);
  const selection = editor.getSelection()?.blocks.map(({ id }) => id) ?? [];
  const { $from, $to } = editor.prosemirrorState.selection;
  const singleRange =
    selection.length === 1 &&
    $from.sameParent($to) &&
    $from.parent.inlineContent &&
    $from.parentOffset < $to.parentOffset;
  const included = new Map<string, NoteItem>();
  const page: NoteItem = { id: docId, type: 'page', text: title.slice(0, TEXT_LIMIT) };
  let remaining = CONTEXT_BUDGET - JSON.stringify(page).length;
  let count = 1;
  let truncated = false;

  const include = (id: string) => {
    if (included.has(id)) return true;
    const entry = blocks.get(id);
    if (!entry || count >= CONTEXT_ITEMS) return false;
    const item = itemOf(entry.block, entry.parentId);
    if (selection.includes(id)) {
      if (singleRange && Array.isArray(entry.block.content)) {
        item.selectionStart = $from.parentOffset;
        item.selectionEnd = $to.parentOffset;
        item.selectedText = textOf(entry.block)
          .slice($from.parentOffset, $to.parentOffset)
          .slice(0, TEXT_LIMIT);
      } else {
        item.selectionPartial = true;
      }
    }
    const cost = JSON.stringify(item).length;
    if (cost > remaining) return false;
    remaining -= cost;
    count++;
    if (item.textTruncated) truncated = true;
    included.set(id, item);
    return true;
  };

  for (const id of selection) if (!include(id)) truncated = true;
  const items = [page];
  for (const id of blocks.keys()) {
    if (!include(id)) {
      truncated = true;
      break;
    }
    items.push(included.get(id)!);
    included.delete(id);
  }
  for (const item of included.values()) items.push({ ...item, outsideDocumentPrefix: true });
  return {
    kind: 'note',
    items,
    selection: selection.filter((id) => items.some((item) => item.id === id)),
    truncated
  };
}

async function withDrawingContext(editor: BlockNoteEditor, base: AiContext): Promise<AiContext> {
  const docId = base.items[0].id;
  const items = [...indexBlocks(editor.document, docId).values()]
    .filter(({ block }) => block.type === 'drawing')
    .map(({ block, parentId }) => itemOf(block, parentId));
  if (!items.length) return base;
  const selected = new Set(base.selection);
  const prioritized = [
    ...items.filter(({ id }) => selected.has(id)),
    ...items.filter(({ id }) => !selected.has(id))
  ];
  const { loadDrawingScene } = await import('./drawingAsset');
  const drawings: AiDrawingContext[] = [];
  const included = new Set(base.items.map(({ id }) => id));
  const extraItems: NoteItem[] = [];
  let remaining = DRAWING_CONTEXT_BUDGET;
  let truncated = base.truncated || items.length > MAX_DRAWINGS;
  for (const item of prioritized.slice(0, MAX_DRAWINGS)) {
    const { id, textRevision } = item;
    const block = editor.getBlock(id);
    if (
      block?.type !== 'drawing' ||
      revision(block) !== textRevision ||
      !isNoteAssetUrl(block.props.sceneUrl)
    ) {
      truncated = true;
      continue;
    }
    const drawing: AiDrawingContext = {
      id,
      name: (block.props.caption || block.props.name).slice(0, 160) || undefined,
      labels: []
    };
    const cost = JSON.stringify(drawing).length + 1;
    if (cost > remaining) {
      truncated = true;
      break;
    }
    try {
      const { elements } = await loadDrawingScene(block.props.sceneUrl);
      remaining -= cost;
      for (const element of elements) {
        if (element.type !== 'text' || element.isDeleted) continue;
        const text = element.originalText || element.text;
        if (!text.trim()) continue;
        const label = { id: element.id, text };
        const labelCost = JSON.stringify(label).length + 1;
        if (
          label.id.length > 160 ||
          label.text.length > AI_DRAWING_LABEL_LIMIT ||
          labelCost > remaining ||
          drawing.labels.length >= MAX_DRAWING_LABELS
        ) {
          truncated = true;
          continue;
        }
        remaining -= labelCost;
        drawing.labels.push(label);
      }
      drawings.push(drawing);
      if (!included.has(id)) extraItems.push({ ...item, outsideDocumentPrefix: true });
    } catch {
      truncated = true;
    }
  }
  return { ...base, items: [...base.items, ...extraItems], drawings, truncated };
}

function operationText(operation: AiOperation) {
  if (
    typeof operation.text !== 'string' ||
    !operation.text.trim() ||
    operation.text.length > 5000 ||
    operation.text.includes('\0')
  ) {
    throw new AiEditValidationError('invalid', 'The proposed paragraph needs valid plain text.');
  }
  return operation.text;
}

function replaceRange(content: Inline[], start: number, end: number, text: string): Inline[] {
  const before: Inline[] = [];
  const after: Inline[] = [];
  let styles: TextRun['styles'] | undefined;
  let offset = 0;
  for (const run of content) {
    const next = offset + inlineText(run).length;
    if (next <= start) before.push(run);
    else if (offset >= end) after.push(run);
    else {
      if (
        run.type !== 'text' ||
        (styles && JSON.stringify(styles) !== JSON.stringify(run.styles))
      ) {
        throw new AiEditValidationError(
          'format',
          'Select text with one style and without links, or insert a new paragraph.'
        );
      }
      styles = run.styles;
      if (offset < start) before.push({ ...run, text: run.text.slice(0, start - offset) });
      if (next > end) after.push({ ...run, text: run.text.slice(end - offset) });
    }
    offset = next;
  }
  return [...before, { type: 'text', text, styles: styles ?? {} }, ...after];
}

function diagramFor(
  editor: BlockNoteEditor,
  docId: string,
  operations: AiOperation[],
  base: AiContext
): AiDiagramOperation | undefined {
  if (!operations.some(({ type }) => type === 'appendDiagram')) return undefined;
  const [diagram] = operations;
  if (
    !editor.isEditable ||
    base.kind !== 'note' ||
    operations.length !== 1 ||
    !isAiDiagramOperation(diagram)
  ) {
    throw new AiEditValidationError('invalid', 'The proposed diagram is invalid.');
  }
  assertDiagramSource(docId, editor, base);
  return diagram;
}

function assertDiagramSource(docId: string, editor: BlockNoteEditor, base: AiContext) {
  const current = indexBlocks(editor.document, docId);
  for (const item of base.items) {
    if (item.id === docId) continue;
    const entry = current.get(item.id);
    const live = entry && itemOf(entry.block, entry.parentId);
    if (
      !live ||
      live.parentId !== item.parentId ||
      live.type !== item.type ||
      live.text !== item.text ||
      live.textRevision !== item.textRevision
    ) {
      throw new AiEditValidationError(
        'stale',
        'The source note changed while preparing the diagram. Send the instruction again.'
      );
    }
  }
}

async function saveDiagramBlock(diagram: AiDiagramOperation): Promise<PartialBlock> {
  const { previewUrl, sceneUrl } = await saveNewDiagram(diagram);
  return {
    type: 'drawing',
    props: { url: previewUrl, sceneUrl, name: diagram.title + '.png', caption: diagram.title }
  };
}

async function saveNewDiagram(diagram: AiDiagramOperation) {
  const [{ renderNoteDiagram }, { saveGeneratedDrawing }] = await Promise.all([
    import('./noteDiagram'),
    import('./drawingAsset')
  ]);
  return saveGeneratedDrawing(await renderNoteDiagram(diagram));
}

type DrawingEdit = {
  id: string;
  parentId: string;
  sceneUrl: string;
  previewUrl: string;
  revision: string;
  labels: Map<string, string>;
  replacement?: AiDrawingReplacementOperation;
};

function isDrawingEdit({ type }: AiOperation) {
  return type === 'setDrawingLabel' || type === 'replaceDrawing';
}

function drawingEdits(
  docId: string,
  editor: BlockNoteEditor,
  operations: AiOperation[],
  base: AiContext
) {
  if (!operations.some(isDrawingEdit)) return undefined;
  const drawingOperations = operations.filter(isDrawingEdit);
  const replacesDrawing = drawingOperations.some(({ type }) => type === 'replaceDrawing');
  if (
    !editor.isEditable ||
    base.kind !== 'note' ||
    operations.length > 30 ||
    operations.some(({ type }) => type === 'appendDiagram' || type === 'formatMarkdown') ||
    (replacesDrawing && drawingOperations.length !== 1)
  ) {
    throw new AiEditValidationError('invalid', 'These drawing edits cannot be applied together.');
  }
  const current = indexBlocks(editor.document, docId);
  const drawings = new Map(base.drawings?.map((drawing) => [drawing.id, drawing]));
  const expected = new Map(base.items.map((item) => [item.id, item]));
  const edits = new Map<string, DrawingEdit>();
  if (replacesDrawing) assertDiagramSource(docId, editor, base);
  for (const operation of drawingOperations) {
    if (!isAiDrawingLabelOperation(operation) && !isAiDrawingReplacementOperation(operation)) {
      throw new AiEditValidationError('invalid', 'The proposed drawing edit is invalid.');
    }
    const drawing = drawings.get(operation.id);
    const prior = expected.get(operation.id);
    const label =
      operation.type === 'setDrawingLabel'
        ? drawing?.labels.find(({ id }) => id === operation.labelId)
        : undefined;
    if (!drawing || prior?.type !== 'drawing' || (operation.type === 'setDrawingLabel' && !label)) {
      throw new AiEditValidationError('target', 'The proposed drawing or label is unavailable.');
    }
    const entry = current.get(operation.id);
    if (
      entry?.block.type !== 'drawing' ||
      entry.parentId !== prior.parentId ||
      !isNoteAssetUrl(entry.block.props.sceneUrl) ||
      revision(entry.block) !== prior.textRevision
    ) {
      throw new AiEditValidationError('stale', 'The drawing changed. Send the instruction again.');
    }
    let edit = edits.get(operation.id);
    if (!edit) {
      const { block, parentId } = entry;
      edit = {
        id: block.id,
        parentId,
        sceneUrl: block.props.sceneUrl,
        previewUrl: block.props.url,
        revision: revision(block),
        labels: new Map()
      };
      edits.set(edit.id, edit);
    }
    if (operation.type === 'replaceDrawing') {
      edit.replacement = operation;
    } else {
      if (edit.labels.has(operation.labelId)) {
        throw new AiEditValidationError('invalid', 'A drawing label can only be edited once.');
      }
      edit.labels.set(operation.labelId, operation.label);
    }
  }
  return [...edits.values()];
}

async function prepareDrawingEdits(
  docId: string,
  editor: BlockNoteEditor,
  edits: DrawingEdit[],
  noteOperations: AiOperation[],
  base: AiContext
) {
  const { loadDrawingScene, saveDrawingScene, updateDrawingLabels } = await import(
    './drawingAsset'
  );
  const updates = new Map<string, NonNullable<PartialBlock['props']>>();
  for (const { id, sceneUrl, previewUrl: previousPreviewUrl, labels, replacement } of edits) {
    if (replacement) {
      const { previewUrl, sceneUrl } = await saveNewDiagram({
        ...replacement,
        type: 'appendDiagram'
      });
      updates.set(id, {
        url: previewUrl,
        sceneUrl,
        name: replacement.title + '.png',
        caption: replacement.title
      });
      continue;
    }
    const original = await loadDrawingScene(sceneUrl, previousPreviewUrl);
    const visibleLabels = new Set(
      original.elements
        .filter(({ type, isDeleted }) => type === 'text' && !isDeleted)
        .map(({ id }) => id)
    );
    if ([...labels.keys()].some((labelId) => !visibleLabels.has(labelId))) {
      throw new AiEditValidationError(
        'stale',
        'The drawing labels changed. Send the instruction again.'
      );
    }
    const scene = await updateDrawingLabels(original, labels);
    if (scene !== original) {
      const { previewUrl, sceneUrl } = await saveDrawingScene(scene, true);
      updates.set(id, { url: previewUrl, sceneUrl });
    }
  }
  if (!updates.size && !noteOperations.length) {
    throw new AiEditValidationError(
      'unchanged',
      'The proposed edit would leave the drawing unchanged.'
    );
  }
  return () => {
    if (edits.some(({ replacement }) => replacement)) assertDiagramSource(docId, editor, base);
    const current = indexBlocks(editor.document, docId);
    for (const { id, parentId, sceneUrl, revision: sourceRevision } of edits) {
      const entry = current.get(id);
      if (
        entry?.block.type !== 'drawing' ||
        entry.parentId !== parentId ||
        entry.block.props.sceneUrl !== sceneUrl ||
        revision(entry.block) !== sourceRevision
      ) {
        throw new AiEditValidationError(
          'stale',
          'The drawing changed. Send the instruction again.'
        );
      }
    }
    const noteChanges = noteOperations.length
      ? planOperations(docId, editor, noteOperations, base)
      : [];
    editor.transact(() => {
      for (const change of noteChanges) change();
      for (const [id, props] of updates) editor.updateBlock(id, { props });
    });
    return [...updates.keys()];
  };
}

function planOperations(
  docId: string,
  editor: BlockNoteEditor,
  operations: AiOperation[],
  base: AiContext
) {
  if (
    !editor.isEditable ||
    base.kind !== 'note' ||
    operations.length === 0 ||
    operations.length > 30
  ) {
    throw new AiEditValidationError('invalid', 'This note edit cannot be applied.');
  }
  const existing = indexBlocks(editor.document, docId);
  const expected = new Map(base.items.map((item) => [item.id, item]));
  const replacements = new Set<string>();
  const insertionTails = new Map<string, string>();
  const changes: (() => void)[] = [];

  function target(id: unknown) {
    const prior = typeof id === 'string' ? expected.get(id) : undefined;
    if (!prior || prior.id === docId) {
      throw new AiEditValidationError('target', 'Choose a paragraph in the current note.');
    }
    const current = existing.get(prior.id);
    if (!current)
      throw new AiEditValidationError('stale', 'The target paragraph is no longer available.');
    const item = itemOf(current.block, current.parentId);
    if (
      prior.type !== item.type ||
      prior.parentId !== item.parentId ||
      prior.textRevision !== item.textRevision
    ) {
      throw new AiEditValidationError(
        'stale',
        'The target paragraph changed. Send the instruction again.'
      );
    }
    return { prior, block: current.block };
  }

  function append(blocks: PartialBlock[]) {
    changes.push(() => editor.insertBlocks(blocks, editor.document.at(-1)!, 'after'));
  }

  for (const operation of operations) {
    switch (operation.type) {
      case 'replaceText': {
        const { prior, block } = target(operation.id);
        const content = block.content;
        if (!editableTypes.has(block.type) || !Array.isArray(content)) {
          throw new AiEditValidationError('target', 'Choose a paragraph or list item to replace.');
        }
        if (prior.selectionPartial)
          throw new AiEditValidationError('range', 'Choose a single text range to replace.');
        if (replacements.has(block.id))
          throw new AiEditValidationError(
            'invalid',
            'Use a single replacement for each paragraph.'
          );
        const original = textOf(block);
        const start = prior.selectionStart ?? 0;
        const end = prior.selectionEnd ?? original.length;
        if (
          typeof start !== 'number' ||
          typeof end !== 'number' ||
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          end < start ||
          end > original.length ||
          (prior.textTruncated && prior.selectionStart === undefined) ||
          (prior.selectedText !== undefined && original.slice(start, end) !== prior.selectedText)
        ) {
          throw new AiEditValidationError(
            'range',
            'The selected text changed or is too large. Select a shorter range and try again.'
          );
        }
        const text = operationText(operation);
        replacements.add(block.id);
        if (original.slice(start, end) === text) break;
        const replacement = replaceRange(content, start, end, text);
        changes.push(() => editor.updateBlock(block, { content: replacement }));
        break;
      }
      case 'insertParagraph': {
        const { block } = target(operation.afterId);
        const text = operationText(operation);
        changes.push(() => {
          const [inserted] = editor.insertBlocks(
            [{ type: 'paragraph', content: text }],
            insertionTails.get(block.id) ?? block.id,
            'after'
          );
          insertionTails.set(block.id, inserted.id);
        });
        break;
      }
      case 'appendParagraph':
        append([{ type: 'paragraph', content: operationText(operation) }]);
        break;
      case 'appendResearch': {
        const { query, results } = parseResearchParagraphs(operation);
        append([
          { type: 'heading', props: { level: 2 }, content: query },
          ...results.map(
            ({ title, url, details }): PartialBlock => ({
              type: 'paragraph',
              content: [
                { type: 'link', href: url, content: [{ type: 'text', text: title, styles: {} }] },
                { type: 'text', text: details, styles: {} }
              ]
            })
          )
        ]);
        break;
      }
      default:
        throw new AiEditValidationError('invalid', 'This type of note edit is unavailable.');
    }
  }
  if (!changes.length)
    throw new AiEditValidationError(
      'unchanged',
      'The proposed edit would leave the note unchanged.'
    );
  return changes;
}

export function createBlockNoteAdapter({
  docId,
  editor,
  subscribe,
  flush,
  getHost,
  getTitle
}: {
  docId: string;
  editor: BlockNoteEditor;
  subscribe(listener: () => void): () => void;
  flush(): Promise<void>;
  getHost(): HTMLElement | null;
  getTitle(): string;
}): AiEditorAdapter {
  const document = (): BlockNoteDocument => ({ title: '', blocks: editor.document });
  return {
    docId,
    kind: 'note',
    context: () => contextFor(docId, editor, getTitle()),
    requestContext: () => withDrawingContext(editor, contextFor(docId, editor, getTitle())),
    capture: () => blockNoteStorage.capture(docId, document()),
    preview: (snapshot) => blockNoteStorage.preview(snapshot),
    validate(operations, base) {
      if (drawingEdits(docId, editor, operations, base)) {
        const noteOperations = operations.filter((operation) => !isDrawingEdit(operation));
        if (noteOperations.length) planOperations(docId, editor, noteOperations, base);
      } else if (!diagramFor(editor, docId, operations, base)) {
        planOperations(docId, editor, operations, base);
      }
    },
    prepareApply(operations, base) {
      const edits = drawingEdits(docId, editor, operations, base);
      if (edits) {
        return prepareDrawingEdits(
          docId,
          editor,
          edits,
          operations.filter((operation) => !isDrawingEdit(operation)),
          base
        );
      }
      const diagram = diagramFor(editor, docId, operations, base);
      if (!diagram) return;
      const source = editor.prosemirrorState.doc;
      return saveDiagramBlock(diagram).then((drawing) => () => {
        if (editor.prosemirrorState.doc !== source) {
          throw new AiEditValidationError(
            'stale',
            'The source note changed while preparing the diagram. Send the instruction again.'
          );
        }
        return editor.insertBlocks([drawing], editor.document.at(-1)!, 'after').map(({ id }) => id);
      });
    },
    apply(operations, base) {
      const changes = planOperations(docId, editor, operations, base);
      editor.transact(() => changes.forEach((change) => change()));
    },
    async restore(snapshot) {
      const before = JSON.stringify(document());
      const restored = await blockNoteStorage.prepareRestore(docId, snapshot, true);
      if (!getHost()?.isConnected || JSON.stringify(document()) !== before) {
        throw new Error('The note changed while the version was loading. Try again.');
      }
      editor.replaceBlocks(
        editor.document,
        restored.blocks.length ? restored.blocks : [{ type: 'paragraph' }]
      );
      await flush();
    },
    subscribe,
    flush,
    locate(ids) {
      const host = getHost();
      const target = ids
        .map((id) => host?.querySelector(`[data-id="${CSS.escape(id)}"]`))
        .find(Boolean);
      target?.scrollIntoView({ block: 'center' });
    }
  };
}
