import { Button, message, Popconfirm } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isInRevezoneApp } from '@renderer/utils/navigator';
import { lookupAiEditor } from '@renderer/ai/editorRegistry';
import { boardIndexeddbStorage } from '@renderer/store/boardIndexeddb';
import { fileTreeIndexeddbStorage } from '@renderer/store/fileTreeIndexeddb';
import { tldrawIndexeddbStorage } from '@renderer/store/tldrawIndexeddb';
import type { BoardMirrors } from '../../../../shared/storagePath';
import { useImportBoardFolder } from '../ImportFiles';

const DEFAULT_USER_DATA_STORAGE_PATH = window.electron?.process.env['USER_FILES_STORAGE_PATH'];

export default function StoragePathSetting() {
  const [storagePath, setStoragePath] = useState<string | undefined>(
    DEFAULT_USER_DATA_STORAGE_PATH
  );
  const [changing, setChanging] = useState(false);
  const { t } = useTranslation();
  const { importBoardFolder, boardFolderPicker, importing } = useImportBoardFolder();

  useEffect(() => {
    if (!isInRevezoneApp) return;
    let mounted = true;
    void window.api
      .getStoragePath()
      .then((path) => {
        if (mounted) setStoragePath(path);
      })
      .catch(console.error);
    return () => {
      mounted = false;
    };
  }, []);

  async function changeStoragePath() {
    setChanging(true);
    try {
      const tree = await fileTreeIndexeddbStorage.getFileTree();
      if (!tree?.root) throw new Error('The workspace has not loaded');
      const files = Object.values(tree).filter((item) => !item.isFolder);
      await Promise.all(files.map(({ data }) => lookupAiEditor(data.id)?.flush()));
      const boards: BoardMirrors = Object.create(null);
      await Promise.all(
        files.map(async ({ data: { id, type } }) => {
          const content =
            type === 'board'
              ? await boardIndexeddbStorage.getBoard(id)
              : type === 'tldraw'
              ? await tldrawIndexeddbStorage.getTldraw(id)
              : undefined;
          if (content !== undefined)
            boards[id] = typeof content === 'string' ? content : JSON.stringify(content);
        })
      );
      const result = await window.api.customStoragePath(tree, boards);
      switch (result.status) {
        case 'changed':
          setStoragePath(result.path);
          break;
        case 'conflict':
          message.error(t('storagePath.changePathConflict', { path: result.path }));
          break;
        case 'missing':
          message.error(t('storagePath.changePathMissing', { path: result.path }));
          break;
        case 'failed':
          message.error(t('storagePath.changePathError'));
          break;
      }
    } catch (error) {
      console.error('Could not change the storage folder', error);
      message.error(t('storagePath.changePathError'));
    } finally {
      setChanging(false);
    }
  }

  if (!isInRevezoneApp) {
    return (
      <div className="text-gray-500 h-36 flex items-center">
        <span className="mr-2">{t('storagePath.storagePathNotice')}</span>
      </div>
    );
  }

  return (
    <div>
      <p className="mb-6">
        <span className="mr-2">{t('operation.storagePath')}:</span>
        <span className="text-slate-500">{storagePath}</span>
      </p>
      <div>
        <Popconfirm
          placement="bottom"
          title={t('storagePath.changePath')}
          description={t('storagePath.changePathConfirm')}
          onConfirm={changeStoragePath}
          disabled={importing}
        >
          <Button size="small" className="mr-2" loading={changing} disabled={importing}>
            {t('storagePath.changePath')}
          </Button>
        </Popconfirm>

        <Button
          size="small"
          onClick={async () => {
            try {
              await window.api.openStoragePath();
            } catch {
              message.error(t('message.openFolderError'));
            }
          }}
        >
          {t('storagePath.openPath')}
        </Button>
      </div>
      <div className="mt-4">
        <Button size="small" onClick={importBoardFolder} loading={importing} disabled={changing}>
          {t('storagePath.importBoardFolder')}
        </Button>
        {boardFolderPicker}
        <p className="mt-2 text-sm">{t('storagePath.importBoardFolderDescription')}</p>
      </div>
    </div>
  );
}
