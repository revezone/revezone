import { useCallback, useRef, useState } from 'react';
import {
  FileEdit,
  Trash2,
  ClipboardCopy,
  FileType,
  Palette,
  FolderPlus,
  FolderOpen
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { RevezoneFile, RevezoneFileTree, RevezoneFolder } from '@renderer/types/file';
import useAddFile from '../useAddFile';
import useAddFolder from '../useAddFolder';
import { setRenamingMenuItemIdToLocal } from '@renderer/store/localstorage';
import { TreeItem, TreeItemRenderContext } from 'react-complex-tree';
import { message, Modal } from 'antd';
import type { ItemType } from 'antd/es/menu/hooks/useItems';
import { Model } from 'flexlayout-react';
import { TldrawIcon } from '@renderer/icons';
import { isInRevezoneApp } from '@renderer/utils/navigator';

interface Props {
  deleteFile: (file: RevezoneFile, tabModel: Model) => Promise<void>;
  deleteFolder: (folder: RevezoneFolder, tabModel: Model) => Promise<void>;
}

export default function useFileTreeContextMenu(props: Props) {
  const { t } = useTranslation();
  const { deleteFile, deleteFolder } = props;
  const { addFile } = useAddFile();
  const { addFolder } = useAddFolder();
  const [deleteItems, setDeleteItems] = useState<TreeItem<RevezoneFile | RevezoneFolder>[]>([]);
  const [deleting, setDeleting] = useState(false);
  const deletionInProgress = useRef(false);

  const getFileTreeContextMenu = useCallback(
    (
      item: RevezoneFile | RevezoneFolder,
      context: TreeItemRenderContext,
      isFolder: boolean,
      tabModel: Model | undefined,
      fileTree: RevezoneFileTree,
      selectedKeys: string[]
    ): ItemType[] | undefined | any[] => {
      if (!(tabModel && fileTree[item.id])) {
        return;
      }

      const openDirectoryMenu = isInRevezoneApp
        ? [
            {
              key: 'open_directory',
              label: t('operation.openDirectory'),
              icon: <FolderOpen className="w-4" />,
              onClick: async ({ domEvent }: { domEvent: Event }) => {
                domEvent.stopPropagation();
                try {
                  const openedStorageFolder = await window.api.showItemInFolder(item.id, fileTree);
                  if (openedStorageFolder) message.warning(t('message.openedStorageFolder'));
                } catch {
                  message.error(t('message.openFolderError'));
                }
              }
            }
          ]
        : [];

      const commonContextMenu = [
        {
          key: 'rename',
          label: t('operation.rename'),
          icon: <FileEdit className="w-4" />,
          onClick: ({ domEvent }: { domEvent: Event }) => {
            domEvent.stopPropagation();
            context.startRenamingItem();
            setRenamingMenuItemIdToLocal(item.id);
          }
        },
        ...openDirectoryMenu,
        {
          key: 'delete',
          label: t('operation.delete'),
          icon: <Trash2 className="w-4"></Trash2>,
          onClick: ({ domEvent }: { domEvent: Event }) => {
            domEvent.stopPropagation();
            if (deletionInProgress.current) return;
            const ids = selectedKeys.includes(item.id) ? selectedKeys : [item.id];
            setDeleteItems(
              [...new Set(ids)].flatMap((id) =>
                id !== 'root' && fileTree[id] ? [fileTree[id]] : []
              )
            );
          }
        }
      ];

      if (isFolder) {
        return [
          {
            key: 'addexcalidraw',
            label: t('operation.addBoard'),
            icon: <Palette className="w-4" />,
            onClick: async ({ domEvent }: { domEvent: Event }) => {
              domEvent.stopPropagation();
              domEvent.preventDefault();
              addFile('New Board', 'board', tabModel, item.id);
            }
          },
          {
            key: 'addtldraw',
            label: t('operation.addTldraw'),
            icon: <TldrawIcon className="w-4" />,
            onClick: async ({ domEvent }: { domEvent: Event }) => {
              domEvent.stopPropagation();
              domEvent.preventDefault();
              addFile('New Tldraw', 'tldraw', tabModel, item.id);
            }
          },
          {
            key: 'addnote',
            label: t('operation.addNote'),
            icon: <FileType className="w-4" />,
            onClick: async ({ domEvent }: { domEvent: Event }) => {
              domEvent.stopPropagation();
              domEvent.preventDefault();
              addFile('New Note', 'note', tabModel, item.id);
            }
          },
          {
            key: 'addfolder',
            label: t('operation.addFolder'),
            icon: <FolderPlus className="w-4" />,
            onClick: async ({ domEvent }: { domEvent: Event }) => {
              domEvent.stopPropagation();
              addFolder('New Folder', item.id);
            }
          },
          ...commonContextMenu
        ];
      } else {
        return [
          ...commonContextMenu,
          {
            key: 'copy_revezone_link',
            label: t('operation.copyRevezoneLink'),
            icon: <ClipboardCopy className="w-4" />,
            onClick: ({ domEvent }: { domEvent: Event }) => {
              domEvent.stopPropagation();
              navigator.clipboard.writeText(`revezone://${item.id}`);
            }
          }
        ];
      }
    },
    [addFile, addFolder, t]
  );

  const getDeleteFileModal = (tabModel: Model | undefined) => {
    if (!tabModel || !deleteItems.length) return null;

    return (
      <Modal
        title={`${t('confirm.confirmDelete')} ${deleteItems
          .map((item) => item.data.name)
          .join(', ')}?`}
        open
        confirmLoading={deleting}
        closable={!deleting}
        maskClosable={!deleting}
        keyboard={!deleting}
        cancelButtonProps={{ disabled: deleting }}
        onOk={async () => {
          if (deletionInProgress.current) return;
          deletionInProgress.current = true;
          setDeleting(true);
          let completed = 0;
          try {
            for (const item of deleteItems) {
              if (item.isFolder) {
                await deleteFolder(item.data as RevezoneFolder, tabModel);
              } else {
                await deleteFile(item.data as RevezoneFile, tabModel);
              }
              completed += 1;
            }
            setDeleteItems([]);
          } catch (error) {
            console.error('Could not delete the workspace item', error);
            message.error(t('message.deleteFileError', { name: deleteItems[completed].data.name }));
            setDeleteItems(deleteItems.slice(completed));
          } finally {
            deletionInProgress.current = false;
            setDeleting(false);
          }
        }}
        onCancel={() => {
          if (!deletionInProgress.current) setDeleteItems([]);
        }}
      />
    );
  };

  return { getFileTreeContextMenu, getDeleteFileModal };
}
