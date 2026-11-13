## 1.0.0-alpha.19

### 新功能 / What's new

- 桌面端改用 BlockNote 编辑笔记，新增可选的 AI 辅助编辑和本地版本历史，并刷新侧栏、标签页和外观设置。
- The desktop app now uses BlockNote for notes, adds optional AI-assisted editing and local version history, and refreshes the sidebar, tabs, and appearance settings.

### 白板 / Whiteboards

- Excalidraw 升级到 0.18.1，继续支持旧白板和桌面自定义字体。tldraw 改用 MIT 版 1.29.2，桌面端无需 SDK 密钥。
- Excalidraw is now on 0.18.1 and continues to support existing boards and desktop custom fonts. tldraw uses the MIT-licensed 1.29.2 editor and requires no SDK key.
- 兼容的新版 `.tldr` 可以打开，部分颜色和填充会有差异。编辑转换后的白板时，工作区文件会保留原快照。遇到旧编辑器无法表达的形状或富文本时，应用会提示并保留原件。
- Compatible newer `.tldr` files can be opened. Some colors and fills may look different. The workspace file keeps the original snapshot when a converted board is edited. Boards with unsupported shapes or rich text are left intact and show a message.

### 修复 / Fixes

- 切换本地存储目录时保留工作区和白板，遇到目标文件冲突会提示。从空白配置选择旧目录后，可导入白板副本并从侧栏打开，源文件保留。 / Keep the workspace when switching storage folders, report destination conflicts, and import copies from an existing folder into a fresh workspace. [#108](https://github.com/revezone/revezone/issues/108)
- 升级时保留旧工作区索引，并修复同时创建白板时部分条目可能从侧栏消失的问题。 / Preserve the legacy workspace index on upgrade and fix a race that could leave newly created boards missing from the sidebar. [#113](https://github.com/revezone/revezone/issues/113)
- 修复侧栏三点菜单和右键菜单的删除操作，并在本地删除失败时保留列表条目。 / Fix sidebar deletion from the overflow and context menus and keep entries visible when local deletion fails. [#119](https://github.com/revezone/revezone/issues/119)
- 点击笔记「外观」选项的文字即可切换排版和配色。 / Apply note layout and color when clicking an option's label.
- 修复侧栏「打开所在文件夹」；后台 tldraw 白板也不再拦截侧栏重命名的回车键。 / Fix opening a file's containing folder and keep background tldraw tabs from intercepting Enter during sidebar renaming.

## 1.0.0-alpha.18
### Features
* Add tldraw board instance state persistence ability
### Bugfix
* Fix excalidraw file size not change problem while deleting images from an excalidraw board


## 1.0.0-alpha.17
### Bugfix
* Fix deleting problem while click verticle more icon or context menu

## 1.0.0-alpha.16
### Features
* Add batch delete feature by context menu
* Optimize showing item in folder features in custom storage path
### Bugfix
* Fix the deleting problem of tldraw in indexeddb

## 1.0.0-alpha.15
### Bugfix
* [Fix deep linking of revezone protocol](https://github.com/revezone/revezone/issues/17)
* Add debounce saving to Tldraw whiteboard

## 1.0.0-alpha.14
### Features
* Support tldraw whiteboard
* Support local files storage for Excalidraw whiteboard and Tldraw whiteboard
* Support local files storage path customization
* Support local files import
* Support files association with .excalidraw/.tldraw files
* Support revezone:// protocol to enable open revezone files in other apps
* Support open .excalidraw/.tldraw files by double click
* Optimize Revezone layout, add a left bar to replace left top bar and bottom bar 
