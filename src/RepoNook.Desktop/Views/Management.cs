using Avalonia.Automation;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private sealed record PlanStep(Revision Commit, string Verb);
    private async Task BranchTools()
    {
        var repo = vm.State;
        var prefs = vm.Layout;
        var git = vm.Client();
        var remote = RemoteBox.SelectedItem as Remote;
        string[] modes = ["本地分支", "变基", "整理提交", "受保护推送"];
        string[] titles = ["清理已合并分支", "变基当前分支", "重写提交历史", "覆盖远程同名分支"];
        int mode = 0, read = 0;
        var merged = new Dictionary<string, string>();
        var selected = new List<string>();
        var plan = new List<PlanStep>();
        var filter = new TextBox { PlaceholderText = "筛选本地分支" };
        AutomationProperties.SetName(filter, "筛选本地分支");
        var typed = Field("");
        Branch? destination = null;
        PushPreview? preview = null;
        bool confirming = false, loading = false;
        var tabsBar = Row();
        var panel = Column();
        var notice = Paragraph("");
        var error = Paragraph("");
        var progress = Label("读取中…");
        var clean = Paragraph("需要干净的工作区和暂存区。");
        var confirmation = Column();
        var cancelButton = new Button();
        var submit = new Button();
        var body = Column(tabsBar, Label($"{repo.Branch} · {repo.Head[..Math.Min(10, repo.Head.Length)]}"),
            notice, error, progress, panel, clean, confirmation, Row(cancelButton, submit));
        var popup = ManagementDialog("分支与历史管理", body, 730);
        bool Stale() => repo.Branch != vm.State.Branch || repo.Head != vm.State.Head;
        bool Blocked() => vm.State.Operation.Length > 0 || tabs.Any(d => d.Dirty) || Stale() || vm.Locked ||
            repo.Head.Length == 0 || repo.Detached;
        int Rank(Branch branch) => prefs.FavoriteBranches.Contains(branch.Name) ? -100 :
            prefs.RecentBranches.IndexOf(branch.Name) is int index && index >= 0 ? index : 100;
        Branch[] Branches() => repo.Branches.Where(b => !b.Remote).OrderBy(Rank).ToArray();

        void Update()
        {
            var changed = Stale();
            notice.IsVisible = changed || tabs.Any(d => d.Dirty);
            notice.Text = changed ? "分支已变化，请重新打开。" : "存在未保存的编辑，请先保存。";
            progress.IsVisible = loading;
            error.IsVisible = !string.IsNullOrEmpty(error.Text);
            clean.IsVisible = mode is 1 or 2 && vm.State.Files.Length > 0;
            tabsBar.IsEnabled = !confirming;
            panel.IsVisible = mode != 0 || !confirming;
            panel.IsEnabled = !confirming;
            cancelButton.Content = confirming ? "返回" : "取消";
            submit.Content = (confirming ? "确定" : "") + titles[mode] + (mode == 0 ? $" ({selected.Count})" : "");
            submit.Classes.Set("primary", !confirming);
            submit.IsEnabled = !Blocked() && !error.IsVisible && !clean.IsVisible && !loading && mode switch
            {
                0 => selected.Count > 0,
                1 => destination != null,
                2 => plan.FirstOrDefault(s => s.Verb != "drop")?.Verb == "pick",
                _ => preview != null && preview.Expected != repo.Head && (!confirming || typed.Text == repo.Branch)
            };
        }

        var list = new ListBox { MinHeight = 165, MaxHeight = 330 };
        void Filter()
        {
            list.ItemsSource = Branches().Where(b => b.Name.Contains(filter.Text ?? "", StringComparison.OrdinalIgnoreCase)).ToArray();
        }
        filter.TextChanging += (_, _) => Filter();
        list.ItemTemplate = RowTemplate<Branch>(branch =>
        {
            var favorite = prefs.FavoriteBranches.Contains(branch.Name);
            var eligible = !branch.Current && !branch.InUse && !favorite && merged.GetValueOrDefault(branch.Name) == branch.Hash;
            var check = Check("", selected.Contains(branch.Name));
            AutomationProperties.SetName(check, "清理 " + branch.Name);
            check.IsEnabled = eligible;
            check.IsCheckedChanged += (_, _) =>
            {
                if (check.IsChecked == true && eligible && !selected.Contains(branch.Name)) selected.Add(branch.Name);
                else selected.Remove(branch.Name);
                Update();
            };
            var star = ActionButton("", async () =>
            {
                if (!prefs.FavoriteBranches.Remove(branch.Name)) prefs.FavoriteBranches.Insert(0, branch.Name);
                selected.Remove(branch.Name);
                Filter();
                Update();
                await SavePreferences();
            }, "star", favorite ? "取消收藏" : "收藏分支");
            star.Classes.Set("selected", favorite);
            var label = Label(branch.Name);
            ToolTip.SetTip(label, branch.Name);
            var status = Label(branch.Current ? "当前" : branch.InUse ? "其他工作树" : eligible ? "已合并" :
                prefs.RecentBranches.Contains(branch.Name) ? "最近使用" : "", 12);
            var checkout = ActionButton("签出", async () =>
            {
                if (Blocked()) return;
                popup.Close();
                await Checkout(branch);
            });
            checkout.IsEnabled = !branch.Current && !branch.InUse && !Blocked();
            return WithAction(Row(check, star, label), Row(status, checkout));
        });

        var steps = Column();
        var scroll = new ScrollViewer { Content = steps, MaxHeight = 290 };
        void DisplayPlan()
        {
            steps.Children.Clear();
            for (var i = 0; i < plan.Count; i++)
            {
                int index = i;
                void Move(int delta)
                {
                    var item = plan[index];
                    plan.RemoveAt(index);
                    plan.Insert(index + delta, item);
                    DisplayPlan();
                }
                var up = ActionButton("", () => { Move(-1); return Task.CompletedTask; }, "arrow-up", "提前");
                var down = ActionButton("", () => { Move(1); return Task.CompletedTask; }, "arrow-down", "推后");
                up.IsEnabled = i > 0;
                down.IsEnabled = i + 1 < plan.Count;
                var step = plan[i];
                var label = Label($"{step.Commit.Abbreviated} · {step.Commit.Subject}");
                ToolTip.SetTip(label, step.Commit.Subject);
                string[] verbs = ["pick", "fixup", "drop"];
                var choice = new ComboBox { ItemsSource = new[] { "保留", "合入前一项", "丢弃" }, SelectedIndex = Array.IndexOf(verbs, step.Verb) };
                AutomationProperties.SetName(choice, "操作 " + step.Commit.Hash);
                choice.SelectionChanged += (_, _) =>
                {
                    if (choice.SelectedIndex < 0 || index >= plan.Count || plan[index].Commit != step.Commit) return;
                    plan[index] = step with { Verb = verbs[choice.SelectedIndex] };
                    Update();
                };
                steps.Children.Add(WithAction(Row(up, down, label), choice));
            }
            Update();
        }

        void HistoryPlan(Revision[] commits)
        {
            if (commits.Length == 0) { panel.Children.Add(Label("没有可整理的连续非合并提交。")); return; }
            var count = new ComboBox
            {
                ItemsSource = commits.Select((c, i) => $"{i + 1} 个提交 · {c.Subject}").ToArray(),
                SelectedIndex = Math.Min(5, commits.Length) - 1
            };
            void Reset()
            {
                plan.Clear();
                plan.AddRange(commits.Take(count.SelectedIndex + 1).Reverse().Select(c => new PlanStep(c, "pick")));
                DisplayPlan();
            }
            count.SelectionChanged += (_, _) => Reset();
            panel.Children.AddRange([Label("从 HEAD 向前"), count, scroll]);
            Reset();
        }

        async Task ChangeMode(int index)
        {
            var request = ++read;
            mode = index;
            for (int i = 0; i < modes.Length; ++i) tabsBar.Children[i].Classes.Set("selected", i == index);
            panel.Children.Clear();
            typed.Clear();
            preview = null;
            loading = true;
            error.Text = "";
            Update();
            try
            {
                switch (mode)
                {
                    case 0:
                        panel.Children.AddRange([filter, list]);
                        var data = await git.Run("for-each-ref", "--merged=HEAD", "--format=%(refname:lstrip=2)%00%(objectname)", "refs/heads/");
                        if (request != read) return;
                        merged = data.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(s => s.Split('\0')).ToDictionary(p => p[0], p => p[1]);
                        Filter();
                        break;
                    case 1:
                        var targets = Branches().Where(b => !b.Current).ToArray();
                        var target = new ComboBox
                        {
                            ItemsSource = targets.Select(b => $"{b.Name} · {b.Hash}").Prepend("选择本地分支").ToArray(),
                            SelectedIndex = destination == null ? 0 : Array.IndexOf(targets, destination) + 1
                        };
                        target.SelectionChanged += (_, _) =>
                        {
                            destination = target.SelectedIndex > 0 ? targets[target.SelectedIndex - 1] : null;
                            Update();
                        };
                        panel.Children.AddRange([Label("变基到"), target]);
                        break;
                    case 2:
                        plan.Clear();
                        var page = await git.History(new(Revision: repo.Head), count: 50);
                        if (request == read) HistoryPlan(page.TakeWhile(c => c.Parents.Length == 1).ToArray());
                        break;
                    default:
                        if (remote == null || remote.PushUrls.Length != 1 || remote.FetchUrls.Length != 1 || remote.Push != remote.Fetch)
                            throw new IOException("仅支持收发地址相同且唯一的远程库。");
                        var rows = await git.RemoteRefs(remote, repo.Branch);
                        if (request != read) return;
                        var tip = rows.FirstOrDefault(b => b.Name == repo.Branch)?.Hash;
                        if (tip == null) throw new IOException("远程没有同名分支，请使用普通推送。");
                        preview = new(repo, remote, tip);
                        panel.Children.Add(Paragraph($"{GitClient.Redact(remote.Push)}\n{remote.Name}/{repo.Branch}：{tip[..12]} → {repo.Head[..12]}"));
                        break;
                }
            }
            catch (Exception ex) { if (request == read) error.Text = GitClient.Redact(ex.Message); }
            finally { if (request == read) { loading = false; Update(); } }
        }

        async Task<string> CleanBranches(GitClient client)
        {
            var done = new List<string>();
            foreach (var name in selected.ToArray())
            {
                try
                {
                    await client.CheckHead(repo);
                    var branch = repo.Branches.Single(b => !b.Remote && b.Name == name);
                    if (branch.Hash != merged.GetValueOrDefault(name) || prefs.FavoriteBranches.Contains(name))
                        throw new IOException("分支已变化，请重新打开。");
                    await client.DeleteLocal(branch, false);
                    done.Add(name);
                    selected.Remove(name);
                }
                catch (Exception e) { throw new IOException($"已删除 {done.Count} 个分支，停止于 {name}\n{e.Message}", e); }
            }
            vm.Log(string.Join('\n', done));
            return titles[0];
        }

        for (int i = 0; i < modes.Length; i++)
        {
            var index = i;
            tabsBar.Children.Add(ActionButton(modes[i], () => mode == index ? Task.CompletedTask : ChangeMode(index)));
        }
        typed.TextChanging += (_, _) => Update();
        cancelButton.Click += (_, _) =>
        {
            if (!confirming) { popup.Close(); return; }
            confirming = false;
            confirmation.Children.Clear();
            Update();
        };
        Bind(submit, async () =>
        {
            Update();
            if (!submit.IsEnabled) return;
            if (!confirming)
            {
                confirming = true;
                confirmation.Children.Add(Paragraph(mode switch
                {
                    0 => "将删除以下本地分支：" + string.Join('、', selected),
                    3 => $"可能覆盖他人提交。输入分支名 {repo.Branch} 确认",
                    _ => "可能重写已共享的提交。若发生冲突，可在 Git 变更中继续或中止变基。"
                }));
                if (mode == 3) confirmation.Children.Add(typed);
                Update();
                return;
            }
            try
            {
                await vm.Modify(titles[mode], g => mode switch
                {
                    0 => CleanBranches(g),
                    1 => g.Rebase(repo, destination!),
                    2 => g.Reorder(repo, string.Join('\n', plan.Select(s => $"{s.Verb} {s.Commit.Hash}"))),
                    _ => g.PushWithLease(preview!, typed.Text ?? "")
                });
                popup.Close();
            }
            finally
            {
                confirming = false;
                confirmation.Children.Clear();
                Update();
            }
        });
        popup.Opened += async (_, _) => await Guard(() => ChangeMode(0));
        await popup.ShowDialog(this);
        ++read;
    }
}
