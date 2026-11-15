import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FileDown, FileUp, PencilRuler } from 'lucide-react';
import { en, zh, zhTW } from '@blocknote/core/locales';
import { BlockNoteView } from '@blocknote/mantine';
import {
  FileDownloadButton,
  FormattingToolbar,
  FormattingToolbarController,
  getFormattingToolbarItems,
  useComponentsContext,
  useCreateBlockNote,
  useEditorState,
  type FormattingToolbarProps
} from '@blocknote/react';
import { createBlockNoteAdapter } from '@renderer/ai/blockNoteAdapter';
import {
  AppliedSaveError,
  applyManualDocumentEdit,
  lookupAiEditor,
  registerAiEditor,
  saveManualVersion
} from '@renderer/ai/editorRegistry';
import type { DrawingScene } from '@renderer/ai/drawingAsset';
import {
  blockNoteStorage,
  isValidBlockNoteLink,
  type BlockNoteDocument
} from '@renderer/store/blockNoteStorage';
import type { RevezoneFile } from '@renderer/types/file';
import {
  DrawingEditError,
  type DrawingBlockProps,
  type NoteEditor as Editor,
  type NotePartialBlock as PartialBlock
} from '@renderer/store/drawingBlockSchema';
import { isNoteAssetUrl } from '../../../../shared/noteAssets';
import { createNoteSchema } from './DrawingBlock';
import { NoteAppearanceMenu, useNoteAppearance } from './NoteAppearance';
import '@blocknote/mantine/style.css';
import './index.css';

type Props = {
  file: RevezoneFile;
  initialDocument: BlockNoteDocument;
  onLinkOpen(href: string): void | Promise<void>;
};

const internalLink = /^revezone:\/\/[^\r\n]+$/;
const saveDelay = 250;

function webUrl(value: string) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function mediaUrl(href: string) {
  return !href || isNoteAssetUrl(href) || webUrl(href);
}

function defaultBody(blocks: PartialBlock[]): PartialBlock[] {
  return blocks.length ? blocks : [{ type: 'paragraph' }];
}

function LocalFileButton({
  editor,
  label,
  convertLabel,
  converting,
  onError,
  onConvert
}: {
  editor: Editor;
  label: string;
  convertLabel: string;
  converting: boolean;
  onError(): void;
  onConvert(id: string): void;
}) {
  const Components = useComponentsContext();
  const file = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      const selected = instance.getSelection()?.blocks ?? [instance.getTextCursorPosition().block];
      const block = selected.length === 1 ? selected[0] : undefined;
      if (
        block &&
        'url' in block.props &&
        'name' in block.props &&
        isNoteAssetUrl(block.props.url)
      ) {
        return {
          url: block.props.url,
          name: block.props.name,
          imageId: block.type === 'image' ? block.id : undefined
        };
      }
      return undefined;
    }
  });
  if (!file) return <FileDownloadButton />;
  if (!Components || !window.noteAssets?.open) return null;
  return (
    <>
      {file.imageId && window.versionHistory && (
        <Components.FormattingToolbar.Button
          className="bn-button"
          label={convertLabel}
          mainTooltip={convertLabel}
          icon={<PencilRuler size={15} />}
          data-testid="note-convert-drawing"
          isDisabled={converting}
          onClick={() => {
            if (file.imageId) onConvert(file.imageId);
          }}
        />
      )}
      <Components.FormattingToolbar.Button
        className="bn-button"
        label={label}
        mainTooltip={label}
        icon={<ExternalLink size={15} />}
        onClick={() => void window.noteAssets?.open?.(file.url, file.name).catch(onError)}
      />
    </>
  );
}

