# RepoNook 迁移对照

本分支单独保存 C# 实现。Rust 原版的对照基线是 `main` 上的 `5b672fa`。开发已暂停，尚未完成交互、界面、文案和异常处理的逐项验收。继续开发时请先看[未完成任务](TODO.md)。

在根目录执行 `dotnet test src/RepoNook.slnx -c Release` 可运行 xUnit 测试。原生程序和安装包另用文末的脚本验证。真实仓库的切换验证使用只读操作，提交、暂存、撤销等操作仅在临时仓库中测试。

## 组件核对记录

| 对照源码 | 新版检查 | 仍需核对 |
| --- | --- | --- |
| RepositorySelector.tsx、Welcome.tsx、App.tsx | 同一窗口连续切换两个仓库，检查历史、分支、变更、目录和草稿。覆盖搜索、置顶、移除、无效路径、过期请求、打开失败、损坏的设置和部分无效的偏好字段。使用隔离配置重启窗口，检查上次仓库和项目模板恢复 | 原生文件夹选择器和多显示器 |
| MainMenu.tsx、QuickPicker.tsx、SettingsDialog.tsx、ShortcutsDialog.tsx、WindowControls.tsx | 菜单顺序、命令筛选、选择回绕、100 项文件上限、快捷键冲突、设置失败后保留输入。克隆和新建分支出错后重试，初始化保留原文件 | 原生窗口缩放、系统文件选择器、全部快捷键组合 |
| Directory.tsx、FileTree.tsx、CollapsibleSection.tsx、git/explorer.rs | 忽略规则、仓库边界、查找、展开和折叠、重复滚动、键盘与右键操作 | 深层目录缓存、权限变化和超长路径 |
| Changes.tsx、CommitForm.tsx、ConfirmationDialog.tsx | 暂存、取消暂存、全选、撤销、快照恢复和文件占用后的重试。标题和正文、模板、草稿隔离、修改最近提交、仅暂存和全部提交 | 取消和全部组合选择 |
| History.tsx、HistoryOptions.tsx、CommitChanges.tsx、lib/display.ts | 提交图、历史筛选、分页保留、选中项、外部签出、删除历史范围后的提示、并发刷新、搜索变更行和文件版本比较 | 列宽、复杂合并图与原版视觉对比 |
| GitActions.tsx、BranchTree.tsx、RemoteBranches.tsx、CheckoutDialog.tsx、ContextMenu.tsx | 分支浏览与 Git 操作、提取、签出、重命名、合入、删除、远程地址和受保护推送 | 多远程分支、各类操作中断及所有右键禁用条件 |
| EditorTabs.tsx、EditorViews.tsx、ExitGuard.tsx、Dialog.tsx、ErrorToasts.tsx | 未保存切仓提示、取消退出、保存并关闭、固定后重开、切回草稿、标签拖动、批量关闭时保留固定标签和选中位置、比较标签顺序与关闭 | 同时存在多个草稿和运行中命令时退出 |
| DocumentViewer.tsx、FileEditor.tsx、TextSearchBar.tsx、LineHistory.tsx | 中文查找、混合换行、二进制提示、重新载入同一标签、失败保留旧内容、未提交行的批注文案、历史文件大小和编码、行来源日期、分页、跟随重命名、同一储藏中已跟踪和新文件的来源及跳转 | 极长行、复杂多文件比较和输入法 |
| MarkdownPreview.tsx、ImagePreview.tsx、PdfPreview.tsx | Markdown 同标签切换、GitHub 风格表格、内嵌 AVIF、PDF、PNG、ICO、GIF 和 WebP。验证两帧 GIF 和 WebP 的播放与隐藏暂停、小图不放大、预览按 20 MiB 限制、刷新失败保留旧图 | Markdown 内嵌 SVG、复杂排版、动态 AVIF 和加密 PDF |
| DiffViewer.tsx、DiffEditor.tsx、DiffHorizontalScrollbars.tsx、UnifiedDiff.tsx | 双栏与统一视图、忽略空白、折叠和查找、鼠标悬停暂存第二块、读取失败禁止修改旧差异、限制 8 MiB 和 60000 行、编辑暂存版本仅写工作区 | 语法高亮、双侧滚动、复杂改名与混合二进制差异 |
| ConflictEditor.tsx、lib/conflict-blocks.ts、git/conflicts.rs | 三方合并、重复行、部分手工修改、旧版本二次确认、删除和修改冲突、自定义标记宽度、CRLF 和末尾换行 | 特殊权限、极端重复行和多处手工修改后的组合操作 |
| WorkbenchPanel.tsx、TerminalPane.tsx、CommandInput.tsx、Splitter.tsx | 真实 PowerShell 与 ConPTY、两会话切换、切换目录、候选回绕和填入、清空输出确认、方向键调节和双击复位、缩小窗口保留布局 | 长时间运行和中断、交互式程序、输入法和终端编码 |
| RepositoryManagement.tsx、TagList.tsx、BranchTools.tsx、RemoteManager.tsx | 在临时仓库测试 Reflog 恢复、工作树创建与移除、标签筛选与管理、收藏、整理提交、远程地址和临时凭据 | 企业代理、真实上游授权、受保护分支拒绝推送 |

