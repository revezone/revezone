import { app, shell, BrowserWindow, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { join } from 'path';
import { pathToFileURL } from 'node:url';
import { electronApp, optimizer, is } from '@electron-toolkit/utils';
import { isMacOS } from './utils/platform';
import {
  loadCustomFont,
  batchActiveCustomFonts,
  getRegisteredFonts,
  removeCustomFont,
  switchFontfamily
} from './utils/customFonts';
import { registerAppMenu } from './utils/menu';
import { EVENTS } from '../preload/events';
import Store from 'electron-store';
import './utils/os';
import {
  onFileDataChange,
  onRenameFileOrFolder,
  onDeleteFileOrFolder,
  validateFolderDeletion,
  onAddFile,
  onDragAndDrop,
  reserveBoardImportDirectory,
  writeBoardImportFile,
  removeBoardImportFile,
  getRevezoneLinkFromCommandLine,
  getFilePathFromProcessArgv
} from './utils/localFilesStorage';
import {
  customStoragePath,
  getUserFilesStoragePath,
  openStoragePath,
  showItemInFolder
} from './utils/customStoragePath';
import { RevezoneFileTree, RevezoneFolder, RevezoneFile } from '../renderer/src/types/file';
import { TreeItem } from 'react-complex-tree';
import fs from 'node:fs';
import { VersionHistoryStore } from './utils/versionHistory';
import { registerAiService } from './utils/aiService';
import { searchCommunity } from './utils/communitySearch';
import { COMMUNITY_SEARCH_CHANNEL } from '../shared/community';
import { registerNoteAssets, registerNoteAssetScheme } from './utils/noteAssets';
import type { BoardMirrors } from '../shared/storagePath';

const DEFAULT_WINDOW_WIDTH = 1200;
const DEFAULT_WINDOW_HEIGHT = 770;

// 创建一个新的存储实例
const store = new Store();
const versionHistory = new VersionHistoryStore(join(app.getPath('userData'), 'version-history'));

let mainWindow: BrowserWindow | null;

// IMPORTANT: to fix file save problem in excalidraw: The request is not allowed by the user agent or the platform in the current context
app.commandLine.appendSwitch('enable-experimental-web-platform-features');
registerNoteAssetScheme();

app.setAsDefaultProtocolClient('revezone');

function rendererUrl(): string {
  return (
    (is.dev && process.env['ELECTRON_RENDERER_URL']) ||
    pathToFileURL(join(__dirname, '../renderer/index.html')).href
  );
}

function isRendererUrl(value: string): boolean {
  try {
    const actual = new URL(value);
    const expected = new URL(rendererUrl());
    actual.hash = '';
    expected.hash = '';
    return actual.href === expected.href;
  } catch {
    return false;
  }
}

function assertRendererSender(event: IpcMainInvokeEvent) {
  const frame = event.senderFrame;
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    !frame ||
    frame.parent ||
    !isRendererUrl(frame.url)
  ) {
    throw new Error('Request did not come from the app');
  }
}

function registerVersionHistory() {
  ipcMain.handle(EVENTS.versionList, (event, docId: unknown) => {
    assertRendererSender(event);
    return versionHistory.list(docId);
  });
  ipcMain.handle(EVENTS.versionGet, (event, docId: unknown, versionId: unknown) => {
    assertRendererSender(event);
    return versionHistory.get(docId, versionId);
  });
  ipcMain.handle(EVENTS.versionSave, (event, input: unknown) => {
    assertRendererSender(event);
    return versionHistory.save(input);
  });
}

