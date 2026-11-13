import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { ensureDir } from './io';
import { getUserFilesStoragePath } from './customStoragePath';
import {
  RevezoneFileTree,
  RevezoneFolder,
  RevezoneFile,
  RevezoneFileType
} from '../../renderer/src/types/file';
import { basename, isAbsolute, join } from 'node:path';
import { TreeItem } from 'react-complex-tree';
import { getUniqueNameInSameTreeLevel } from '../../renderer/src/utils/file';

type RevezoneFileSuffix = '.excalidraw' | '.tldr' | '.md';

const REVEZONE_FILE_SUFFIXES = ['.excalidraw', '.tldr', '.md'];

type EntryIdentity = Pick<fs.Stats, 'dev' | 'ino'>;

let boardImportReservation:
  | {
      storageRoot: string;
      directory: string;
      identity: EntryIdentity;
      files: Map<string, EntryIdentity & { checksum: string }>;
    }
  | undefined;

interface FullPathInfo {
  type: 'folder' | 'file';
  fileType?: RevezoneFileType;
  suffix?: RevezoneFileSuffix;
  path: string;
  parentDirPath: string;
}

export function getFileSuffix(fileType: string | undefined): RevezoneFileSuffix | undefined {
  switch (fileType) {
    case 'board':
      return '.excalidraw';
    case 'note':
      return '.md';
    case 'tldraw':
      return '.tldr';
  }

  return undefined;
}

export function isStoragePathSegment(name: string): boolean {
  return (
    typeof name === 'string' &&
    !!name &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0') &&
    !isAbsolute(name) &&
    !(process.platform === 'win32' && name.includes(':'))
  );
}

export function reserveBoardImportDirectory(): string {
  const storagePath = getUserFilesStoragePath();
  ensureDir(storagePath);
  const storageRoot = fs.realpathSync(storagePath);
  const directory = fs.mkdtempSync(join(storageRoot, 'Imported Boards-'));
  const { dev, ino } = fs.lstatSync(directory);
  boardImportReservation = { storageRoot, directory, identity: { dev, ino }, files: new Map() };
  return basename(directory);
}

function matchesIdentity(entry: EntryIdentity, identity: EntryIdentity) {
  return entry.dev === identity.dev && entry.ino === identity.ino;
}

function boardImportChecksum(data: string) {
  return createHash('sha256').update(data).digest('hex');
}

function getBoardImportDestination(
  directoryName: string,
  fileName: string,
  type: 'board' | 'tldraw',
  data: string
) {
  if (
    !boardImportReservation ||
    directoryName !== basename(boardImportReservation.directory) ||
    fs.realpathSync(getUserFilesStoragePath()) !== boardImportReservation.storageRoot
  ) {
    throw new Error('The import directory is no longer active.');
  }
  if (
    !isStoragePathSegment(fileName) ||
    (type !== 'board' && type !== 'tldraw') ||
    typeof data !== 'string'
  ) {
    throw new Error('Invalid board import path.');
  }

  const { directory, identity, files } = boardImportReservation;
  const entry = fs.lstatSync(directory);
  if (!entry.isDirectory() || !matchesIdentity(entry, identity)) {
    throw new Error('The import directory was replaced.');
  }

  return { path: join(directory, fileName + getFileSuffix(type)), files };
}

export function writeBoardImportFile(
  directoryName: string,
  fileName: string,
  type: 'board' | 'tldraw',
  data: string
) {
  const { path, files } = getBoardImportDestination(directoryName, fileName, type, data);
  const descriptor = fs.openSync(path, 'wx');
  try {
    try {
      const { dev, ino } = fs.fstatSync(descriptor);
      fs.writeFileSync(descriptor, data);
      files.set(path, { dev, ino, checksum: boardImportChecksum(data) });
    } finally {
      fs.closeSync(descriptor);
    }
  } catch (error) {
    files.delete(path);
    fs.unlinkSync(path);
    throw error;
  }
}