## 后端命令索引

此表只帮助定位实现，不能据此判断功能等价。对照基线为 Git 提交 `5b672fa` 中 `src/src-tauri/src/lib.rs` 注册的 63 个命令。下表用于从原来的功能定位到对应的 C# 代码，项目目录省略 `RepoNook.` 前缀。一个原命令可以对应多个方法。界面由 Avalonia 控件和视图模型直接调用服务，已取消前后端 IPC。

| 功能 | 主要实现 | 原命令 |
| --- | --- | --- |
| 设置和外部程序 | `Platform/Storage/SettingsStore.cs`、`Desktop/Views/Menus.cs`、`Documents.cs` | `get_settings`、`save_settings`、`open_external_editor`、`detect_git` |
| 仓库状态、初始化和克隆 | `Git/Services/Repository.cs`、`Operations/Network.cs`、`Desktop/Views/RepositoryForms.cs`、`MainWindow.axaml.cs` | `get_repository`、`get_changed_files`、`init_repository`、`clone_repository` |
| 历史、图和检索 | `Git/Services/Repository.cs`、`Core/Models/Graph.cs`、`Desktop/Views/History.cs` | `get_history`、`get_outgoing_commits`、`get_tags`、`merged_branches`、`search_history`、`get_file_history`、`get_commit_files`、`get_related_commits`、`current_branch_contains_commit` |
| 目录、内容和预览 | `Git/Services/DirectoryBrowser.cs`、`Files.cs`、`Desktop/Views/DirectoryView.cs`、`Documents.cs`、`Previews.cs`、`MarkdownPreview.cs` | `get_directory`、`get_directory_children`、`search_directory`、`read_file`、`save_worktree_file`、`read_file_preview` |
| 逐行批注与回溯 | `Git/Services/LineHistory.cs`、`Desktop/Views/Annotations.cs` | `get_blame`、`get_line_annotations`、`get_line_history` |
| 变更、比较和按块操作 | `Git/Services/Files.cs`、`Comparisons.cs`、`Core/Models/DiffLines.cs`、`Desktop/Views/Diffs.cs`、`DiffFolding.cs` | `get_diff`、`apply_diff_hunk`、`compare_commits`、`get_stash_diff` |
| 冲突处理 | `Git/Services/Conflicts.cs`、`Core/Models/MergeText.cs`、`LineAlignment.cs`、`Desktop/Views/Conflicts.cs` | `get_conflict`、`save_conflict`、`stage_conflict` |
| 忽略、撤销与恢复 | `Git/Services/Ignore.cs`、`Files.cs`、`Desktop/Views/Changes.cs` | `preview_ignore`、`ignore_item`、`preview_discard`、`discard_files`、`recover_discard` |
| 暂存与提交 | `Git/Operations/Staging.cs`、`Desktop/Views/ChangeTree.cs`、`CommitForm.cs` | `stage_files`、`commit_changes` |
| 分支、标签和工作树 | `Git/Operations/Branches.cs`、`Git/Services/Management.cs`、`Desktop/Views/Branches.cs`、`Management.cs`、`RepositoryManagement.cs`、`TagList.cs` | `branch_operation`、`preview_branch_deletion`、`checkout_branch`、`create_tracking_branch`、`get_worktrees`、`get_reflog` |
| 任务与历史改写 | `Git/Commands/GitProcess.cs`、`Git/Operations/HistoryEdit.cs`、`Stash.cs`、`Desktop/ViewModels/WorkbenchViewModel.cs` | `git_operation`、`git_task_operation`、`cancel_git_task` |
| 远程库与分支同步 | `Git/Operations/Network.cs`、`BranchSync.cs`、`Remotes.cs`、`Desktop/Views/RemoteManager.cs`、`Explorer.cs` | `sync_repository`、`save_remote`、`remove_remote`、`get_remote_branches`、`fetch_remote_branch` |
| 凭据与身份验证 | `Platform/Credentials/WindowsVault.cs`、`Desktop/Views/RemoteManager.cs`、`Desktop/Program.cs` | `get_remote_credential`、`save_remote_credential`、`remove_remote_credential` |
| 多会话终端与补全 | `Platform/Terminal/Shell.cs`、`Completion.cs`、`Desktop/Views/Terminals.cs` | `start_terminal`、`write_terminal`、`resize_terminal`、`close_terminal`、`terminal_paths`、`terminal_completions` |

