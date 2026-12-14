namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private readonly Dictionary<string, HashSet<string>> groupSelection = [];
    private readonly Dictionary<string, Action> refreshSelections = [];
    private string selectionRoot = "";

    private void BuildChanges()
    {
        var repo = vm.State;
        FileCount.Text = repo.Files.Length.ToString();
        if (commitHead != repo.Head || commitBranch != repo.Branch) RestoreDraft();
        UpdateCommitForm();
        BuildOperation(repo);
        ChangeGroups.Children.Clear();
        ChangeGroups.RowDefinitions.Clear();
        refreshSelections.Clear();
        if (selectionRoot != repo.Path) groupSelection.Clear();
        selectionRoot = repo.Path;
        var unmerged = repo.Files.Where(f => f.Conflict).ToArray();
        if (unmerged.Length != 0) ChangeGroup("unmerged", "未合并的更改", unmerged);
        ChangeGroup("working", "更改", repo.Files.Where(f => f.Unstaged).ToArray());
        ChangeGroup("staged", "暂存的更改", repo.Files.Where(f => f.Staged).ToArray());
        BuildStashes();
        if (repo.Files.Length == 0)
        {
            var clean = Column(new Icon { Glyph = "check", HorizontalAlignment = HorizontalAlignment.Center },
                Label("工作区干净"), Label("没有待提交的更改", 12));
            foreach (var item in clean.Children) item.HorizontalAlignment = HorizontalAlignment.Center;
            clean.Margin = new(15, 32);
            clean.VerticalAlignment = VerticalAlignment.Top;
            Grid.SetRow(clean, ChangeGroups.RowDefinitions.Count);
            ChangeGroups.RowDefinitions.Add(new RowDefinition());
            ChangeGroups.Children.Add(clean);
        }
        else
        {
            ChangeGroups.RowDefinitions.Add(new RowDefinition(.001, GridUnitType.Star));
        }
    }

    private void BuildOperation(Repository repo)
    {
        Operations.Children.Clear();
        Operations.IsVisible = repo.Operation.Length > 0;
        if (!Operations.IsVisible) return;
        var conflict = repo.Files.Any(f => f.Conflict);
        var empty = repo.Operation == "cherry-pick" && repo.Files.All(f => f.Untracked);
        Operations.Children.Add(Label("正在进行 " + repo.Operation));
        Operations.Children.Add(new TextBlock { TextWrapping = TextWrapping.Wrap, Text = conflict ?
            "打开未合并的文件，接受合并后继续。" : empty ? "当前挑拣没有待提交的更改。" : "可继续完成或中止当前操作。" });
        var next = ActionButton(empty ? "跳过空提交" : "继续操作", async () =>
        {
            if (empty && !await Confirm("跳过空 Cherry-pick", "当前挑拣未产生待提交的更改。跳过这个提交？", "确定跳过")) return;
            await vm.Modify(empty ? "跳过空 Cherry-pick" : "继续 Git 操作", async g =>
            {
                await g.CheckHead(repo);
                return await g.Run(repo.Operation, empty ? "--skip" : "--continue");
            });
        });
        next.IsEnabled = !conflict;
        Operations.Children.Add(Row(next, ActionButton("中止操作", async () =>
        {
            if (!await Confirm("中止 Git 操作", $"中止当前 {repo.Operation} 操作，Git 将恢复操作前状态，冲突解决过程中所做的更改可能丢失。", "确定中止")) return;
            await vm.Modify("中止 Git 操作", async g => { await g.CheckHead(repo); return await g.Run(repo.Operation, "--abort"); });
        })));
    }

    private bool CanStash => vm.State.Head.Length > 0 && vm.State.Operation == "" && !vm.State.Files.Any(f => f.Conflict);

    private void BuildStashes()
    {
        var repo = vm.State;
        var key = "stashes:" + repo.Path;
        var body = new StackPanel();
        if (repo.Stashes.Length != 0)
        {
            var folder = Label("当前仓库：" + repo.Name, 12);
            folder.Margin = new Thickness(12, 5);
            ToolTip.SetTip(folder, repo.Path);
            body.Children.Add(folder);
        }
        foreach (var entry in repo.Stashes)
        {
            Task Inspect() => InspectStash(entry);
            var button = ActionButton("", Inspect, tip: entry.Description + "\n右键应用、弹出或删除");
            var name = Label(entry.Description);
            var reference = Label(entry.Name);
            reference.Classes.Add("muted");
            Grid.SetColumn(name, 1);
            Grid.SetColumn(reference, 2);
            button.Content = new Grid { ColumnDefinitions = new("21,*,Auto"), Children =
                { new Icon { Glyph = "folder-git-2", VerticalAlignment = VerticalAlignment.Center }, name, reference } };
            button.HorizontalContentAlignment = button.HorizontalAlignment = HorizontalAlignment.Stretch;
            Avalonia.Automation.AutomationProperties.SetName(button, entry.Description + " " + entry.Name);
            async Task Act(string verb, string option, string message)
            {
                if (await Confirm(verb + "储藏", message, "确定" + verb))
                    await vm.Modify(verb + "储藏", g => g.ChangeStash(entry, option));
            }
            var description = entry.Name + "：" + entry.Description;
            button.ContextMenu = new ContextMenu { ItemsSource = new Control[] {
                Item("查看储藏详情", Inspect),
                Item("应用储藏", () => Act("应用", "apply", $"应用 {description}，恢复暂存状态并保留储藏。发生冲突时储藏也会保留。"), repo.Operation == ""),
                Item("弹出储藏", () => Act("弹出", "pop", $"应用 {description}，成功后删除该储藏。发生冲突时保留储藏。"), repo.Operation == ""),
                new Separator(),
                Item("删除储藏", () => Act("删除", "drop", $"删除 {description}\n此操作不会将储藏内容应用到工作区。"))
            }};
            body.Children.Add(button);
        }
        var create = ActionButton("", () => StashChanges(null), "plus", "储藏更改");
        create.IsEnabled = CanStash && repo.Files.Length > 0;
        AddSection(key, "储藏", repo.Stashes.Length, new ScrollViewer { Content = body, MaxHeight = 155 }, create);
    }

    private async Task StageFiles(Change[] files, bool unstage)
    {
        if (files.Length == 0 || vm.Locked) return;
        if (!unstage && tabs.FirstOrDefault(t => t.Dirty && files.Any(f => t.Id == "冲突 · " + f.Path)) is { } conflict)
        { SelectDocument(conflict); return; }
        var names = files.SelectMany(f => (unstage ? f.Index : f.Worktree) == 'R' && f.Original != null
            ? new[] { f.Path, f.Original } : [f.Path]);
        var label = unstage ? "取消暂存" : "暂存文件";
        await vm.Modify(label, g => g.Stage(names, unstage), label);
        await RefreshDocument();
    }

    private async Task StashChanges(Change[]? files)
    {
        if (!vm.Open || !CanStash || vm.Locked) return;
        var message = Field("");
        var untracked = Check("包含未跟踪文件", true);
        var description = new TextBlock { TextWrapping = TextWrapping.Wrap, Text = files == null ?
            "保存暂存区和工作区的更改并清理已保存内容。忽略的文件不会加入储藏。" : string.Join("\n", files.Select(f => f.Path)) };
        var title = files == null ? "储藏更改" : "储藏所选文件";
        if (!await Dialog(title, Column(description, Label("储藏说明（可选）"), message, untracked), "确定储藏")) return;
        await vm.Modify(title, g => g.Stash(message.Text ?? "", files?.Select(f => f.Path), untracked.IsChecked == true));
    }

    private async Task Discard(Change[] files)
    {
        if (files.Length == 0 || vm.Locked) return;
        var workspace = vm.WorkspaceId;
        var preview = await vm.Query("检查待撤销文件", "已检查待撤销文件，请确认", g => g.PreviewDiscard(files));
        if (vm.WorkspaceId != workspace) return;
        bool backup = false;
        var keep = new Button { Content = "保留快照并撤销（替换上次快照）", Classes = { "primary" } };
        keep.Click += (_, _) => { backup = true; (TopLevel.GetTopLevel(keep) as Window)?.Close(true); };
        var description = new TextBlock { TextWrapping = TextWrapping.Wrap, Text =
            $"将撤销 {files.Length} 个文件的未暂存更改。已跟踪文件恢复到暂存区版本，已暂存内容保留；未跟踪文件将从磁盘删除。直接撤销无法恢复。快照仅限本次会话、总计 16 MiB 内的普通文件。" };
        var details = new TextBlock { TextWrapping = TextWrapping.Wrap, Text = string.Join("\n",
            files.Select(f => f.Path + (f.Untracked ? "（删除未跟踪文件）" : ""))) };
        if (!await Dialog("撤销所选更改", Column(description, keep, details), "确定撤销")) return;
        await vm.Modify(backup ? "保留快照并撤销" : "撤销所选更改", async g =>
        {
            var result = await g.Discard(preview, backup);
            if (result != null) vm.Snapshot = result;
            return backup ? "已保留本次撤销前的文件快照，关闭应用或创建下一份快照后失效。" : "";
        }, $"已撤销 {files.Length} 个文件的未暂存更改");
        await RefreshDocument();
    }
    private async Task Recover()
    {
        var recovery = vm.Snapshot ?? throw new IOException("当前仓库没有可用快照");
        RequireSaved(recovery.Files.Keys);
        if (!await Confirm("恢复上次撤销快照", "将文件恢复到撤销前的状态。暂存区保持不变。\n" + string.Join("\n", recovery.Files.Keys), "确定恢复")) return;
        await vm.Modify("恢复撤销前的文件", async g =>
        {
            await g.Recover(recovery);
            vm.Snapshot = null;
            return "已恢复撤销前的文件";
        });
    }
}
