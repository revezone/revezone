import { useCallback } from 'react';
import { RevezoneFile, RevezoneFolder } from '@renderer/types/file';
import { Model } from 'flexlayout-react';
import { fileTreeIndexeddbStorage } from '@renderer/store/fileTreeIndexeddb';
import useDeleteFile from '../useDeleteFile';
import useFileTree from '../useFileTree';

export default function useDeleteFolder() {
  const { deleteFile } = useDeleteFile();
  const { getFileTree } = useFileTree();

  const deleteFolder = useCallback(
    async (folder: RevezoneFolder, tabModel: Model) => {
      const fileTree = await fileTreeIndexeddbStorage.getFileTree();
      if (!fileTree?.[folder.id]) return;

      const visited = new Set<string>();
      async function deleteTreeItem(id: string) {
        const item = fileTree?.[id];
        if (!item || id === 'root' || visited.has(id)) return;
        visited.add(id);

        if (item.isFolder) {
          for (const childId of item.children ?? []) {
            await deleteTreeItem(String(childId));
          }
          await fileTreeIndexeddbStorage.deleteFolder(id);
        } else {
          await deleteFile(item.data as RevezoneFile, tabModel);
        }
      }

      try {
        await window.api?.validateFolderDeletion(folder.id, fileTree);
        await deleteTreeItem(folder.id);
      } finally {
        await getFileTree();
      }
    },
    [deleteFile, getFileTree]
  );

  return { deleteFolder };
}
