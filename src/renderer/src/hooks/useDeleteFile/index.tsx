import { useCallback } from 'react';
import { RevezoneFile } from '@renderer/types/file';
import { Model } from 'flexlayout-react';
import { fileTreeIndexeddbStorage } from '@renderer/store/fileTreeIndexeddb';
import { boardIndexeddbStorage } from '@renderer/store/boardIndexeddb';
import useTabJsonModel from '../useTabJsonModel';
import useFileTree from '../useFileTree';
import { tldrawIndexeddbStorage } from '@renderer/store/tldrawIndexeddb';
import { pauseFileDataChanges } from '@renderer/utils/file';

export default function useDeleteFile() {
  const { deleteTab } = useTabJsonModel();
  const { getFileTree } = useFileTree();

  const deleteFile = useCallback(
    async (file: RevezoneFile, tabModel: Model) => {
      const resumeFileDataChanges = pauseFileDataChanges(file.id);
      let deleted = false;
      try {
        await fileTreeIndexeddbStorage.deleteFile(file.id);
        deleted = true;
        await deleteTab(file.id, tabModel);

        switch (file.type) {
          case 'board':
            await boardIndexeddbStorage.deleteBoard(file.id);
            break;
          case 'tldraw':
            await tldrawIndexeddbStorage.deleteTldraw(file.id);
            break;
        }
      } finally {
        resumeFileDataChanges(deleted);
        await getFileTree();
      }
    },
    [deleteTab, getFileTree]
  );

  return { deleteFile };
}
