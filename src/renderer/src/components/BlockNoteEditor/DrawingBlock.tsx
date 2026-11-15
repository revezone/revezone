import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { BlockNoteSchema, createExtension, defaultBlockSpecs } from '@blocknote/core';
import { FormattingToolbarExtension } from '@blocknote/core/extensions';
import { createReactBlockSpec } from '@blocknote/react';
import { CaptureUpdateAction, Excalidraw, MainMenu } from '@excalidraw/excalidraw';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import {
  Check,
  Maximize2,
  Minimize2,
  MousePointer2,
  Pencil,
  Redo2,
  Square,
  Type,
  Undo2,
  X
} from 'lucide-react';
import { loadDrawingScene, type DrawingScene } from '@renderer/ai/drawingAsset';
import {
  drawingBlockConfig,
  DrawingEditError,
  registerDrawingSession,
  type DrawingBlockProps
} from '@renderer/store/drawingBlockSchema';
import { isNoteAssetUrl } from '../../../../shared/noteAssets';
import { cameraForFrame, previewFrame, type DrawingFrame } from './drawingCamera';
import '@excalidraw/excalidraw/index.css';
import './drawingBlock.css';

type DrawingBlockOptions = {
  docId: string;
  save(id: string, base: DrawingBlockProps, scene: DrawingScene, keepFrame: boolean): Promise<void>;
  language(): string;
  theme(): 'light' | 'dark';
};

type DrawingCamera = Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>;
type InlineTool = 'selection' | 'text' | 'rectangle' | 'freedraw';

const drawingTools = [
  { type: 'selection', Icon: MousePointer2 },
  { type: 'text', Icon: Type },
  { type: 'freedraw', Icon: Pencil },
  { type: 'rectangle', Icon: Square }
] as const;

const drawingClipboard = createExtension(({ editor }) => ({
  key: 'drawingClipboard',
  mount() {
    const view = editor.prosemirrorView;
    const original = view.props.handleDOMEvents;
    const insideDrawing = (event: Event) =>
      event.target instanceof Element && !!event.target.closest('.rz-drawing-portal');
    // Leave clipboard events available to Excalidraw's document listeners.
    const handlers: typeof original = {
      ...original,
      paste: (view, event) => insideDrawing(event) || original?.paste?.(view, event),
      copy: (view, event) => insideDrawing(event) || original?.copy?.(view, event),
      cut: (view, event) => insideDrawing(event) || original?.cut?.(view, event)
    };
    view.setProps({ handleDOMEvents: handlers });
    return () => {
      if (!view.isDestroyed && view.props.handleDOMEvents === handlers) {
        view.setProps({ handleDOMEvents: original });
      }
    };
  }
}))();

const en = {
  edit: 'Edit drawing',
  unnamed: 'Drawing',
  load: 'Opening drawing…',
  loadError: 'Could not open this drawing. Try opening it again.',
  saveError: 'Could not save this drawing. Try again.',
  saving: 'Saving…',
  save: 'Save drawing',
  cancel: 'Cancel',
  expand: 'Expand drawing',
  collapse: 'Return to note',
  selection: 'Select',
  text: 'Text',
  freedraw: 'Draw',
  rectangle: 'Rectangle',
  undo: 'Undo',
  redo: 'Redo'
};
const zh = {
  edit: '编辑绘图',
  unnamed: '绘图',
  load: '正在打开绘图…',
  loadError: '无法打开这张绘图，请重新打开。',
  saveError: '无法确认绘图已保存，请重试。',
  saving: '正在保存…',
  save: '保存绘图',
  cancel: '取消',
  expand: '放大编辑',
  collapse: '收回正文',
  selection: '选择',
  text: '文字',
  freedraw: '手绘',
  rectangle: '矩形',
  undo: '撤销',
  redo: '重做'
};
const zhTW = {
  edit: '編輯繪圖',
  unnamed: '繪圖',
  load: '正在開啟繪圖…',
  loadError: '無法開啟這張繪圖，請重新開啟。',
  saveError: '無法確認繪圖已儲存，請重試。',
  saving: '正在儲存…',
  save: '儲存繪圖',
  cancel: '取消',
  expand: '放大編輯',
  collapse: '收回正文',
  selection: '選取',
  text: '文字',
  freedraw: '手繪',
  rectangle: '矩形',
  undo: '復原',
  redo: '重做'
};

