import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { nanoid } from 'nanoid';
import { RevezoneFile, RevezoneFolder, RevezoneFileType, RevezoneFileTree } from '../types/file';
import { menuIndexeddbStorage } from './_menuIndexeddb';
import { blockNoteStorage } from './blockNoteStorage';
import { boardIndexeddbStorage, type StoredBoard } from './boardIndexeddb';
import { DEFAULT_FILE_TREE } from '@renderer/utils/constant';
import dayjs from 'dayjs';
import { getUniqueNameInSameTreeLevel } from '../utils/file';
import { tldrawIndexeddbStorage, type TLDrawData } from './tldrawIndexeddb';

export type ImportedBoardSnapshot =
  | { type: 'board'; snapshot: StoredBoard }
  | { type: 'tldraw'; snapshot: TLDrawData };

export interface RevezoneDBSchema extends DBSchema {
  file_tree: {
    key: string;
    value: RevezoneFileTree;
  };
}

export const INDEXEDDB_REVEZONE_FILE_TREE_STORAGE = 'revezone_file_tree';
export const INDEXEDDB_FILE_TREE = 'file_tree';

class FileTreeIndexeddbStorage {
  private database?: Promise<IDBPDatabase<RevezoneDBSchema>>;

  async initDB(): Promise<IDBPDatabase<RevezoneDBSchema>> {
    if (!this.database) {
      this.database = openDB<RevezoneDBSchema>(INDEXEDDB_REVEZONE_FILE_TREE_STORAGE, 1, {
        upgrade(db) {
          db.createObjectStore(INDEXEDDB_FILE_TREE, { autoIncrement: true });
        }
      })
        .then(async (db) => {
          try {
            const existingKey = await db.getKey(INDEXEDDB_FILE_TREE, INDEXEDDB_FILE_TREE);
            if (existingKey === undefined) {
              const initialTree = await menuIndexeddbStorage.getFileTreeFromOlderData();
              const tx = db.transaction(INDEXEDDB_FILE_TREE, 'readwrite');
              if ((await tx.store.getKey(INDEXEDDB_FILE_TREE)) === undefined) {
                await tx.store.add(initialTree, INDEXEDDB_FILE_TREE);
              }
              await tx.done;
            }
            return db;
          } catch (error) {
            db.close();
            throw error;
          }
        })
        .catch((error) => {
          this.database = undefined;
          throw error;
        });
    }

    return this.database;
  }

  async addFolder(name?: string, parentId?: string) {
    const id = `folder_${nanoid()}`;

    const folderInfo = {
      id,
      name: name || 'New Folder',
      gmtCreate: dayjs().toLocaleString(),
      gmtModified: dayjs().toLocaleString()
    };

    await this.addFileTreeItem(folderInfo, true, parentId);

    return folderInfo;
  }

  async addFileTreeItem(
    info: RevezoneFile | RevezoneFolder,
    isFolder: boolean,
    parentId?: string,
    fileData?: string
  ) {
    const destinationId = parentId || 'root';
    const fileTree = await this.changeFileTree((tree) => {
      const parent = tree[destinationId];
      if (!parent?.isFolder) {
        throw new Error('The destination folder is no longer in the workspace.');
      }
      info.name = getUniqueNameInSameTreeLevel(info, tree, destinationId);
      tree[info.id] = { index: info.id, isFolder, data: info, canRename: true };
      parent.children = [info.id, ...(parent.children ?? [])];
    });

    if (info.type && ['board', 'tldraw'].includes(info.type)) {
      window.api?.addFile(info.id, fileData ?? '{}', fileTree);
    } else if (isFolder || info.type === 'note') {
      window.api?.addFile(info.id, '', fileTree);
    }

    return info;
  }

  async addFile(
    name?: string,
    type: RevezoneFileType = 'note',
    parentId?: string,
    fileData?: string
  ): Promise<RevezoneFile> {
    await this.initDB();

    const fileId = `file_${nanoid()}`;

    if (type === 'note') {
      await blockNoteStorage.create(fileId);
    } else if (type === 'board') {
      await boardIndexeddbStorage.addBoard(fileId, fileData && JSON.parse(fileData));
    } else if (type === 'tldraw') {
      await tldrawIndexeddbStorage.addTldraw(fileId, fileData && JSON.parse(fileData));
    }

    const fileInfo = {
      id: fileId,
      name: name || '',
      type,
      gmtCreate: dayjs().toLocaleString(),
      gmtModified: dayjs().toLocaleString()
    };

    await this.addFileTreeItem(fileInfo, false, parentId, fileData);

    return fileInfo;
  }

