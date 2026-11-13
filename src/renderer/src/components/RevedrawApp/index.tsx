import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CaptureUpdateAction,
  Excalidraw,
  isElementLink,
  MainMenu,
  languages,
  newElementWith,
  restoreElements,
  restoreLibraryItems,
  useHandleLibrary
} from '@excalidraw/excalidraw';
import type { ExcalidrawElement, Theme } from '@excalidraw/excalidraw/element/types';
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  LibraryItems
} from '@excalidraw/excalidraw/types';
import { useDebounceFn } from 'ahooks';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { createBoardAdapter } from '@renderer/ai/boardAdapter';
import { registerAiEditor } from '@renderer/ai/editorRegistry';
import useDoubleLink from '@renderer/hooks/useDoubleLink';
import useFileTree from '@renderer/hooks/useFileTree';
import { boardIndexeddbStorage, type StoredBoard } from '@renderer/store/boardIndexeddb';
import { useCanvasDisplay } from '@renderer/store/canvasDisplay';
import { emitter, events } from '@renderer/store/eventemitter';
import { langCodeAtom } from '@renderer/store/jotai';
import {
  getBoardCustomFontFromLocal,
  getBoardCustomFontSwitchFromLocal
} from '@renderer/store/localstorage';
import { useWindowColor } from '@renderer/store/windowColor';
import type { RevezoneFile } from '@renderer/types/file';
import {
  getCustomFontFamilyName,
  registerCustomFontFamily,
  rememberCustomFontElements,
  restoreCustomFontElements
} from '@renderer/utils/excalidrawFonts';
import { customBoardFontFamily } from '../../../../shared/customFonts';
import '@excalidraw/excalidraw/index.css';
import './index.css';

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

window.EXCALIDRAW_ASSET_PATH = new URL('./excalidraw/', document.baseURI).href;

const LIBRARY_KEY = 'excalidraw_cn_library_items';

function readLibrary(fallback: StoredBoard['libraryItems']): LibraryItems {
  const saved = localStorage.getItem(LIBRARY_KEY);
  let items: LibraryItems;
  try {
    items = restoreLibraryItems(saved ? JSON.parse(saved) : fallback, 'unpublished');
  } catch (error) {
    console.error('Could not load the whiteboard library', error);
    items = restoreLibraryItems(fallback, 'unpublished');
  }
  return items.map((item) => ({ ...item, elements: restoreCustomFontElements(item.elements) }));
}

function selectedCustomFont() {
  return getBoardCustomFontSwitchFromLocal() === 'true' ? getBoardCustomFontFromLocal() : null;
}

function boardViewSettings(appState: AppState): Partial<AppState> {
  const drawingDefaults = Object.fromEntries(
    Object.entries(appState).filter(([key]) => key.startsWith('currentItem'))
  );
  return {
    ...drawingDefaults,
    scrollX: appState.scrollX,
    scrollY: appState.scrollY,
    zoom: appState.zoom,
    exportBackground: appState.exportBackground,
    exportWithDarkMode: appState.exportWithDarkMode,
    exportEmbedScene: appState.exportEmbedScene,
    exportScale: appState.exportScale,
    activeTool: appState.activeTool,
    penMode: appState.penMode,
    stats: appState.stats,
    gridSize: appState.gridSize,
    gridStep: appState.gridStep,
    gridModeEnabled: appState.gridModeEnabled,
    objectsSnapModeEnabled: appState.objectsSnapModeEnabled,
    zenModeEnabled: appState.zenModeEnabled,
    viewModeEnabled: appState.viewModeEnabled,
    viewBackgroundColor: appState.viewBackgroundColor
  };
}

function sceneRevision(
  elements: readonly ExcalidrawElement[],
  files: BinaryFiles,
  background: string
) {
  return JSON.stringify([
    elements.map(({ id, versionNonce, isDeleted }) => [id, versionNonce, isDeleted]),
    Object.keys(files),
    background
  ]);
}