export default function BlockNoteEditor({ file, initialDocument, onLinkOpen }: Props) {
  const { i18n } = useTranslation();
  const appearance = useNoteAppearance();
  const chinese = i18n.language.startsWith('zh');
  const dictionary = i18n.language.toLowerCase().includes('tw') ? zhTW : chinese ? zh : en;
  const drawingCopy =
    dictionary === zhTW
      ? {
          convert: '轉為可編輯繪圖',
          converting: '正在轉換繪圖…',
          converted: '已轉為可編輯繪圖',
          beforeConvert: '轉換繪圖前',
          beforeSave: '編輯繪圖前',
          saved: '儲存繪圖',
          failed: '無法轉換這張圖片。請確認 PNG 包含 Excalidraw 場景。',
          changed: '這個繪圖區塊已變更。請重新開啟後再試。',
          unconfirmed: '繪圖已更新，但儲存未確認。請檢查版本歷史。'
        }
      : chinese
      ? {
          convert: '转换为可编辑绘图',
          converting: '正在转换绘图…',
          converted: '已转换为可编辑绘图',
          beforeConvert: '转换绘图前',
          beforeSave: '编辑绘图前',
          saved: '保存绘图',
          failed: '无法转换这张图片。请确认 PNG 包含 Excalidraw 场景。',
          changed: '这个绘图块已更改。请重新打开后再试。',
          unconfirmed: '绘图已更新，但保存未确认。请检查版本历史。'
        }
      : {
          convert: 'Convert to editable drawing',
          converting: 'Converting drawing…',
          converted: 'Converted to editable drawing',
          beforeConvert: 'Before converting drawing',
          beforeSave: 'Before editing drawing',
          saved: 'Saved drawing',
          failed: 'Could not convert this image. Check that the PNG contains an Excalidraw scene.',
          changed: 'This drawing block changed. Reopen it and try again.',
          unconfirmed:
            'The drawing changed, but saving could not be confirmed. Check version history.'
        };
  const strings = chinese
    ? {
        importMarkdown: '导入 Markdown',
        exportMarkdown: '导出 Markdown 文本',
        exportHint: '本地附件保留为 Revezone 内的链接。',
        openFile: '打开附件',
        saveError: '笔记暂未保存。',
        retry: '重试保存',
        importError: '无法导入这份 Markdown 文件。',
        mediaError: '请上传本地附件，或使用 HTTP 或 HTTPS 附件链接。',
        openError: '无法打开附件。'
      }
    : {
        importMarkdown: 'Import Markdown',
        exportMarkdown: 'Export Markdown text',
        exportHint: 'Local attachments stay as links to Revezone.',
        openFile: 'Open attachment',
        saveError: 'Your note has not been saved.',
        retry: 'Retry save',
        importError: 'This Markdown file could not be imported.',
        mediaError: 'Upload the local attachment or use an HTTP or HTTPS attachment URL.',
        openError: 'This attachment could not be opened.'
      };
  const host = useRef<HTMLElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const linkHandler = useRef(onLinkOpen);
  const title = useRef(file.name);
  const listeners = useRef(new Set<() => void>());
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const revision = useRef(0);
  const savedRevision = useRef(0);
  const [saveError, setSaveError] = useState(false);
  const [actionError, setActionError] = useState<'import' | 'media' | 'open'>();
  const [conversion, setConversion] = useState<'working' | 'failed' | 'unconfirmed'>();
  const converting = useRef(false);
  const drawingEnvironment = useRef({
    language: i18n.language,
    theme: appearance.color,
    save: saveDrawing
  });
  drawingEnvironment.current = {
    language: i18n.language,
    theme: appearance.color,
    save: saveDrawing
  };
  const [schema] = useState(() =>
    createNoteSchema({
      docId: file.id,
      language: () => drawingEnvironment.current.language,
      theme: () => drawingEnvironment.current.theme,
      save: (id, base, scene, keepFrame) =>
        drawingEnvironment.current.save(id, base, scene, keepFrame)
    })
  );
  linkHandler.current = onLinkOpen;
  title.current = file.name;

  const editor = useCreateBlockNote(
    {
      dictionary,
      schema,
      initialContent: defaultBody(initialDocument.blocks),
      uploadFile: (attachment) => {
        if (!window.noteAssets)
          return Promise.reject(new Error('Local attachment storage is unavailable.'));
        return window.noteAssets.save(attachment);
      },
      async resolveFileUrl(href) {
        if (mediaUrl(href)) return href;
        throw new Error('Unsupported attachment URL.');
      },
      links: {
        isValidLink: isValidBlockNoteLink,
        onClick(event) {
          const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
          const href = anchor?.getAttribute('href');
          if (!href) return false;
          event.preventDefault();
          if (internalLink.test(href)) void linkHandler.current(href);
          else if (webUrl(href)) window.open(href, '_blank', 'noopener,noreferrer');
          return true;
        }
      }
    },
    [file.id]
  );

  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current);
    const currentRevision = revision.current;
    try {
      await blockNoteStorage.save(file.id, { title: '', blocks: editor.document });
      savedRevision.current = Math.max(savedRevision.current, currentRevision);
      if (mounted.current && savedRevision.current === revision.current) setSaveError(false);
    } catch (reason) {
      if (mounted.current && savedRevision.current < currentRevision) setSaveError(true);
      throw reason;
    }
  }, [editor, file.id]);

  const markChanged = useCallback(() => {
    revision.current++;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flush().catch(() => {}), saveDelay);
    for (const listener of listeners.current) listener();
  }, [flush]);

  useEffect(() => {
    mounted.current = true;
    const unsubscribeBefore = editor.onBeforeChange(({ tr }) => {
      if (!tr.docChanged) return true;
      // A newly split block may not have an ID until BlockNote appends its next transaction.
      let invalid = false;
      tr.doc.descendants((node) => {
        const url = node.attrs.url;
        if (typeof url === 'string' && !mediaUrl(url)) invalid = true;
        return !invalid;
      });
      if (invalid) setActionError('media');
      return !invalid;
    });
    const unsubscribe = editor.onChange(markChanged);
    const unregister = registerAiEditor(
      createBlockNoteAdapter({
        docId: file.id,
        editor,
        subscribe(listener) {
          listeners.current.add(listener);
          return () => {
            listeners.current.delete(listener);
          };
        },
        flush,
        getHost: () => host.current,
        getTitle: () => title.current
      })
    );
    return () => {
      mounted.current = false;
      unsubscribeBefore();
      unsubscribe();
      unregister();
      clearTimeout(saveTimer.current);
      if (savedRevision.current < revision.current) {
        void flush().catch((reason) => console.error('Could not close BlockNote document', reason));
      }
    };
  }, [editor, file.id, flush, markChanged]);

  async function importMarkdown(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setActionError(undefined);
    try {
      const markdown = await file.text();
      if (!mounted.current) return;
      let missingMedia = false;
      const normalizeMedia = (block: PartialBlock): PartialBlock => {
        const children = block.children?.map(normalizeMedia);
        if (block.props && 'url' in block.props && block.props.url && !mediaUrl(block.props.url)) {
          missingMedia = true;
          return {
            ...block,
            children,
            props: { ...block.props, name: block.props.name || block.props.url, url: '' }
          } as PartialBlock;
        }
        return { ...block, children };
      };
      const blocks = editor.tryParseMarkdownToBlocks(markdown).map(normalizeMedia);
      if (!blocks.length) return;
      if (missingMedia) setActionError('media');
      const document = editor.document;
      const last = document.at(-1);
      if (
        document.length === 1 &&
        last?.type === 'paragraph' &&
        !last.content.length &&
        !last.children.length
      ) {
        editor.replaceBlocks(document, blocks);
      } else if (last) {
        editor.insertBlocks(blocks, last, 'after');
      }
    } catch {
      if (mounted.current) setActionError('import');
    }
  }

  function exportMarkdown() {
    const markdown = editor.blocksToMarkdownLossy(editor.document);
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = (file.name || 'note').replace(/[\\/:*?"<>|\p{Cc}]/gu, '_') + '.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const convertImage = useCallback(
    async (id: string) => {
      if (converting.current) return;
      const adapter = lookupAiEditor(file.id);
      const original = editor.getBlock(id);
      if (!adapter || original?.type !== 'image' || !isNoteAssetUrl(original.props.url)) return;
      converting.current = true;
      setConversion('working');
      try {
        const { convertDrawingImage } = await import('@renderer/ai/drawingAsset');
        const { sceneUrl } = await convertDrawingImage(original.props.url);
        await applyManualDocumentEdit(
          adapter,
          drawingCopy.beforeConvert,
          drawingCopy.converted,
          () => {
            const current = editor.getBlock(id);
            if (
              current?.type !== 'image' ||
              JSON.stringify(current.props) !== JSON.stringify(original.props)
            )
              throw new Error(drawingCopy.changed);
            editor.updateBlock(id, {
              type: 'drawing',
              props: { ...current.props, sceneUrl },
              children: current.children
            });
          }
        );
        if (mounted.current) setConversion(undefined);
      } catch (reason) {
        if (mounted.current) {
          setConversion(reason instanceof AppliedSaveError ? 'unconfirmed' : 'failed');
        }
      } finally {
        converting.current = false;
      }
    },
    [editor, file.id, drawingCopy.beforeConvert, drawingCopy.converted, drawingCopy.changed]
  );

  async function saveDrawing(
    id: string,
    base: DrawingBlockProps,
    scene: DrawingScene,
    keepFrame: boolean
  ) {
    const adapter = lookupAiEditor(file.id);
    if (!adapter) throw new DrawingEditError(drawingCopy.changed);
    try {
      const { saveDrawingScene } = await import('@renderer/ai/drawingAsset');
      const { previewUrl, sceneUrl } = await saveDrawingScene(scene, keepFrame);
      if (sceneUrl === base.sceneUrl) return;
      const drawing = editor.getBlock(id);
      if (drawing?.type === 'drawing' && drawing.props.sceneUrl === sceneUrl) {
        // The block was applied, but its document or history write needs a retry.
        await saveManualVersion(adapter, drawingCopy.saved);
        return;
      }
      await applyManualDocumentEdit(adapter, drawingCopy.beforeSave, drawingCopy.saved, () => {
        const current = editor.getBlock(id);
        if (current?.type !== 'drawing' || current.props.sceneUrl !== base.sceneUrl)
          throw new DrawingEditError(drawingCopy.changed);
        editor.updateBlock(id, { props: { url: previewUrl, sceneUrl } });
      });
    } catch (reason) {
      if (reason instanceof AppliedSaveError)
        throw new DrawingEditError(drawingCopy.unconfirmed, { cause: reason });
      throw reason;
    }
  }

  const formattingToolbar = useCallback(
    (props: FormattingToolbarProps) => (
      <FormattingToolbar {...props}>
        {getFormattingToolbarItems(props.blockTypeSelectItems).map((item) =>
          item.key === 'fileDownloadButton' ? (
            <LocalFileButton
              key={item.key}
              editor={editor}
              label={strings.openFile}
              convertLabel={drawingCopy.convert}
              converting={conversion === 'working'}
              onError={() => setActionError('open')}
              onConvert={(id) => void convertImage(id)}
            />
          ) : (
            item
          )
        )}
      </FormattingToolbar>
    ),
    [editor, strings.openFile, drawingCopy.convert, conversion, convertImage]
  );

  return (
    <section
      className="rz-note"
      ref={host}
      data-testid="block-note-editor"
      data-note-layout={appearance.layout}
      data-note-color={appearance.color}
      data-note-color-preference={appearance.preference}
      data-note-language={i18n.resolvedLanguage ?? i18n.language}
    >
      <div className="rz-note-shell">
        <div className="rz-note-actions">
          <NoteAppearanceMenu {...appearance} />
          <button
            type="button"
            data-testid="note-import-markdown"
            onClick={() => upload.current?.click()}
          >
            <FileUp size={15} aria-hidden="true" /> {strings.importMarkdown}
          </button>
          <button
            type="button"
            data-testid="note-export-markdown"
            title={strings.exportHint}
            onClick={exportMarkdown}
          >
            <FileDown size={15} aria-hidden="true" /> {strings.exportMarkdown}
          </button>
          <input
            ref={upload}
            type="file"
            data-testid="note-markdown-file"
            accept=".md,.markdown,text/markdown"
            onChange={(event) => void importMarkdown(event)}
            hidden
          />
        </div>
        {saveError && (
          <p className="rz-note-error" role="alert">
            {strings.saveError}{' '}
            <button type="button" onClick={() => void flush().catch(() => {})}>
              {strings.retry}
            </button>
          </p>
        )}
        {actionError && (
          <p className="rz-note-error" role="alert">
            {actionError === 'import'
              ? strings.importError
              : actionError === 'media'
              ? strings.mediaError
              : strings.openError}
          </p>
        )}
        {conversion && (
          <p
            className={conversion === 'working' ? undefined : 'rz-note-error'}
            role={conversion === 'working' ? 'status' : 'alert'}
          >
            {conversion === 'working'
              ? drawingCopy.converting
              : conversion === 'unconfirmed'
              ? drawingCopy.unconfirmed
              : drawingCopy.failed}
          </p>
        )}
        <BlockNoteView editor={editor} theme={appearance.color} formattingToolbar={false}>
          <FormattingToolbarController formattingToolbar={formattingToolbar} />
        </BlockNoteView>
      </div>
    </section>
  );
}