  async importBoardCopy(
    folderName: string,
    folderId: string | undefined,
    fileName: string,
    data: string,
    board: ImportedBoardSnapshot
  ) {
    const destinationId = folderId ?? `folder_${nanoid()}`;
    const fileId = `file_${nanoid()}`;
    const timestamp = dayjs().toLocaleString();
    const file: RevezoneFile = {
      id: fileId,
      name: fileName,
      type: board.type,
      gmtCreate: timestamp,
      gmtModified: timestamp
    };

    if (board.type === 'board') await boardIndexeddbStorage.addBoard(fileId, board.snapshot);
    else await tldrawIndexeddbStorage.addTldraw(fileId, board.snapshot);

    let copyWritten = false;
    try {
      await window.api.writeBoardImportFile(folderName, fileName, board.type, data);
      copyWritten = true;

      // Publish both the folder and the first successfully written copy together.
      await this.changeFileTree((tree) => {
        const root = tree.root;
        if (!root?.isFolder) throw new Error('The workspace folder is unavailable.');
        if (!folderId) {
          if (root.children?.some((id) => tree[id]?.data.name === folderName)) {
            throw new Error('The import folder is already in use.');
          }
          tree[destinationId] = {
            index: destinationId,
            isFolder: true,
            canRename: true,
            data: {
              id: destinationId,
              name: folderName,
              gmtCreate: timestamp,
              gmtModified: timestamp
            }
          };
          root.children = [destinationId, ...(root.children ?? [])];
        }
        const folder = tree[destinationId];
        if (
          !folder?.isFolder ||
          folder.data.name !== folderName ||
          !root.children?.includes(destinationId)
        ) {
          throw new Error('The import folder was moved or renamed.');
        }
        tree[fileId] = { index: fileId, canRename: true, data: file };
        folder.children = [...(folder.children ?? []), fileId];
      });
    } catch (error) {
      const removeSnapshot =
        board.type === 'board'
          ? boardIndexeddbStorage.deleteBoard(fileId)
          : tldrawIndexeddbStorage.deleteTldraw(fileId);
      const rollback = [removeSnapshot];
      if (copyWritten) {
        rollback.push(window.api.removeBoardImportFile(folderName, fileName, board.type, data));
      }
      for (const result of await Promise.allSettled(rollback)) {
        if (result.status === 'rejected') {
          console.error('Could not roll back the board import', result.reason);
        }
      }
      throw error;
    }

    return destinationId;
  }

  async changeFileTree(change: (tree: RevezoneFileTree) => void): Promise<RevezoneFileTree> {
    const db = await this.initDB();
    const tx = db.transaction(INDEXEDDB_FILE_TREE, 'readwrite');
    const tree = (await tx.store.get(INDEXEDDB_FILE_TREE)) ?? structuredClone(DEFAULT_FILE_TREE);
    change(tree);
    await tx.store.put(tree, INDEXEDDB_FILE_TREE);
    await tx.done;
    return tree;
  }

  async getFile(fileId: string): Promise<RevezoneFile | undefined> {
    const db = await this.initDB();
    const fileTree = await db.get(INDEXEDDB_FILE_TREE, INDEXEDDB_FILE_TREE);
    return fileTree?.[fileId]?.data as RevezoneFile;
  }

  async deleteFile(fileId: string) {
    await this.initDB();

    await this.deleteItemFromFileTree(fileId);
  }

  async deleteItemFromFileTree(id: string) {
    const tree = await this.getFileTree();
    const item = tree?.[id];
    if (!tree || !item || id === 'root') return;
    if (item.children?.some((childId) => tree[childId])) {
      throw new Error('Delete the folder contents before deleting the folder.');
    }

    await window.api?.deleteFileOrFolder(item.data, tree);

    await this.changeFileTree((currentTree) => {
      delete currentTree[id];
      for (const parent of Object.values(currentTree)) {
        parent.children = parent.children?.filter((childId) => childId !== id);
      }
    });
  }

  async getFileTree(): Promise<RevezoneFileTree | undefined> {
    const db = await this.initDB();
    const fileTree = await db.get(INDEXEDDB_FILE_TREE, INDEXEDDB_FILE_TREE);

    // DEBUG
    // @ts-ignore
    window.fileTree = fileTree;

    return fileTree;
  }

  async updateFileGmtModified(file: RevezoneFile) {
    await this.changeFileTree((tree) => {
      const item = tree[file.id];
      if (item) item.data.gmtModified = dayjs().toLocaleString();
    });
  }

  async updateFileOrFolderName(item: RevezoneFolder | RevezoneFile, name: string) {
    let oldFileTree: RevezoneFileTree | undefined;
    let uniqueName = name;
    await this.changeFileTree((tree) => {
      const current = tree[item.id];
      if (!current || current.data.name === name) return;
      const parent = Object.values(tree).find((entry) => entry.children?.includes(item.id));
      uniqueName = getUniqueNameInSameTreeLevel({ ...current.data, name }, tree, parent?.data.id);
      if (uniqueName === current.data.name) return;
      oldFileTree = structuredClone(tree);
      current.data.name = uniqueName;
    });

    if (oldFileTree) window.api?.renameFileOrFolder(item.id, uniqueName, oldFileTree);
  }

  async deleteFolder(folderId: string) {
    if (!folderId) return;

    await this.initDB();

    await this.deleteItemFromFileTree(folderId);
  }
}

export const fileTreeIndexeddbStorage = new FileTreeIndexeddbStorage();