## 新旧版本的差异

- Windows x64 使用 .NET Native AOT。图形、字体、PDF 和终端依赖随程序分发的原生库。AVIF 解码使用一同分发的 libavif 命令行工具，授权文件在 `libavif/LICENSE.libavif`。当前包只为 Windows x64 构建和验证。
- 原先由 WebView 存储的偏好改为 JSON。应用不直接读取 WebView 数据库。旧版 `settings.json`、Git 的 `reponook.remoteOrder` 和 Windows 凭据库仍可使用。
- 编辑器、差异查看器、Markdown 预览、PDF 阅读器和终端使用原生控件。行历史从编辑器行号旁的信息图标进入。展开远程分支后，可用「重新查询远程分支」刷新。终端的命令历史仅保留在当前会话。Markdown 内嵌 SVG 当前仅展示替代文字，动态 AVIF 当前只解码首帧。
- 所有 Git 写入都由用户操作触发。内存中的撤销快照和未保存草稿不会随升级迁移。

## 验证范围

2026-12-14 的 Windows x64 Native AOT 包 `1.0.0.26121417` 已完成以下检查。

| 检查 | 结果 |
| --- | --- |
| 新版 Release 测试 | Core 19 项、Git 49 项、Desktop 38 项，共 106 项通过 |
| 原生程序 | 同窗切仓、交互式变基和 19 个界面场景通过 |
| 安装包与便携包 | 清单哈希、解压启动、隔离安装、AVIF 加载、逐文件校验和卸载通过 |
| 两个实际仓库 | 分别用 `run.ps1` 和发布程序往返两轮，检查分支、HEAD、历史、变更、目录和长列表。未复现空白或空引用异常，前后两个仓库的索引文件及本机配置文件的 SHA-256 一致 |

这些检查仅覆盖下列路径，仍需逐项复核上表中列出的差异。

1. `tests/RepoNook.Core.Tests` 检查偏好兼容、凭据作用域、独立 AskPass 进程、PowerShell 补全、路径转义、差异折叠、换行恢复和冲突区间。
2. `tests/RepoNook.Git.Tests` 在临时仓库和本地远程库中运行实际 Git 命令，覆盖历史分页、跨重命名比较、索引事务、暂存、提交、冲突、储藏、回滚、快进、锁冲突和受保护推送。
3. `tests/RepoNook.Desktop.Tests` 使用 Avalonia Headless 操作窗口、面板、管理对话框、变更列表、历史和编辑器。测试使用真实 Git 仓库，核对操作后的索引与磁盘内容。
4. `tests/verify-native.ps1` 运行指定的发布程序，在临时仓库中完成交互式变基，检查同窗两仓库往返、长列表滚动、两种主题、目录、提交详情、行历史、差异、文本、Markdown、图片、PDF、终端、储藏和合并冲突。切仓场景从第一个仓库开始，在同一窗口往返两轮，每次切换「Git 变更」和「目录」并点击目录行展开与折叠，最后检查列表头部、中间和末尾的行。截图及进程日志保留在 `.local`。
5. `tests/verify-release.ps1` 核对清单和文件哈希，解压便携包，使用隔离目录安装并启动，逐文件比较后执行卸载。两个版本分别打开 AVIF 样本，卸载后检查解码器已移除。安装器的 `/VERIFY` 模式跳过开始菜单和卸载注册表写入。

窗口切换检查使用 `--smoke-test`，不会保存用户配置。正常启动的配置恢复另由 `NormalStartupRestoresRepositoriesAndSwitchesAcrossWindowRestarts` 使用独立目录验证。两者均不需要改写业务仓库。

命令对照记录功能去向。新版测试按场景重新编写，覆盖范围和旧版测试不同。菜单、弹窗、提示和输出日志需按操作路径核对，仍有 Git 失败信息和进度文案未逐条比对。远程写入测试使用本地仓库，凭据测试使用临时条目。真实托管服务的 OAuth、企业代理和 SSH Agent 需在对应环境中另行验证。