function drawingLanguage(language: string) {
  const locale = language.toLowerCase();
  if (!locale.startsWith('zh')) return { code: 'en', copy: en };
  return /-(tw|hk|hant)\b/.test(locale)
    ? { code: 'zh-TW', copy: zhTW }
    : { code: 'zh-CN', copy: zh };
}

function sceneRevision(
  elements: readonly ExcalidrawElement[],
  { viewBackgroundColor }: Pick<AppState, 'viewBackgroundColor'>,
  files: BinaryFiles
) {
  return JSON.stringify([
    elements
      .filter(({ isDeleted }) => !isDeleted)
      .map(({ id, versionNonce }) => [id, versionNonce]),
    viewBackgroundColor,
    Object.keys(files).sort()
  ]);
}

function finishDrawingText(portal: HTMLElement) {
  const text = portal.querySelector<HTMLTextAreaElement>('textarea[data-type="wysiwyg"]');
  if (!text) return;
  text.blur();
  // The editor can leave its text input open after focus moves to a tool.
  if (text.isConnected) text.dispatchEvent(new FocusEvent('blur'));
}

function DrawingEditor({
  docId,
  base,
  language,
  theme,
  image,
  toolbar,
  showCanvas,
  close,
  save
}: {
  docId: string;
  base: DrawingBlockProps;
  language: string;
  theme: 'light' | 'dark';
  image: React.RefObject<HTMLImageElement>;
  toolbar: React.RefObject<HTMLDivElement>;
  showCanvas(ready: boolean): void;
  close(restoreFocus?: boolean): void;
  save(scene: DrawingScene, keepFrame: boolean): Promise<void>;
}) {
  const { code, copy } = drawingLanguage(language);
  const title = useId();
  const slot = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const expandedToggle = useRef<HTMLButtonElement>(null);
  const [portal] = useState(() => {
    const host = document.createElement('div');
    host.className = 'rz-drawing-portal';
    host.contentEditable = 'false';
    return host;
  });
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const inlineCamera = useRef<DrawingCamera>();
  const frame = useRef<DrawingFrame>();
  const originalRevision = useRef<string>();
  const pendingSave = useRef<Promise<boolean>>();
  const commit = useRef(saveAndClose);
  commit.current = saveAndClose;
  const [scene, setScene] = useState<DrawingScene>();
  const [isReady, setIsReady] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tool, setTool] = useState<AppState['activeTool']['type']>('selection');
  const [error, setError] = useState<string>();
  const name = base.caption || base.name || copy.unnamed;

  function fitImage(editor: ExcalidrawImperativeAPI) {
    const preview = image.current;
    const width = preview?.getBoundingClientRect().width;
    if (!frame.current && preview?.naturalWidth) {
      frame.current = previewFrame(
        editor.getSceneElements(),
        preview.naturalWidth,
        preview.naturalHeight
      );
    }
    const camera = frame.current && width && cameraForFrame(frame.current, width);
    if (!camera) return false;
    editor.updateScene({ appState: camera, captureUpdate: CaptureUpdateAction.NEVER });
    return true;
  }

  useLayoutEffect(() => {
    const inlineSlot = slot.current;
    if (!inlineSlot) return;
    const editor = api.current;
    if (expanded && editor) {
      const { scrollX, scrollY, zoom } = editor.getAppState();
      inlineCamera.current = { scrollX, scrollY, zoom };
    }
    (expanded ? document.body : inlineSlot).appendChild(portal);
    portal.toggleAttribute('data-expanded', expanded);
    editor?.refresh();
    if (expanded) {
      expandedToggle.current?.focus({ preventScroll: true });
      const app = document.getElementById('root');
      const wasInert = app?.inert;
      if (app) app.inert = true;
      // Let Excalidraw's resize observer measure the expanded canvas first.
      let fitFrame = requestAnimationFrame(() => {
        fitFrame = requestAnimationFrame(() => {
          if (editor?.getSceneElements().length) {
            editor.scrollToContent(undefined, {
              fitToViewport: true,
              viewportZoomFactor: 0.86,
              minZoom: inlineCamera.current?.zoom.value
            });
          }
        });
      });
      return () => {
        cancelAnimationFrame(fitFrame);
        if (app) app.inert = wasInert ?? false;
      };
    }
    if (inlineCamera.current && editor) {
      if (!fitImage(editor)) {
        editor.updateScene({
          appState: inlineCamera.current,
          captureUpdate: CaptureUpdateAction.NEVER
        });
      }
      inlineCamera.current = undefined;
    }
    toggle.current?.focus({ preventScroll: true });
    return undefined;
  }, [expanded, portal, image]);

  useLayoutEffect(() => {
    showCanvas(isReady && !expanded);
  }, [expanded, isReady, showCanvas]);

  useEffect(() => {
    const preview = image.current;
    if (!preview || expanded || !isReady) return;
    let width = preview.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = preview.getBoundingClientRect().width;
      if (next !== width && next > 0 && api.current) {
        width = next;
        fitImage(api.current);
      }
    });
    observer.observe(preview);
    return () => observer.disconnect();
  }, [expanded, image, isReady]);

  useEffect(() => {
    // Register after React's delegated portal handlers to keep native BlockNote
    // listeners outside the drawing from handling the same key or click.
    const stop = (event: Event) => event.stopPropagation();
    const events = ['keydown', 'mousedown', 'click', 'dblclick'];
    events.forEach((event) => portal.addEventListener(event, stop));
    return () => {
      events.forEach((event) => portal.removeEventListener(event, stop));
      portal.remove();
    };
  }, [portal]);

  useEffect(() => {
    if (expanded) return;
    // Let a wheel gesture over the inline image scroll the note at its native rate.
    const preservePageScroll = (event: WheelEvent) => event.stopPropagation();
    portal.addEventListener('wheel', preservePageScroll, { capture: true, passive: true });
    return () => portal.removeEventListener('wheel', preservePageScroll, true);
  }, [expanded, portal]);

  useLayoutEffect(() => registerDrawingSession(docId, () => commit.current(false)), [docId]);

  useEffect(() => {
    if (expanded) return;
    const document = portal.ownerDocument;
    let nextFrame: number | undefined;

    function isOutside(event: globalThis.MouseEvent) {
      if (event.button !== 0) return false;
      const path = event.composedPath();
      const drawing = slot.current?.parentElement;
      if (!drawing || path.includes(drawing)) return false;
      return !path.some(
        (node) =>
          node instanceof HTMLElement &&
          node.parentElement === document.body &&
          node.classList.contains('excalidraw')
      );
    }

    function onPointerDown(event: PointerEvent) {
      // Excalidraw focuses the canvas when it submits text. Finish before the
      // browser focuses the clicked paragraph or control.
      if (event.isPrimary && isOutside(event)) finishDrawingText(portal);
    }

    function onClick(event: globalThis.MouseEvent) {
      if (nextFrame !== undefined || !isOutside(event)) return;
      nextFrame = requestAnimationFrame(() => {
        nextFrame = undefined;
        void commit.current(false);
      });
    }

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('click', onClick, true);
      if (nextFrame !== undefined) cancelAnimationFrame(nextFrame);
    };
  }, [expanded, portal]);

  useEffect(() => {
    let active = true;
    void loadDrawingScene(base.sceneUrl).then(
      (data) => {
        if (active) setScene(data);
      },
      () => {
        if (active) setError(copy.loadError);
      }
    );
    return () => {
      active = false;
    };
  }, [base.sceneUrl, copy.loadError]);

  function focusCanvas() {
    const canvas = portal.querySelector<HTMLElement>('.excalidraw-container');
    canvas?.focus({ preventScroll: true });
    return canvas;
  }

  function selectTool(tool: InlineTool) {
    api.current?.setActiveTool({ type: tool });
    focusCanvas();
  }

  function useHistory(redo: boolean) {
    const container = focusCanvas();
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    container?.dispatchEvent(
      new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: redo ? 'Z' : 'z',
        code: 'KeyZ',
        shiftKey: redo,
        metaKey: mac,
        ctrlKey: !mac
      })
    );
  }

  async function saveAndClose(restoreFocus = true): Promise<boolean> {
    if (pendingSave.current) return pendingSave.current;
    const editor = api.current;
    if (!editor || originalRevision.current === undefined) {
      close(restoreFocus);
      return true;
    }
    finishDrawingText(portal);
    const elements = editor.getSceneElements();
    const { viewBackgroundColor } = editor.getAppState();
    const files = editor.getFiles();
    const appState = { viewBackgroundColor };
    if (originalRevision.current === sceneRevision(elements, appState, files)) {
      close(restoreFocus);
      return true;
    }
    setIsSaving(true);
    setError(undefined);
    pendingSave.current = save({ elements, appState, files, frame: frame.current }, !expanded)
      .then(
        () => {
          close(restoreFocus);
          return true;
        },
        (reason: unknown) => {
          setError(reason instanceof DrawingEditError ? reason.message : copy.saveError);
          return false;
        }
      )
      .finally(() => {
        pendingSave.current = undefined;
        setIsSaving(false);
      });
    return pendingSave.current;
  }

  return (
    <>
      <div className="rz-drawing-slot" ref={slot} />
      {!expanded &&
        toolbar.current &&
        createPortal(
          <div
            className="rz-drawing-controls rz-drawing-inline-actions"
            role="group"
            aria-label={copy.edit}
          >
            {drawingTools.map(({ type, Icon }) => (
              <button
                key={type}
                type="button"
                title={copy[type]}
                aria-label={copy[type]}
                aria-pressed={tool === type}
                data-testid={`note-drawing-tool-${type}`}
                disabled={!isReady || isSaving}
                onClick={() => selectTool(type)}
              >
                <Icon size={15} aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              title={copy.undo}
              aria-label={copy.undo}
              data-testid="note-drawing-undo"
              disabled={!isReady || isSaving}
              onClick={() => useHistory(false)}
            >
              <Undo2 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              title={copy.redo}
              aria-label={copy.redo}
              data-testid="note-drawing-redo"
              disabled={!isReady || isSaving}
              onClick={() => useHistory(true)}
            >
              <Redo2 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              ref={toggle}
              title={copy.expand}
              aria-label={copy.expand}
              data-testid="note-drawing-expand"
              disabled={!isReady || isSaving}
              onClick={() => setExpanded(true)}
            >
              <Maximize2 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              title={copy.cancel}
              aria-label={copy.cancel}
              data-testid="note-drawing-cancel"
              disabled={isSaving}
              onClick={() => close()}
            >
              <X size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="rz-drawing-save"
              title={copy.save}
              aria-label={isSaving ? copy.saving : copy.save}
              data-testid="note-drawing-save"
              disabled={!isReady || isSaving}
              onClick={() => void saveAndClose()}
            >
              <Check size={15} aria-hidden="true" />
            </button>
          </div>,
          toolbar.current
        )}
      {createPortal(
        <section
          className="rz-drawing-editor"
          role={expanded ? 'dialog' : 'region'}
          aria-modal={expanded || undefined}
          aria-labelledby={title}
          data-mode={expanded ? 'expanded' : 'inline'}
          data-testid="note-drawing-editor"
        >
          <header className="rz-drawing-editor-header">
            <h2 id={title} title={name}>
              {name}
            </h2>
            {expanded && (
              <div className="rz-drawing-controls">
                <button
                  type="button"
                  ref={expandedToggle}
                  data-testid="note-drawing-collapse"
                  onClick={() => setExpanded(false)}
                  disabled={isSaving}
                >
                  <Minimize2 size={15} aria-hidden="true" />
                  {copy.collapse}
                </button>
                <button
                  type="button"
                  data-testid="note-drawing-cancel"
                  onClick={() => close()}
                  disabled={isSaving}
                >
                  {copy.cancel}
                </button>
                <button
                  type="button"
                  className="rz-drawing-save"
                  data-testid="note-drawing-save"
                  onClick={() => void saveAndClose()}
                  disabled={!isReady || isSaving}
                >
                  {isSaving ? copy.saving : copy.save}
                </button>
              </div>
            )}
          </header>
          {error && (
            <p className="rz-drawing-error" role="alert">
              {error}
            </p>
          )}
          <div
            className="rz-drawing-canvas"
            style={{ visibility: isReady ? undefined : 'hidden' }}
            ref={(element) => {
              if (element) element.inert = isSaving;
            }}
          >
            {scene ? (
              <Excalidraw
                initialData={{ ...scene }}
                theme={expanded ? theme : 'light'}
                langCode={code}
                name={name}
                excalidrawAPI={(instance) => {
                  api.current = instance;
                }}
                onChange={(elements, appState, files) => {
                  setTool(appState.activeTool.type);
                  if (!appState.isLoading && originalRevision.current === undefined) {
                    originalRevision.current = sceneRevision(elements, appState, files);
                    frame.current = scene.frame;
                    const editor = api.current;
                    if (editor && !fitImage(editor) && elements.length) {
                      editor.scrollToContent(undefined, {
                        fitToViewport: true,
                        viewportZoomFactor: 0.8
                      });
                    }
                    setIsReady(true);
                  }
                }}
                onLinkOpen={(_element, event) => event.preventDefault()}
                handleKeyboardGlobally={false}
                validateEmbeddable={false}
                aiEnabled={false}
                UIOptions={{
                  canvasActions: {
                    loadScene: false,
                    saveToActiveFile: false,
                    export: false,
                    saveAsImage: false,
                    toggleTheme: false
                  },
                  tools: { image: true }
                }}
              >
                <MainMenu>
                  <MainMenu.DefaultItems.ChangeCanvasBackground />
                  <MainMenu.DefaultItems.ClearCanvas />
                </MainMenu>
              </Excalidraw>
            ) : !error ? (
              <p className="rz-drawing-loading" role="status">
                {copy.load}
              </p>
            ) : null}
          </div>
        </section>,
        portal
      )}
    </>
  );
}

function DrawingPreview({
  drawing,
  options,
  editable,
  onOpen,
  save
}: {
  drawing: DrawingBlockProps;
  options: DrawingBlockOptions;
  editable: boolean;
  onOpen(): void;
  save(base: DrawingBlockProps, scene: DrawingScene, keepFrame: boolean): Promise<void>;
}) {
  const [editing, setEditing] = useState<DrawingBlockProps>();
  const [canvasReady, setCanvasReady] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const language = options.language();
  const { copy } = drawingLanguage(language);
  const name = drawing.caption || drawing.name || copy.unnamed;
  const preview = drawing.showPreview && isNoteAssetUrl(drawing.url);
  const canEdit = editable && isNoteAssetUrl(drawing.sceneUrl);

  function open(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (canEdit) {
      onOpen();
      setEditing(drawing);
    }
  }

  function close(restoreFocus = true) {
    setEditing(undefined);
    setCanvasReady(false);
    if (restoreFocus)
      requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  }

  return (
    <div className="rz-drawing-block" data-align={drawing.textAlignment}>
      <figure
        className="rz-drawing-figure"
        style={drawing.previewWidth ? { width: drawing.previewWidth } : undefined}
      >
        <div
          className="rz-drawing-image"
          data-preview={preview}
          data-editing={editing ? '' : undefined}
          data-canvas-ready={canvasReady ? '' : undefined}
        >
          <div className="rz-drawing-inline-toolbar" ref={toolbar} />
          {preview && (
            <img
              ref={image}
              src={drawing.url}
              alt={name}
              draggable={false}
              title={canEdit ? copy.edit : undefined}
              data-testid="note-drawing-preview"
              data-editable={canEdit}
              onClick={canEdit ? open : undefined}
            />
          )}
          {editing && (
            <DrawingEditor
              docId={options.docId}
              base={editing}
              language={language}
              theme={options.theme()}
              image={image}
              toolbar={toolbar}
              showCanvas={setCanvasReady}
              close={close}
              save={(scene, keepFrame) => save(editing, scene, keepFrame)}
            />
          )}
        </div>
        {(drawing.caption || canEdit || !preview) && (
          <figcaption>
            {drawing.caption || (!preview && name)}
            {canEdit && (
              <button
                type="button"
                ref={editButton}
                className={editing ? 'rz-drawing-edit-placeholder' : undefined}
                data-testid="note-drawing-edit"
                aria-label={copy.edit}
                onMouseDown={(event) => event.preventDefault()}
                onClick={open}
              >
                <Pencil size={14} aria-hidden="true" />
                {copy.edit}
              </button>
            )}
          </figcaption>
        )}
      </figure>
    </div>
  );
}

export function createDrawingBlockSpec(options: DrawingBlockOptions) {
  return createReactBlockSpec(
    drawingBlockConfig,
    {
      render({ block, editor }) {
        return (
          <DrawingPreview
            drawing={block.props}
            options={options}
            editable={editor.isEditable}
            onOpen={() => editor.getExtension(FormattingToolbarExtension)?.store.setState(false)}
            save={(base, scene, keepFrame) => options.save(block.id, base, scene, keepFrame)}
          />
        );
      },
      toExternalHTML({ block: { props } }) {
        return (
          <figure>
            {isNoteAssetUrl(props.url) && (
              <img src={props.url} alt={props.caption || props.name} width={props.previewWidth} />
            )}
            {props.caption && <figcaption>{props.caption}</figcaption>}
          </figure>
        );
      }
    },
    [drawingClipboard]
  )();
}

export function createNoteSchema(options: DrawingBlockOptions) {
  return BlockNoteSchema.create({
    blockSpecs: { ...defaultBlockSpecs, drawing: createDrawingBlockSpec(options) }
  });
}
