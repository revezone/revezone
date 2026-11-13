import { useRef, useState, type ChangeEvent } from 'react';
import { message } from 'antd';
import { useStore } from 'jotai';
import { useTranslation } from 'react-i18next';
import useAddFile from '@renderer/hooks/useAddFile';
import useFileTree from '@renderer/hooks/useFileTree';
import useOpenKeys from '@renderer/hooks/useOpenKeys';
import useTabJsonModel from '@renderer/hooks/useTabJsonModel';
import type { StoredBoard } from '@renderer/store/boardIndexeddb';
import { tabModelAtom } from '@renderer/store/jotai';
import {
  fileTreeIndexeddbStorage,
  type ImportedBoardSnapshot
} from '@renderer/store/fileTreeIndexeddb';
import {
  parseTldrawSnapshot,
  UnsupportedTldrawContentError
} from '@renderer/store/tldrawIndexeddb';
import {
  getFileNameWithoutSuffix,
  getFileSuffix,
  getFileTypeFromSuffix
} from '@renderer/utils/file';

const supportedBoardSuffixes = ['.excalidraw', '.tldr'];

function boardType(fileName: string) {
  const suffix = getFileSuffix(fileName).toLowerCase();
  if (!supportedBoardSuffixes.includes(suffix)) return undefined;
  return getFileTypeFromSuffix(suffix) as ImportedBoardSnapshot['type'];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseBoardSnapshot(
  type: ImportedBoardSnapshot['type'],
  data: string
): ImportedBoardSnapshot {
  const snapshot: unknown = JSON.parse(data);
  if (type === 'tldraw') {
    return { type, snapshot: parseTldrawSnapshot(snapshot) };
  }
  if (isObject(snapshot) && Array.isArray(snapshot.elements)) {
    return { type, snapshot: snapshot as StoredBoard };
  }
  throw new Error('Unsupported whiteboard file data.');
}

function uniqueCopyName(fileName: string, names: Set<string>) {
  const original = getFileNameWithoutSuffix(fileName);
  const key = (name: string) => name.normalize('NFC').toLowerCase();
  let name = original;
  for (let index = 1; names.has(key(name)); index++) {
    name = `${original}(${index})`;
  }
  names.add(key(name));
  return name;
}

export function useImportBoardFolder() {
  const { t } = useTranslation();
  const { getFileTree } = useFileTree();
  const { addOpenKeys } = useOpenKeys();
  const pickerRef = useRef<HTMLInputElement>(null);
  const inProgress = useRef(false);
  const [importing, setImporting] = useState(false);

  function importBoardFolder() {
    if (!inProgress.current) pickerRef.current?.click();
  }

  async function onChooseFolder(event: ChangeEvent<HTMLInputElement>) {
    // Snapshot the selected files before creating copies, even if the source is the storage folder.
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (inProgress.current || files.length === 0) return;

    inProgress.current = true;
    setImporting(true);
    const names = new Set<string>();
    let folderName: string | undefined;
    let folderId: string | undefined;
    let imported = 0;
    let failed = 0;
    try {
      for (const file of files) {
        const type = boardType(file.name);
        if (!type) continue;

        let data: string;
        let board: ImportedBoardSnapshot;
        try {
          data = await file.text();
          board = parseBoardSnapshot(type, data);
        } catch (error) {
          console.error('Could not read a selected whiteboard', error);
          failed++;
          continue;
        }

        folderName ??= await window.api.reserveBoardImportDirectory();
        try {
          folderId = await fileTreeIndexeddbStorage.importBoardCopy(
            folderName,
            folderId,
            uniqueCopyName(file.name, names),
            data,
            board
          );
          imported++;
        } catch (error) {
          console.error('Could not import a whiteboard copy', error);
          failed++;
        }
      }

      if (folderId) {
        addOpenKeys([folderId]);
        await getFileTree();
      }
      if (failed) message.warning(t('storagePath.importedBoardsWithErrors', { imported, failed }));
      else if (imported) message.success(t('storagePath.importedBoards', { count: imported }));
      else message.info(t('storagePath.noBoardsFound'));
    } catch (error) {
      console.error('Could not import whiteboards from the selected folder', error);
      message.error(t('storagePath.importBoardsError'));
    } finally {
      inProgress.current = false;
      setImporting(false);
    }
  }

  const directoryPickerAttributes = { webkitdirectory: '' };
  const boardFolderPicker = (
    <input
      ref={pickerRef}
      type="file"
      {...directoryPickerAttributes}
      multiple
      hidden
      onChange={onChooseFolder}
    />
  );

  return { importBoardFolder, boardFolderPicker, importing };
}

export function useImportBoards() {
  const { t } = useTranslation();
  const { addFile } = useAddFile();
  const { model } = useTabJsonModel();
  const store = useStore();
  const pickerRef = useRef<HTMLInputElement>(null);

  const importBoards = () => pickerRef.current?.click();

  const onChooseBoards = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';

    for (const file of files) {
      const type = getFileTypeFromSuffix(getFileSuffix(file.name).toLowerCase());

      if (type !== 'board' && type !== 'tldraw') {
        message.error(t('welcome.unsupportedBoard', { name: file.name }));
        continue;
      }

      try {
        const data = await file.text();
        await addFile(
          getFileNameWithoutSuffix(file.name),
          type,
          store.get(tabModelAtom),
          'root',
          data
        );
      } catch (error) {
        console.error(error);
        message.error(
          error instanceof UnsupportedTldrawContentError
            ? t('message.tldrawUnsupportedFile')
            : t('welcome.importBoardError', { name: file.name })
        );
      }
    }
  };

  const boardPicker = (
    <input
      ref={pickerRef}
      type="file"
      accept={supportedBoardSuffixes.join(',')}
      multiple
      hidden
      onChange={onChooseBoards}
    />
  );

  return { importBoards, boardPicker, canImport: !!model };
}

export default function ImportFiles() {
  const { t } = useTranslation();
  const { importBoards, boardPicker, canImport } = useImportBoards();

  return (
    <>
      <button type="button" onClick={importBoards} disabled={!canImport}>
        {t('operation.import')}
      </button>
      {boardPicker}
    </>
  );
}