function createWindow(): BrowserWindow {
  if (mainWindow) return mainWindow;

  const savedSize = store.get('windowSize', {
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT
  }) as { width: number; height: number };

  getRegisteredFonts();
  process.env['USER_FILES_STORAGE_PATH'] = getUserFilesStoragePath();

  if (process.platform === 'win32') {
    process.env.DEEP_LINKING_URL = getRevezoneLinkFromCommandLine(process.argv);
    const filePath = getFilePathFromProcessArgv(process.argv);
    if (filePath) {
      try {
        process.env.OPEN_FILE_DATA = fs.readFileSync(filePath, 'utf8');
        process.env.OPEN_FILE_PATH = filePath;
      } catch (error) {
        console.error('Could not open the launch file', error);
      }
    }
  }

  // Create the browser window.
  mainWindow = new BrowserWindow({
    titleBarStyle: isMacOS() ? 'hiddenInset' : 'default',
    titleBarOverlay: isMacOS() ? false : true,
    width: savedSize.width,
    height: savedSize.height,
    show: false,
    frame: true,
    trafficLightPosition: { x: 10, y: 14 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  });

  registerAppMenu();
  registerAiService(mainWindow);

  mainWindow.setMenuBarVisibility(false);

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow?.removeAllListeners();
    mainWindow = null;
    ipcMain.removeAllListeners();
  });

  mainWindow.on('resize', () => {
    const [width, height] = mainWindow?.getSize() || [DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT];

    store.set('windowSize', { width, height });
  });

  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      const url = new URL(details.url);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        void shell
          .openExternal(url.href)
          .catch((error) => console.error('Could not open link', error));
      }
    } catch {
      // Ignore malformed or disallowed links.
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event) => {
    if (!isRendererUrl(event.url)) event.preventDefault();
  });
  mainWindow.webContents.on('will-redirect', (event) => {
    if (event.isMainFrame && !isRendererUrl(event.url)) event.preventDefault();
  });
  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow) batchActiveCustomFonts(mainWindow);
  });

  // mainWindow.webContents.openDevTools();

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  void mainWindow.loadURL(rendererUrl());

  if (isMacOS()) {
    ipcMain.on(EVENTS.toggleTrafficLight, (event, isShow) => {
      mainWindow?.setWindowButtonVisibility(isShow);
    });
  }

  ipcMain.on(EVENTS.loadCustomFont, async () => {
    mainWindow && loadCustomFont(mainWindow);
  });

  ipcMain.on(EVENTS.removeCustomFont, async (event, fontPath: string) => {
    mainWindow && removeCustomFont(fontPath, mainWindow);
  });

  ipcMain.on(EVENTS.switchFontfamily, async (event, fontName: string) => {
    mainWindow && switchFontfamily(mainWindow, fontName);
  });

  ipcMain.on(EVENTS.addFile, (event, fileId: string, value: string, fileTree: RevezoneFileTree) => {
    onAddFile(fileId, value, fileTree);
  });

  ipcMain.on(
    EVENTS.fileDataChange,
    (_event, fileId: string, value: string, fileTree: RevezoneFileTree) => {
      try {
        onFileDataChange(fileId, value, fileTree);
      } catch (error) {
        console.error('Could not update the local file copy', error);
      }
    }
  );

  ipcMain.on(
    EVENTS.renameFileOrFolder,
    async (event, fileId: string, newName: string, fileTree: RevezoneFileTree) => {
      onRenameFileOrFolder(fileId, newName, fileTree);
    }
  );

  ipcMain.on(
    EVENTS.dragAndDrop,
    async (
      event,
      items: TreeItem<RevezoneFile | RevezoneFolder>[],
      parentId: string,
      fileTree: RevezoneFileTree
    ) => {
      onDragAndDrop(items, parentId, fileTree);
    }
  );

  return mainWindow;
}

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  // For Windows
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    // console.log('second instance', commandLine, workingDirectory);
    // console.log('process.argv', process.argv);

    // notify(commandLine?.join(', '));
    // notify(process.argv.join(', '));

    // Someone tried to run a second instance, we should focus our window.
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      setTimeout(() => {
        const link = getRevezoneLinkFromCommandLine(commandLine);
        link && mainWindow?.webContents.send(EVENTS.openRevezoneLinkSuccess, link);
      }, 500);
    }
  });
}

