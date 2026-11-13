import { BrowserWindow, dialog, app, shell } from 'electron';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ensureDir } from './io';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { getFileSuffix, getFullPathInfo, isStoragePathSegment } from './localFilesStorage';
import type { RevezoneFileTree } from '@renderer/types/file';
import type { BoardMirrors, StoragePathChangeResult } from '../../shared/storagePath';

const USER_DATA_PATH = app.getPath('userData');

const REVEZONE_APP_CONFIG_DIR = join(USER_DATA_PATH, 'revezone_app_config');
const CONFIG_PATH = join(REVEZONE_APP_CONFIG_DIR, 'config.json');

const DEFAULT_LOCAL_FILES_STORAGE_PATH = join(USER_DATA_PATH, 'user_files');

type FileHashes = Record<string, string>;
type StorageConfig = {
  local_storage_path?: string;
  mirror_hashes?: Record<string, FileHashes>;
};

type FileCopy = { path: string; data: Buffer; previous?: Buffer };
let changingStoragePath = false;

class MirrorError extends Error {
  constructor(readonly status: 'conflict' | 'missing', readonly path: string) {
    super(path);
  }
}

function readConfig(): StorageConfig {
  try {
    const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    return config && typeof config === 'object' ? config : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

function configuredPath(config: StorageConfig) {
  const path = config.local_storage_path;
  return typeof path === 'string' && isAbsolute(path) ? path : DEFAULT_LOCAL_FILES_STORAGE_PATH;
}

function digest(content: Buffer) {
  return createHash('sha256').update(content).digest('hex');
}

function sameJson(a: Buffer, b: Buffer) {
  try {
    return isDeepStrictEqual(JSON.parse(a.toString('utf8')), JSON.parse(b.toString('utf8')));
  } catch {
    return false;
  }
}

function sameExcalidrawMirror(a: Buffer, b: Buffer, name: string) {
  try {
    const oldScene = JSON.parse(a.toString('utf8'));
    const currentScene = JSON.parse(b.toString('utf8'));
    const scenes = [oldScene, currentScene];
    if (
      !scenes.every(
        (scene) => scene?.type === 'excalidraw' && Array.isArray(scene.elements) && scene.appState
      )
    ) {
      return false;
    }

    // A packaged app and a new install write their respective renderer URLs.
    if (
      scenes.every(
        ({ source }) =>
          typeof source === 'string' && /^file:\/\/\/.+\/out\/renderer\/index\.html$/.test(source)
      )
    ) {
      delete oldScene.source;
      delete currentScene.source;
    }
    // Older exports kept the original default title after renaming the tree item.
    if (oldScene.appState.name === 'New Board' && currentScene.appState.name === name) {
      oldScene.appState.name = name;
    }
    for (const scene of scenes) {
      const { appState, elements } = scene;
      for (const key of [
        'scrolledOutside',
        'selectedElementIds',
        'offsetLeft',
        'offsetTop',
        'width',
        'height'
      ]) {
        delete appState[key];
      }
      for (const element of elements) {
        if (element.boundElements === null) element.boundElements = [];
      }
    }
    return isDeepStrictEqual(oldScene, currentScene);
  } catch {
    return false;
  }
}

function copyExclusive(path: string, data: string | Buffer) {
  const fd = openSync(path, 'wx');
  try {
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
}

function writeAtomically(path: string, content: string | Buffer) {
  const temporary = join(dirname(path), `.revezone-${randomUUID()}.tmp`);
  copyExclusive(temporary, content);
  try {
    renameSync(temporary, path);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}

function planMirrors(
  source: string,
  destination: string,
  tree: RevezoneFileTree,
  boards: BoardMirrors,
  knownSourceHashes: FileHashes,
  knownDestinationHashes: FileHashes
) {
  const directories: string[] = [];
  const copies: FileCopy[] = [];
  const sourceHashes: FileHashes = Object.create(null);
  const destinationHashes: FileHashes = Object.create(null);
  const seen = new Set<string>(['root']);

  function visit(parentId: string, folder = '') {
    for (const index of tree[parentId]?.children ?? []) {
      const id = String(index);
      const item = tree[id];
      if (seen.has(id) || item?.data.id !== id) throw new Error('Invalid file tree');
      seen.add(id);

      const { name, type } = item.data;
      const suffix = item.isFolder ? '' : getFileSuffix(type);
      if (suffix === undefined) continue;
      if (!isStoragePathSegment(name)) {
        throw new MirrorError('conflict', name);
      }

      const entry = join(folder, name + suffix);
      const sourcePath = join(source, entry);
      const targetPath = join(destination, entry);
      const sourceInfo = lstatSync(sourcePath, { throwIfNoEntry: false });
      const targetInfo = lstatSync(targetPath, { throwIfNoEntry: false });
      if (item.isFolder) {
        if (
          (sourceInfo && !sourceInfo.isDirectory()) ||
          (targetInfo && !targetInfo.isDirectory())
        ) {
          throw new MirrorError('conflict', entry);
        }
        if (!targetInfo) directories.push(targetPath);
        visit(id, entry);
        continue;
      }

      if ((sourceInfo && !sourceInfo.isFile()) || (targetInfo && !targetInfo.isFile())) {
        throw new MirrorError('conflict', entry);
      }
      const sourceData = sourceInfo && readFileSync(sourcePath);
      const targetData = targetInfo && readFileSync(targetPath);
      const snapshot =
        (type === 'board' || type === 'tldraw') && typeof boards[id] === 'string'
          ? Buffer.from(boards[id])
          : undefined;
      // Keep original serialization if it already represents the current scene.
      const sourceMatches =
        sourceData && snapshot && (sourceData.equals(snapshot) || sameJson(sourceData, snapshot));
      const data = sourceMatches ? sourceData : snapshot ?? sourceData;
      const stamp = (content: Buffer) => `${id}:${digest(content)}`;
      if (sourceData) {
        const sourceHash = stamp(sourceData);
        if (
          sourceMatches ||
          knownSourceHashes[entry] === sourceHash ||
          (snapshot && type === 'board' && sameExcalidrawMirror(sourceData, snapshot, name))
        ) {
          sourceHashes[entry] = sourceHash;
        }
      }
      if (!data) {
        if (type === 'note' && !targetData) continue;
        if (type === 'note') throw new MirrorError('conflict', entry);
        throw new MirrorError('missing', entry);
      }

      const hash = stamp(data);
      if (targetData) {
        const targetHash = stamp(targetData);
        if (targetHash === hash || (snapshot && sameJson(targetData, data))) {
          destinationHashes[entry] = targetHash;
          continue;
        }
        if (knownDestinationHashes[entry] !== targetHash) throw new MirrorError('conflict', entry);
      }
      copies.push({ path: targetPath, data, previous: targetData });
      destinationHashes[entry] = hash;
    }
  }

  if (!tree.root?.isFolder) throw new Error('The file tree has not loaded');
  visit('root');
  return { directories, copies, sourceHashes, destinationHashes };
}

function changeStoragePath(path: string, tree: RevezoneFileTree, boards: BoardMirrors) {
  const config = readConfig();
  const current = configuredPath(config);
  const source = existsSync(current) ? realpathSync(current) : current;
  const destination = realpathSync(path);
  if (source === destination) return current;

  if (!statSync(destination).isDirectory()) throw new Error('The selected path is not a folder');
  accessSync(destination, constants.W_OK | constants.X_OK);
  const known = config.mirror_hashes ?? {};
  const plan = planMirrors(
    source,
    destination,
    tree,
    boards,
    known[source] ?? {},
    known[destination] ?? {}
  );

  const undo: Array<() => void> = [];
  try {
    for (const directory of plan.directories) {
      mkdirSync(directory);
      undo.push(() => rmdirSync(directory));
    }
    for (const { path: target, data, previous } of plan.copies) {
      if (previous) {
        if (!lstatSync(target).isFile() || !readFileSync(target).equals(previous)) {
          throw new MirrorError('conflict', relative(destination, target));
        }
        accessSync(target, constants.W_OK);
        writeAtomically(target, data);
        undo.push(() => {
          if (lstatSync(target).isFile() && readFileSync(target).equals(data))
            writeAtomically(target, previous);
        });
      } else {
        copyExclusive(target, data);
        undo.push(() => {
          if (lstatSync(target).isFile() && readFileSync(target).equals(data)) unlinkSync(target);
        });
      }
    }
    ensureDir(REVEZONE_APP_CONFIG_DIR);
    writeAtomically(
      CONFIG_PATH,
      JSON.stringify(
        {
          ...config,
          local_storage_path: path,
          mirror_hashes: {
            ...known,
            [source]: plan.sourceHashes,
            [destination]: plan.destinationHashes
          }
        },
        null,
        2
      )
    );
  } catch (error) {
    for (const rollback of undo.reverse()) {
      try {
        rollback();
      } catch (rollbackError) {
        console.error('Could not undo a storage copy', rollbackError);
      }
    }
    throw error;
  }
  return path;
}

export const customStoragePath = async (
  mainWindow: BrowserWindow,
  tree: RevezoneFileTree,
  boards: BoardMirrors
): Promise<StoragePathChangeResult> => {
  if (changingStoragePath) return { status: 'failed' };
  changingStoragePath = true;
  try {
    const selection = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory']
    });
    const path = selection.filePaths[0];
    if (selection.canceled || !path) return { status: 'cancelled' };
    return { status: 'changed', path: changeStoragePath(path, tree, boards) };
  } catch (error) {
    if (error instanceof MirrorError) return { status: error.status, path: error.path };
    console.error('Could not change the storage folder', error);
    return { status: 'failed' };
  } finally {
    changingStoragePath = false;
  }
};

export const openStoragePath = async (path = getUserFilesStoragePath()) => {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('The storage folder does not exist.');
  }

  const error = await shell.openPath(path);
  if (error) throw new Error(error);
};

export const showItemInFolder = async (itemId: string, fileTree: RevezoneFileTree) => {
  const { path, parentDirPath } = getFullPathInfo(itemId, fileTree);

  if (existsSync(path)) {
    shell.showItemInFolder(path);
    return false;
  }

  const parentExists = statSync(parentDirPath, { throwIfNoEntry: false })?.isDirectory();
  await openStoragePath(parentExists ? parentDirPath : getUserFilesStoragePath());
  return !parentExists;
};

export const getUserFilesStoragePath = () => {
  try {
    return configuredPath(readConfig());
  } catch {
    return DEFAULT_LOCAL_FILES_STORAGE_PATH;
  }
};