export function removeBoardImportFile(
  directoryName: string,
  fileName: string,
  type: 'board' | 'tldraw',
  data: string
) {
  const { path, files } = getBoardImportDestination(directoryName, fileName, type, data);
  const staged = files.get(path);
  const entry = fs.lstatSync(path, { throwIfNoEntry: false });
  if (
    !staged ||
    !entry?.isFile() ||
    !matchesIdentity(entry, staged) ||
    staged.checksum !== boardImportChecksum(data) ||
    !fs.readFileSync(path).equals(Buffer.from(data))
  ) {
    throw new Error('The staged import file changed before rollback.');
  }
  fs.unlinkSync(path);
  files.delete(path);
}

/**
 * ATTENTION: Files's name cannot be same in one directory
 * @param fileId
 * @param fileTree
 * @param filePath
 */
export const getParentPathInFileTree = (
  itemId: string,
  fileTree: RevezoneFileTree,
  filePath = ''
) => {
  let parentItem;

  const items = Object.values(fileTree);

  items.forEach((treeItem: TreeItem) => {
    if (treeItem.children?.includes(itemId)) {
      parentItem = treeItem?.data;
    }
  });

  if (parentItem) {
    let _filePath;
    // @ts-ignore
    if (parentItem.id === 'root') {
      _filePath = filePath;
    } else {
      // @ts-ignore
      _filePath = join(parentItem.name, filePath);
    }
    // @ts-ignore
    filePath = getParentPathInFileTree(parentItem.id, fileTree, _filePath);
  }

  return filePath;
};

export function getFullPathInfo(itemId: string, fileTree: RevezoneFileTree): FullPathInfo {
  const item = fileTree[itemId]?.data;

  const userFilesStoragePath = getUserFilesStoragePath();

  if (!item) {
    throw new Error(`getFullPathInfo: File item ${itemId} not found`);
  }

  const parentPathInFileTree = getParentPathInFileTree(itemId, fileTree);

  const parentDirPath = join(userFilesStoragePath, parentPathInFileTree);

  if (item.id.startsWith('folder_')) {
    const folderFullPath = join(parentDirPath, item.name);

    return {
      type: 'folder',
      path: folderFullPath,
      parentDirPath
    };
  } else {
    const suffix = getFileSuffix(item.type);
    const fullFilePath = join(parentDirPath, `${item.name}${suffix}`);

    return {
      type: 'file',
      fileType: item.type as RevezoneFileType,
      suffix,
      path: fullFilePath,
      parentDirPath
    };
  }
}

export function addOrUpdateFile(fileId: string, value: string, fileTree: RevezoneFileTree) {
  const { type, path: fullFilePath, parentDirPath } = getFullPathInfo(fileId, fileTree);

  ensureDir(type === 'folder' ? fullFilePath : parentDirPath);
  if (type === 'file') fs.writeFileSync(fullFilePath, value);
}

export function onAddFile(fileId: string, value: string, fileTree: RevezoneFileTree) {
  addOrUpdateFile(fileId, value, fileTree);
}

export function onFileDataChange(fileId: string, value: string, fileTree: RevezoneFileTree) {
  addOrUpdateFile(fileId, value, fileTree);
}

export function onRenameFileOrFolder(itemId: string, newName: string, fileTree: RevezoneFileTree) {
  const { type, path: fullFilePath, parentDirPath, suffix } = getFullPathInfo(itemId, fileTree);
  const destination = join(parentDirPath, newName + (suffix ?? ''));

  // Older empty folders were stored in the file tree before they existed on disk.
  if (type === 'folder' && !fs.existsSync(fullFilePath)) ensureDir(destination);
  else fs.renameSync(fullFilePath, destination);
}

function deletionEntryName(item: RevezoneFileTree[string]) {
  const { name, type } = item.data;
  if (!isStoragePathSegment(name)) throw new Error('The item has an invalid storage name.');
  const suffix = item.isFolder ? '' : getFileSuffix(type);
  return suffix === undefined ? undefined : name + suffix;
}