function BoardEditor({ file }: { file: RevezoneFile }) {
  const [initialData, setInitialData] = useState<StoredBoard>();
  const [api, setApi] = useState<ExcalidrawImperativeAPI>();
  const [boardLanguage, setBoardLanguage] = useState<string>();
  const [originalTheme, setOriginalTheme] = useState<Theme>('light');
  const [customFont, setCustomFont] = useState(selectedCustomFont);
  const { t } = useTranslation();
  const [systemLangCode] = useAtom(langCodeAtom);
  const { display } = useCanvasDisplay();
  const { color } = useWindowColor();
  const { onLinkOpen } = useDoubleLink(true);
  const { fileTree } = useFileTree();
  const fileTreeRef = useRef(fileTree);
  fileTreeRef.current = fileTree;

  const language = boardLanguage ?? systemLangCode;
  const languageRef = useRef(language);
  languageRef.current = language;
  const storedTheme = useRef<{ wrapper?: Theme; editor?: Theme }>({});
  const library = useRef<LibraryItems>([]);
  const lastRevision = useRef<string>();
  const lastView = useRef<string>();
  const interacted = useRef(false);
  const pendingSave = useRef<StoredBoard>();
  const changeListeners = useRef(new Set<() => void>());
  const displayTheme = display === 'follow-window' ? color : originalTheme;

  useHandleLibrary({ excalidrawAPI: api ?? null });

  const createScene = useCallback(
    (
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles
    ): StoredBoard => ({
      type: 'excalidraw',
      version: 2,
      source: window.location.href,
      elements: rememberCustomFontElements(elements),
      files,
      langCode: languageRef.current,
      libraryItems: library.current,
      theme: storedTheme.current.wrapper,
      customFont: getCustomFontFamilyName(appState.currentItemFontFamily),
      appState: {
        ...boardViewSettings(appState),
        theme: storedTheme.current.editor
      }
    }),
    []
  );

  const persistPending = useCallback(async () => {
    const data = pendingSave.current;
    if (!data) return;
    await boardIndexeddbStorage.updateBoard(file.id, data, fileTreeRef.current);
    if (pendingSave.current === data) pendingSave.current = undefined;
  }, [file.id]);

  const { run: saveDebounced, cancel: cancelSave } = useDebounceFn(
    () => void persistPending().catch(console.error),
    { wait: 200 }
  );

  useEffect(() => {
    let active = true;
    void boardIndexeddbStorage
      .getBoard(file.id)
      .then((value) => {
        if (!active) return;
        const source: StoredBoard = typeof value === 'string' ? JSON.parse(value) : value ?? {};
        storedTheme.current = { wrapper: source.theme, editor: source.appState?.theme };
        setOriginalTheme(storedTheme.current.wrapper ?? storedTheme.current.editor ?? 'light');
        setBoardLanguage(source.langCode);
        library.current = readLibrary(source.libraryItems);
        const appState = { ...source.appState };
        // Older sidecars stored a serialized collaboration map and transient selections.
        delete appState.collaborators;
        delete appState.selectedElementIds;
        const fontName =
          source.customFont ?? getCustomFontFamilyName(appState.currentItemFontFamily);
        if (fontName) appState.currentItemFontFamily = registerCustomFontFamily(fontName);
        setInitialData({
          ...source,
          elements: restoreCustomFontElements(source.elements ?? []),
          appState,
          libraryItems: library.current
        });
      })
      .catch(console.error);

    return () => {
      active = false;
      cancelSave();
      void persistPending().catch(console.error);
    };
  }, [file.id, cancelSave, persistPending]);

  useEffect(() => {
    const onCustomFontChanged = () => setCustomFont(selectedCustomFont());
    emitter.on(events.SWITCH_FONT_FAMILY, onCustomFontChanged);
    return () => emitter.off(events.SWITCH_FONT_FAMILY, onCustomFontChanged);
  }, []);

  useEffect(() => {
    if (!api) return;
    const flush = async () => {
      cancelSave();
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();
      const files = api.getFiles();
      const revision = sceneRevision(elements, files, appState.viewBackgroundColor);
      // A new editor may be asked to flush before its initial scene loads.
      if (!appState.isLoading && lastRevision.current && lastRevision.current !== revision) {
        pendingSave.current = createScene(elements, appState, files);
      }
      await persistPending();
    };
    return registerAiEditor(createBoardAdapter(file.id, api, changeListeners.current, flush));
  }, [api, cancelSave, createScene, file.id, persistPending]);

  function onBoardChange(
    elements: readonly ExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles
  ) {
    if (appState.isLoading) return;
    const revision = sceneRevision(elements, files, appState.viewBackgroundColor);
    const view = JSON.stringify(boardViewSettings(appState));
    const initialized = lastRevision.current !== undefined;
    const sceneChanged = revision !== lastRevision.current;
    const viewChanged = view !== lastView.current;
    lastRevision.current = revision;
    lastView.current = view;
    if (initialized && (sceneChanged || (interacted.current && viewChanged))) {
      pendingSave.current = createScene(elements, appState, files);
      saveDebounced();
    }
    if (initialized && sceneChanged) {
      for (const listener of changeListeners.current) listener();
    }
  }

  function savePreference() {
    if (!api || api.getAppState().isLoading) return;
    pendingSave.current = createScene(
      api.getSceneElementsIncludingDeleted(),
      api.getAppState(),
      api.getFiles()
    );
    saveDebounced();
  }

  async function applyCustomFont(name: string) {
    if (!api) return;
    const fontFamily = registerCustomFontFamily(name);
    await document.fonts
      .load(`20px ${JSON.stringify(customBoardFontFamily(name))}`)
      .catch(console.error);
    const { selectedElementIds } = api.getAppState();
    const currentElements = api.getSceneElementsIncludingDeleted();
    const updatedIds = new Set<string>();
    const elements = currentElements.map((element) => {
      if (
        element.type === 'text' &&
        !element.isDeleted &&
        (selectedElementIds[element.id] ||
          (element.containerId && selectedElementIds[element.containerId]))
      ) {
        updatedIds.add(element.id);
        return newElementWith(element, { fontFamily });
      }
      return element;
    });
    const resized = updatedIds.size
      ? new Map(
          restoreElements(elements, null, { repairBindings: true, refreshDimensions: true }).map(
            (element) => [element.id, element]
          )
        )
      : null;
    api.updateScene({
      elements: resized
        ? rememberCustomFontElements(
            elements.map((element) =>
              updatedIds.has(element.id) ? resized.get(element.id) ?? element : element
            )
          )
        : undefined,
      appState: { currentItemFontFamily: fontFamily },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY
    });
  }

  if (!initialData) return null;
  return (
    <div
      className="excalidraw-cn-app"
      onPointerDownCapture={() => {
        interacted.current = true;
      }}
      onKeyDownCapture={() => {
        interacted.current = true;
      }}
    >
      <Excalidraw
        initialData={initialData}
        excalidrawAPI={setApi}
        langCode={language}
        theme={displayTheme}
        name={file.name}
        onChange={onBoardChange}
        onLinkOpen={(element, event) => {
          if (element.link && isElementLink(element.link)) {
            event.preventDefault();
            api?.scrollToContent(element.link);
            return;
          }
          void onLinkOpen(element, event);
        }}
        onLibraryChange={(items) => {
          library.current = items.map((item) => ({
            ...item,
            elements: rememberCustomFontElements(item.elements)
          }));
          localStorage.setItem(LIBRARY_KEY, JSON.stringify(library.current));
        }}
        showDeprecatedFonts
      >
        <MainMenu>
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          {customFont && (
            <MainMenu.Item onSelect={() => void applyCustomFont(customFont).catch(console.error)}>
              {t('customFont.customFont')} · {customFont}
            </MainMenu.Item>
          )}
          <MainMenu.DefaultItems.Socials />
          <MainMenu.Separator />
          {display === 'original' && (
            <MainMenu.DefaultItems.ToggleTheme
              onSelect={(theme) => {
                storedTheme.current = { wrapper: theme, editor: theme };
                setOriginalTheme(theme);
                savePreference();
              }}
            />
          )}
          <MainMenu.ItemCustom>
            <select
              className="language-select"
              aria-label="Whiteboard language"
              value={language}
              onChange={(event) => {
                const next = event.target.value;
                languageRef.current = next;
                setBoardLanguage(next);
                savePreference();
              }}
            >
              {languages
                .filter(({ code }) => !code.startsWith('__'))
                .map(({ code, label }) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
            </select>
          </MainMenu.ItemCustom>
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}

export default function RevedrawApp({ file }: { file: RevezoneFile }) {
  return <BoardEditor key={file.id} file={file} />;
}
