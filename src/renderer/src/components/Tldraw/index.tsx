import { Tldraw, TldrawApp, type TDDocument, type TDExport, type TDFile } from '@tldraw/tldraw';
import { message } from 'antd';
import { Download } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { registerAiEditor } from '@renderer/ai/editorRegistry';
import { createTldrawAdapter } from '@renderer/ai/tldrawAdapter';
import useFileTree from '@renderer/hooks/useFileTree';
import { useCanvasDisplay } from '@renderer/store/canvasDisplay';
import {
  tldrawIndexeddbStorage,
  toTldrawDocument,
  UnsupportedTldrawContentError
} from '@renderer/store/tldrawIndexeddb';
import { useWindowColor } from '@renderer/store/windowColor';
import type { RevezoneFile } from '@renderer/types/file';
import './index.css';

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function savedDocument(app: TldrawApp, name: string): TDDocument {
  const data = structuredClone(app.document);
  data.name = name;
  for (const state of Object.values(data.pageStates)) {
    state.selectedIds = [];
    delete state.editingId;
    delete state.brush;
  }
  return data;
}

function documentContent(document: TDDocument) {
  return JSON.stringify({ pages: document.pages, assets: document.assets });
}

function enableLocalImageExport(app: TldrawApp) {
  const getSvg = app.getSvg;
  app.getSvg = async (ids) => {
    const { default: fontData } = await import('virtual:revezone-tldraw-fonts');
    TldrawApp.assetSrc = fontData;

    if (!app.settings.isDarkMode) return getSvg(ids, { includeFonts: true });

    // Keep exported colors independent of the Revezone window appearance.
    const exporter = new TldrawApp();
    await exporter.ready;
    exporter.loadDocument(structuredClone(app.document));
    exporter.changePage(app.currentPageId);
    exporter.setSetting('exportBackground', app.settings.exportBackground);
    const shapeIds = ids ?? (app.selectedIds.length ? app.selectedIds : undefined);
    return exporter.getSvg(shapeIds, { includeFonts: true });
  };
  return () => {
    app.getSvg = getSvg;
  };
}

function TldrawDocument({ id, name }: { id: string; name: string }) {
  const { fileTree } = useFileTree();
  const { display } = useCanvasDisplay();
  const { color } = useWindowColor();
  const { i18n, t } = useTranslation();
  const [initialDocument, setInitialDocument] = useState<TDDocument>();
  const [loadError, setLoadError] = useState<'unsupported' | 'failed'>();
  const [app, setApp] = useState<TldrawApp>();
  const fileTreeRef = useRef(fileTree);
  const nameRef = useRef(name);
  const scheduleSaveRef = useRef<() => void>();
  fileTreeRef.current = fileTree;
  nameRef.current = name;

  useEffect(() => {
    let active = true;
    void tldrawIndexeddbStorage
      .getTldraw(id)
      .then((data) => {
        if (!active) return;
        if (!data) throw new Error('Tldraw board data is missing.');
        setInitialDocument(toTldrawDocument(data));
      })
      .catch((error) => {
        if (!active) return;
        console.error('Could not load the Tldraw board', error);
        setLoadError(error instanceof UnsupportedTldrawContentError ? 'unsupported' : 'failed');
      });
    return () => {
      active = false;
    };
  }, [id]);

  const onMount = useCallback(
    (editor: TldrawApp) => {
      if (!initialDocument) return;
      try {
        editor.loadDocument(structuredClone(initialDocument));
        setApp(editor);
      } catch (error) {
        console.error('Could not initialize the Tldraw board', error);
        setLoadError('failed');
      }
    },
    [initialDocument]
  );

  useEffect(() => {
    if (!app) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let saved = documentContent(app.document);
    let queued = saved;
    let pending = Promise.resolve();
    const restoreImageExport = enableLocalImageExport(app);

    const flush = () => {
      clearTimeout(timer);
      const data = savedDocument(app, nameRef.current);
      const content = documentContent(data);
      if (content === queued) return pending;
      queued = content;
      pending = tldrawIndexeddbStorage.updateTldraw(id, data, fileTreeRef.current).then(
        () => {
          saved = content;
        },
        (error) => {
          if (queued === content) {
            queued = saved;
            pending = Promise.resolve();
          }
          throw error;
        }
      );
      return pending;
    };

    const save = () => {
      void flush().catch((error) => console.error('Could not save the Tldraw board', error));
    };
    const saveWhenHidden = () => {
      if (document.visibilityState === 'hidden') save();
    };
    scheduleSaveRef.current = () => {
      clearTimeout(timer);
      timer = setTimeout(save, 200);
    };
    const unregister = registerAiEditor(createTldrawAdapter(id, app, flush));
    document.addEventListener('visibilitychange', saveWhenHidden);
    window.addEventListener('pagehide', save);

    return () => {
      scheduleSaveRef.current = undefined;
      document.removeEventListener('visibilitychange', saveWhenHidden);
      window.removeEventListener('pagehide', save);
      save();
      unregister();
      restoreImageExport();
    };
  }, [app, id]);

  const locale = i18n.language.toLowerCase();
  useEffect(() => {
    const editorLocale =
      locale === 'zh-tw' || locale === 'zh-hk' ? 'zh-tw' : locale.startsWith('zh') ? 'zh-ch' : 'en';
    if (app && app.settings.language !== editorLocale) app.setSetting('language', editorLocale);
  }, [app, locale]);

  const onChange = useCallback(() => scheduleSaveRef.current?.(), []);
  const onExport = useCallback(async (_app: TldrawApp, info: TDExport) => {
    download(info.blob, `${nameRef.current}.${info.type}`);
  }, []);

  const exportDocument = () => {
    if (!app) return;
    try {
      const file: TDFile = { name, fileHandle: null, document: savedDocument(app, name) };
      download(
        new Blob([JSON.stringify(file)], { type: 'application/vnd.Tldraw+json' }),
        `${name}.tldr`
      );
    } catch (error) {
      console.error('Could not export the Tldraw board', error);
      void message.error(t('message.tldrawExportFailed'));
    }
  };

  if (loadError) {
    return (
      <p className="p-4" role="alert">
        {t(
          loadError === 'unsupported' ? 'message.tldrawUnsupportedFile' : 'message.tldrawLoadFailed'
        )}
      </p>
    );
  }

  return (
    <div className="tldraw-editor-container w-full h-full" aria-busy={!app}>
      {initialDocument && (
        <Tldraw
          autofocus={false}
          darkMode={display === 'follow-window' && color === 'dark'}
          showMultiplayerMenu={false}
          onMount={onMount}
          onChange={onChange}
          onExport={onExport}
        />
      )}
      {app && (
        <button
          type="button"
          className="tldraw-export-editable"
          aria-label={t('message.tldrawExportEditable')}
          title={t('message.tldrawExportEditable')}
          onClick={exportDocument}
        >
          <Download size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default function ReveTldraw({ file }: { file: RevezoneFile }) {
  return <TldrawDocument key={file.id} id={file.id} name={file.name} />;
}