// For Mac OS Only
app.on('open-file', (event, path) => {
  event.preventDefault();

  console.log('open file: ', path);

  const fileData = fs.readFileSync(path).toString();

  let _mainWindow = mainWindow;

  if (BrowserWindow.getAllWindows().length === 0) {
    app.whenReady().then(() => {
      _mainWindow = createWindow();
      _mainWindow.webContents.on('did-finish-load', () => {
        setTimeout(() => {
          mainWindow?.webContents.send(EVENTS.openFileSuccess, path, fileData);
        }, 500);
      });
    });
  } else {
    mainWindow?.webContents.send(EVENTS.openFileSuccess, path, fileData);
  }
});

// For Mac OS Only
app.on('open-url', (event, link) => {
  event.preventDefault();

  console.log('open-url', link);

  process.env.DEEP_LINKING_URL = link;

  let _mainWindow = mainWindow;

  if (BrowserWindow.getAllWindows().length === 0) {
    app.whenReady().then(() => {
      _mainWindow = createWindow();
    });
  } else {
    _mainWindow?.webContents.send(EVENTS.openRevezoneLinkSuccess, link);
  }
});

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron');
  registerVersionHistory();
  registerNoteAssets(assertRendererSender);
  ipcMain.handle(
    EVENTS.validateFolderDeletion,
    (event, folderId: string, tree: RevezoneFileTree) => {
      assertRendererSender(event);
      validateFolderDeletion(folderId, tree);
    }
  );
  ipcMain.handle(
    EVENTS.deleteFileOrFolder,
    (event, item: RevezoneFile | RevezoneFolder, fileTree: RevezoneFileTree) => {
      assertRendererSender(event);
      onDeleteFileOrFolder(item, fileTree);
    }
  );
  ipcMain.handle(EVENTS.openStoragePath, (event) => {
    assertRendererSender(event);
    return openStoragePath();
  });
  ipcMain.handle(EVENTS.getStoragePath, (event) => {
    assertRendererSender(event);
    return getUserFilesStoragePath();
  });
  ipcMain.handle(EVENTS.reserveBoardImportDirectory, (event) => {
    assertRendererSender(event);
    return reserveBoardImportDirectory();
  });
  ipcMain.handle(
    EVENTS.writeBoardImportFile,
    (event, directory: string, name: string, type: 'board' | 'tldraw', data: string) => {
      assertRendererSender(event);
      writeBoardImportFile(directory, name, type, data);
    }
  );
  ipcMain.handle(
    EVENTS.removeBoardImportFile,
    (event, directory: string, name: string, type: 'board' | 'tldraw', data: string) => {
      assertRendererSender(event);
      removeBoardImportFile(directory, name, type, data);
    }
  );
  ipcMain.handle(
    EVENTS.customStoragePath,
    (event, tree: RevezoneFileTree, boards: BoardMirrors) => {
      assertRendererSender(event);
      if (!mainWindow) throw new Error('The app window has closed');
      return customStoragePath(mainWindow, tree, boards);
    }
  );
  ipcMain.handle(EVENTS.showItemInFolder, (event, itemId: string, fileTree: RevezoneFileTree) => {
    assertRendererSender(event);
    return showItemInFolder(itemId, fileTree);
  });
  let searchPending = false;
  ipcMain.handle(COMMUNITY_SEARCH_CHANNEL, async (event, input: unknown) => {
    assertRendererSender(event);
    if (searchPending) throw new Error('A community search is already in progress.');
    searchPending = true;
    try {
      return await searchCommunity(input);
    } finally {
      searchPending = false;
    }
  });

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  createWindow();

  // autoUpdater.checkForUpdatesAndNotify();

  // autoUpdater.on('update-available', (info) => {
  //   notify(`update avilable: ${info && JSON.stringify(info)} `);
  // });

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// In this file you can include the rest of your app"s specific main process
// code. You can also put them in separate files and require them here.