function locateDeletionEntry(id: string, tree: RevezoneFileTree): string | undefined {
  const item = tree[id];
  if (id === 'root' || item?.data.id !== id) throw new Error('Invalid workspace item.');
  const name = deletionEntryName(item);
  const ancestors: string[] = [];
  const visited = new Set([id]);
  let childId = id;
  while (childId !== 'root') {
    const parents = Object.values(tree).filter((entry) => entry.children?.includes(childId));
    const parent = parents[0];
    if (parents.length !== 1 || !parent.isFolder || visited.has(parent.data.id)) {
      throw new Error('The item has an invalid workspace parent.');
    }
    childId = parent.data.id;
    visited.add(childId);
    if (childId !== 'root') ancestors.unshift(deletionEntryName(parent)!);
  }
  if (name === undefined) return;

  try {
    const root = fs.realpathSync(getUserFilesStoragePath());
    const expectedParent = join(root, ...ancestors);
    const parent = fs.realpathSync(expectedParent);
    if (parent !== expectedParent) {
      throw new Error('The item points to a different location on disk.');
    }
    const path = join(parent, name);
    const info = fs.lstatSync(path);
    if (item.isFolder ? !info.isDirectory() : !info.isFile()) {
      throw new Error('The item points to a different location on disk.');
    }
    return path;
  } catch (error) {
    // Older profiles can have a tree entry without a corresponding disk copy.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

export function validateFolderDeletion(id: string, tree: RevezoneFileTree) {
  if (!tree[id]?.isFolder) throw new Error('Invalid workspace folder.');
  const visited = new Set([id]);

  function visit(folderId: string, path?: string) {
    const indexed = new Map<string, RevezoneFileTree[string]>();
    for (const index of tree[folderId].children ?? []) {
      const childId = String(index);
      const child = tree[childId];
      if (visited.has(childId) || child?.data.id !== childId) {
        throw new Error('The folder has an invalid workspace entry.');
      }
      visited.add(childId);
      const name = deletionEntryName(child);
      if (name === undefined) continue;
      if (indexed.has(name)) throw new Error('Two workspace items share a storage name.');
      indexed.set(name, child);
    }

    const onDisk = new Set<string>();
    if (path) {
      for (const entry of fs.readdirSync(path, { withFileTypes: true })) {
        const child = indexed.get(entry.name);
        if (!child || (child.isFolder ? !entry.isDirectory() : !entry.isFile())) {
          throw new Error('The folder contains an unmanaged item.');
        }
        onDisk.add(entry.name);
      }
    }
    for (const [name, child] of indexed) {
      if (child.isFolder) {
        visit(child.data.id, path && onDisk.has(name) ? join(path, name) : undefined);
      }
    }
  }

  visit(id, locateDeletionEntry(id, tree));
}

export function onDeleteFileOrFolder(
  item: RevezoneFile | RevezoneFolder,
  fileTree: RevezoneFileTree
) {
  const path = locateDeletionEntry(item.id, fileTree);
  if (!path) return;
  try {
    if (fileTree[item.id].isFolder) fs.rmdirSync(path);
    else fs.unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function moveFileOrFolder(
  item: RevezoneFile | RevezoneFolder,
  parentId: string,
  fileTree: RevezoneFileTree
) {
  const { path: sourcePath } = getFullPathInfo(item.id, fileTree);
  const { path: parentPath } = getFullPathInfo(parentId, fileTree);

  const uniqueName = getUniqueNameInSameTreeLevel(item, fileTree);

  let destPath = join(parentPath, uniqueName);

  if (item.id.startsWith('file_')) {
    destPath = `${destPath}${getFileSuffix(item.type)}`;
  }

  if (sourcePath !== destPath) {
    fs.renameSync(sourcePath, destPath);
  }
}

export function onDragAndDrop(
  items: TreeItem<RevezoneFile | RevezoneFolder>[],
  parentId: string,
  fileTree: RevezoneFileTree
) {
  items.forEach((item) => {
    moveFileOrFolder(item.data, parentId, fileTree);
  });
}

export function getRevezoneLinkFromCommandLine(args: string[]) {
  let deeplinkingUrl = '';

  // For Windows Only
  args.forEach((arg) => {
    if (/revezone:\/\//.test(arg)) {
      deeplinkingUrl = arg.substring(0, arg.length - 1);
    }
  });

  return deeplinkingUrl;
}

export function getFilePathFromProcessArgv(args: string[]) {
  let filePath = '';

  // For Windows Only
  args.forEach((arg) => {
    let isRevezoneFile = false;

    REVEZONE_FILE_SUFFIXES.forEach((suffix) => {
      if (arg.endsWith(suffix)) {
        isRevezoneFile = true;
      }
    });

    if (isRevezoneFile) {
      filePath = arg;
    }
  });

  return filePath;
}
