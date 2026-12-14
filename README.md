# RepoNook

RepoNook 是面向个人开发者的 Git 桌面工作台，将仓库管理、代码审查、提交历史、分支操作和远程同步集中在一个界面中。

**C# 版已暂停开发。** `csharp-avalonia` 分支只包含 C# 实现，Rust 原版在 `main`。界面、操作和文案尚未完成逐项验收。继续开发时请先看[未完成任务](src/TODO.md)，已做的检查和代码对应关系见[迁移对照](src/MIGRATION.md)。

新版桌面端使用 C#、.NET 10、[Avalonia 12](https://github.com/AvaloniaUI/Avalonia) 和 CommunityToolkit.Mvvm。界面使用 AXAML 和编译绑定。Windows x64 发布包通过 Native AOT 编译，可以在没有安装 .NET、Node.js、Rust 或 WebView2 的电脑上运行。

## 安装和启动

准备 Windows x64 和 [Git for Windows](https://git-scm.com/download/win)。RepoNook 从系统 `PATH` 查找 Git，也可以在「文件 → 设置」中指定 Git 可执行文件、默认提交者和外部编辑器。内置终端使用 Windows PowerShell 和随包提供的 ConPTY。需要使用 Git LFS 的仓库还需配置 Git LFS。

- **安装版**运行 `RepoNook_<版本>_x64-setup.exe`。默认按用户安装到 `%LOCALAPPDATA%\Programs\RepoNook Native`，通过开始菜单启动。
- **便携版**完整解压 `RepoNook_<版本>_x64.zip`，运行其中的 `RepoNook.exe`。请保留同目录的 DLL、许可说明以及 `conpty` 和 `libavif` 子目录。
- **从源码运行**需要 .NET 10 SDK 或支持目标框架 `net10.0` 的更新 SDK，以及 .NET 10 运行时。在仓库根目录的 PowerShell 中执行下列命令，首次启动会还原 NuGet 包。

```powershell
.\run.ps1
.\run.ps1 'D:\Projects\My Repo'
```

## 设置与偏好

应用继续使用 `%APPDATA%\app.reponook.desktop\settings.json` 的 Git 和外部编辑器设置。HTTP(S) 凭据按 Git 公共目录和远程地址保存在 Windows 凭据管理器，同一仓库的工作树共享。SSH 继续使用系统密钥或 SSH Agent。

新版界面偏好保存在同目录的 `preferences.json`，与原版 WebView 的本地存储分开。未保存的编辑和撤销快照仅在当前会话中有效。

## 从审查更改到推送

1. **打开仓库。** 在「文件」菜单选择「打开仓库」「克隆仓库」或「初始化仓库」。克隆目标可以是新目录或空目录，打开过的仓库可以从顶部仓库选择器切换。
2. **确认分支。** 在左侧「资源管理器」中单击分支查看其提交历史，双击分支执行签出。有未提交更改时，签出对话框会提示可能冲突的文件，并提供携带、储藏或放弃更改的选项。
3. **审查并暂存。** 在右侧「Git 变更」中单击文件，中央会并排显示差异。点击文件旁的 `+` 可暂存整个文件。单击文件夹可折叠或展开，右键菜单可操作整个文件夹。如果只想提交部分修改，把鼠标移到对应的变更块上，点击「暂存」，再到「暂存的更改」中复核。
4. **提交。** 填写提交信息后点击「提交暂存更改」。**默认暂存区为空且工作区有更改时，按钮会变为「提交全部更改」，范围包含未跟踪文件。** 在提交框的设置中可为当前仓库启用「仅提交暂存区，不自动包含工作区文件」和配置提交模板。普通提交和修改最近一次提交的草稿分别保留在当前会话中。
5. **同步。** 配置远程库后，在顶部工具栏使用「获取」「拉取」或「推送」。拉取采用仅快进模式（`--ff-only`）。推送目标优先采用本仓库上次手动选择的远程库，其次是当前分支上游，最后是列表首项。执行前请核对右上角的目标。

### 暂存大文件

暂存 64 MiB 及以上的文件时，状态栏会显示文件名、大小和已用时间。点击「取消 Git 任务」可停止本批暂存，保留原有暂存内容。对于无需转换的大型二进制文件，RepoNook 会让 Git 流式写入。如果压缩样本节省的空间不足 2%，本次暂存会跳过重复压缩。

Windows 上，单个文件达到 4 GiB 时，部分 Git 版本可能截断文件或无法读回。RepoNook 会在写入前检查 Git LFS 配置，缺少配置时会在「输出」中给出该文件的配置命令。请先确认远程仓库支持所需的单文件大小。多选时按单个文件判断，文件总大小不受此限制。

## 工作台功能

| 入口 | 可以完成的操作 |
| --- | --- |
| 提交历史 | 沿关系图浏览父子提交，或按提交标题、作者和哈希搜索。双击或按 Enter 可查看变更文件，右键可挑拣（cherry-pick）、还原（revert）、重置（reset）或创建标签。 |
| 分支与工作树 | 右键本地分支可重命名、设置上游或合并到当前分支。在「仓库」菜单中，「工作树管理」可创建和打开工作树，「Reflog 恢复」可从选定的记录创建恢复分支。 |
| 储藏与冲突 | 在「Git 变更」中储藏全部或所选文件，之后可应用或弹出储藏。打开「未合并的更改」中的文本文件，可逐块选用当前或传入的内容，也可手动编辑结果。点击「接受合并」会暂存解决后的文件。 |
| 目录与文件 | 从右侧「目录」浏览工作树、编辑文本、预览 Markdown、图片和 PDF。可按文件或目录查看历史，通过逐行批注（Git blame）查看代码来源。点击编辑器行号旁的信息图标查看该行的改动历史。 |
| 远程库与凭据 | 在「仓库 → 远程库与凭据」中分别设置获取和推送地址。HTTP(S) 可沿用 Git 凭据助手，也可按仓库和地址将凭据保存到系统凭据库。SSH 使用系统密钥和 SSH Agent。 |
| 输出与命令行 | 在底部查看 Git 输出、跟踪网络任务进度。使用 `Ctrl+反引号` 打开终端，`Ctrl+Space` 查看候选，`Tab` 补全，`Enter` 执行，`Ctrl+C` 中断。切换仓库保留各自的终端会话。 |

面板可拖动调整大小，主题、布局和快捷键保存在本机。默认使用 `Ctrl+P` 快速打开文件、`Ctrl+S` 保存、`Ctrl+Enter` 提交。在差异视图中，`F8` 和 `Shift+F8` 分别跳到下一处和上一处差异。完整键位可在「帮助 → 自定义快捷键」中查看和修改。

## 审查与恢复

- 单击提交选中，双击或按 Enter 查看详情。历史工具栏「筛选与显示」可在当前范围内组合作者、作者日期、仓库相对路径和搜索词。日期按每条提交记录中的本地日期计算，包含起止两天。
- 使用 `Ctrl+Shift+P` 打开命令面板，`Ctrl+P` 按路径模糊查找未忽略文件。文件与差异标签可以拖动排序，双击固定，右键关闭其他未固定标签。切换标签不会丢弃未保存的编辑。统一差异视图仅供审查，可换行或隐藏纯空白修改。并排视图可编辑、暂存和撤销变更块。点击「隐藏 … 行」可展开未改动的内容。在差异中编辑后按 `Ctrl+S` 保存到工作区，暂存内容保持不变。
- 顶部右侧可分别折叠三个面板，双击分隔线恢复默认尺寸。面板布局、推送目标、分支收藏和提交偏好按仓库记录。可在「文件 → 设置」覆盖当前仓库使用的外部编辑器。
- 撤销文件时可选择「保留快照并撤销（替换上次快照）」。整个应用只在内存中保留最近一次文件快照，支持总计不超过 16 MiB 的现有普通文件，关闭应用即失效。使用「仓库 → 恢复上次撤销快照」恢复。分支、HEAD、暂存区或相关文件已变化时拒绝覆盖。直接撤销和按块撤销不创建快照。
- 冲突块未选择任一方时，结果保留共同祖先内容（可能为空）。接受合并前需确认这些块，可点击「下一处未确认」逐处复查。

## 分支与历史管理

在「仓库 → 分支与历史管理」中，可收藏本地分支、切换最近分支和清理已合入 HEAD 的分支。批量删除逐项检查，遇错停止，已完成的删除不会自动回滚。

- **变基**要求工作区和暂存区干净，目标为其他本地分支。**整理提交**支持对 HEAD 末尾最多 50 个连续、非根、非合并提交进行重排、合入前一项或丢弃。两者均使用 Git 原生 rebase，发生冲突时可从「Git 变更」继续或中止。请在重写已共享的历史前与协作者确认。
- **受保护推送**只允许单一且收发地址一致的远程库和已有的同名分支。核对远程提交并输入分支名后，使用指定提交号的 `--force-with-lease`。预览后远程分支若有新变化，Git 会拒绝覆盖。这不能保护预览时已存在但本地未包含的远程提交。

## 开发与构建

解决方案为 `src/RepoNook.slnx`，使用 `src/Directory.Packages.props` 统一管理包版本。原版命令和新版服务的对应关系见[迁移对照](src/MIGRATION.md)。

| 目录 | 职责 |
| --- | --- |
| `src/RepoNook.Core` | 仓库模型、偏好、提交图、文件树、差异块和合并文本 |
| `src/RepoNook.Git` | 通过系统 Git 执行操作，解析输出，管理私有索引和恢复检查 |
| `src/RepoNook.Platform` | Windows 凭据库、设置存储、PowerShell 补全、PDFium 和 libavif |
| `src/RepoNook.Desktop` | Avalonia 应用、工作台视图模型、AXAML、编辑器和终端 |
| `src/tests` | xUnit 单元与集成测试、Avalonia Headless 交互测试、原生程序和安装包验证 |
| `src/installer` | NSIS 安装与卸载脚本 |

在仓库根目录执行构建和测试。Git 写入测试使用临时仓库。Windows 凭据测试使用临时条目，结束后清理。

```powershell
dotnet build .\src\RepoNook.slnx -c Release
dotnet test .\src\RepoNook.slnx -c Release
```

## 发布 Windows x64 Native AOT

在 Windows 上安装 .NET SDK、Visual Studio 的「使用 C++ 的桌面开发」工作负载、MSVC x64 工具和 Windows SDK。安装包还需要 NSIS 3，可将 `makensis.exe` 加入 `PATH`，或将环境变量 `REPONOOK_NSIS` 指向可执行文件。脚本也会检查标准安装目录和 `.local\NSIS`。

```powershell
.\release.ps1 -DryRun
.\release.ps1
```

脚本调用 `dotnet publish -c Release -r win-x64 -p:PublishAot=true`，检查原生依赖并启动一次发布程序，然后将便携目录、ZIP、NSIS 安装包及包含 SHA-256 的 `release.json` 写入 `artifacts/<版本>/`。使用 `-NoBundle` 可跳过 NSIS，仍生成便携目录和 ZIP。版本格式为 `1.0.0.yyMMddHH`，可用 `-BuildTime '2026-12-10T14:00:00'` 指定时间。同一小时的发布会覆盖同名产物。

完整发布后可以验证便携版、隔离安装与卸载，以及原生 EXE 的历史、编辑、预览、冲突和终端操作。以下命令自动选取最近的完整发布。

```powershell
$release = Get-ChildItem .\artifacts -Directory |
    Where-Object { (Test-Path "$($_.FullName)\release.json") -and (Get-ChildItem -LiteralPath $_.FullName -Filter '*_x64-setup.exe') } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
$exe = Join-Path $release.FullName "RepoNook_$($release.Name)_x64\RepoNook.exe"
.\src\tests\verify-native.ps1 -Executable $exe
.\src\tests\verify-release.ps1 -ReleaseDirectory $release.FullName
```

验证截图和日志保存在 `.local`。安装验证使用独立目录和 `/VERIFY` 参数，跳过开始菜单和卸载注册表写入。
