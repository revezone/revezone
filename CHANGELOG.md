## 1.0.0-alpha.20

### Markdown 笔记 / Markdown notes

- 「清爽写作」采用更紧凑的 15px 正文、较轻的标题字重和更清晰的段落间距。浅色、深色下的引用、代码块和表格与正文配色一致，打开 AI 侧栏后正文可随窗口宽度换行。
- Clean Writing uses a more compact 15px body, lighter headings, and clearer spacing. Quotes, code blocks, and tables follow the light and dark palettes, and prose reflows when the AI sidebar opens.
- 移除独立的标题输入框。现在可以用正文里的 `# 标题` 写一级标题，也可以在文件侧栏重命名笔记。
- Write the note heading directly in the body with `# Heading`. Rename the file in the sidebar.

### 升级与历史版本 / Upgrade and version history

- 首次打开旧笔记时，原有的独立标题会移到正文开头，成为 Markdown 一级标题。开篇已有完全相同的一级标题时，保留原有标题及其格式；标题不同时，两段文字均保留。
- On first open, the former separate title moves to the start of the body as an H1. An identical opening H1 keeps its formatting and is used once. Distinct titles are both preserved.
- 旧版检查点仍可预览和恢复。Markdown 导出直接使用正文中的标题。
- Older checkpoints remain available to preview and restore. Markdown export uses the headings in the note body.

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
