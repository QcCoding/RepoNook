using System.Text;
using Avalonia.Automation;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private readonly Dictionary<string, string> drafts = [];
    private readonly Dictionary<string, List<string>> commitHistory = [];
    private string commitMessage = "", commitHead = "", commitBranch = "";
    private bool separateMessage, updatingForm;
    private bool Amending => Amend.IsChecked == true;
    private string DraftKey => Amending ? vm.Root + "\0" + vm.State.Head : vm.Root;

    private void SetupChanges()
    {
        Bind(CommitButton, Submit);
        Bind(CommitOptions, CommitPreferences);
        SeparateMessage.Click += (_, _) =>
        {
            separateMessage = !separateMessage;
            ShowMessage(commitMessage);
        };
        InsertTemplate.Click += (_, _) =>
        {
            if (vm.Locked || !vm.Open || vm.Layout.Template.Length == 0) return;
            ShowMessage((commitMessage.Length != 0 ? commitMessage + "\n\n" : "") + vm.Layout.Template, true);
        };
        RecentMessages.SelectionChanged += (_, _) =>
        {
            if (updatingForm || !vm.Open || vm.Locked || commitMessage != "" || RecentMessages.SelectedIndex < 0) return;
            ShowMessage(commitHistory[vm.Root][RecentMessages.SelectedIndex], true);
            RecentMessages.SelectedIndex = -1;
        };
        void Edited(object? sender, TextChangingEventArgs e)
        {
            if (updatingForm || !vm.Open) return;
            var body = (Message.Text ?? "").ReplaceLineEndings("\n");
            commitMessage = separateMessage ? (Subject.Text ?? "") + (body == "" ? "" : "\n\n" + body) : body;
            drafts[DraftKey] = commitMessage;
            UpdateCommitForm();
        }
        Message.TextChanging += Edited;
        Subject.TextChanging += Edited;
        Amend.IsCheckedChanged += (_, _) =>
        {
            if (!updatingForm && vm.Open)
                ShowMessage(drafts.GetValueOrDefault(DraftKey, Amending ? vm.State.HeadMessage : ""));
        };
        vm.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName is nameof(vm.Locked) or nameof(vm.Status) or nameof(vm.Busy))
                UpdateCommitForm();
        };
        ChangesPage.SizeChanged += (_, _) =>
        {
            CommitArea.MaxHeight = Math.Max(125, ChangesPage.Bounds.Height * .54);
        };
    }

    private async Task CommitPreferences()
    {
        if (!vm.Open || vm.Locked) return;
        var staged = Check("仅提交暂存区，不自动包含工作区文件", vm.Layout.StagedOnly);
        var template = Field(vm.Layout.Template, true);
        template.MaxLength = 4000;
        template.Height = 135;
        if (!await Dialog("仓库提交偏好", Column(staged, Label("提交模板"), template), "保存")) return;
        vm.Layout.StagedOnly = staged.IsChecked == true;
        vm.Layout.Template = (template.Text ?? "").ReplaceLineEndings("\n");
        UpdateCommitForm();
        await SavePreferences();
    }

    private void ShowMessage(string message, bool remember = false)
    {
        updatingForm = true;
        try
        {
            commitMessage = message.ReplaceLineEndings("\n");
            if (remember) drafts[DraftKey] = commitMessage;
            int split = commitMessage.IndexOf('\n');
            Subject.Text = split < 0 ? commitMessage : commitMessage[..split];
            var body = split < 0 ? "" : commitMessage[(split + 1)..];
            if (body.StartsWith('\n')) body = body[1..];
            Subject.IsVisible = separateMessage;
            Message.Text = separateMessage ? body : commitMessage;
            Message.PlaceholderText = separateMessage ? "正文（可选）" : "输入提交信息…";
            AutomationProperties.SetName(Message, separateMessage ? "提交正文" : "提交信息");
            ToolTip.SetTip(SeparateMessage, separateMessage ? "合并编辑" : "分开编辑标题与正文");
            SeparateMessage.Classes.Set("selected", separateMessage);
        }
        finally { updatingForm = false; }
        UpdateCommitForm();
    }

    private void RestoreDraft(bool resetLayout = false)
    {
        commitHead = vm.State.Head;
        commitBranch = vm.State.Branch;
        if (resetLayout) separateMessage = false;
        updatingForm = true;
        try
        {
            Amend.IsChecked = false;
            var recent = commitHistory.GetValueOrDefault(vm.Root);
            RecentMessages.ItemsSource = recent?.Select(m => m.Split('\n')[0]).ToArray();
            RecentMessages.IsVisible = recent?.Count > 0;
            RecentMessages.SelectedIndex = -1;
        }
        finally { updatingForm = false; }
        ShowMessage(drafts.GetValueOrDefault(vm.Root, ""));
    }

    private bool CanSubmit => vm.CanManage && !string.IsNullOrWhiteSpace(commitMessage)
        && vm.State.Operation == "" && !vm.State.Files.Any(f => f.Conflict)
        && (vm.State.Files.Any(f => f.Staged) || vm.All || Amending);

    private void UpdateCommitForm()
    {
        bool editable = vm.CanManage;
        var limit = commitMessage.Split('\n')[0].EnumerateRunes().Count();
        SubjectLength.Text = $"{limit} / 72";
        SubjectLength.Classes.Set("muted", limit <= 72);
        if (limit > 72) SubjectLength.Foreground = Brush.Parse("#ce9e50");
        else SubjectLength.ClearValue(TextBlock.ForegroundProperty);
        var staged = vm.Open && vm.State.Files.Any(f => f.Staged);
        bool only = vm.Open && vm.Layout.StagedOnly;
        Message.IsEnabled = Subject.IsEnabled = CommitOptions.IsEnabled = editable;
        RecentMessages.IsEnabled = editable && commitMessage == "";
        InsertTemplate.IsEnabled = editable && vm.Layout.Template.Length > 0;
        Amend.IsEnabled = editable && vm.State.Head.Length > 0 && vm.State.Operation == "";
        AmendHint.IsVisible = Amending;
        CommitScope.IsVisible = vm.All || (!staged && only && !Amending);
        CommitScope.Text = vm.All ? "将提交全部更改，包含未跟踪文件。" : "仅提交暂存区，请先暂存文件。";
        SubmitLabel.Text = vm.Busy ? vm.Status : Amending ? "修改最近提交" : staged || only ? "提交暂存更改" : "提交全部更改";
        CommitButton.IsEnabled = CanSubmit;
    }

    private async Task Submit()
    {
        if (!CanSubmit) return;
        var state = vm.State;
        var scope = state.Files.Where(f => vm.All ? f.Unstaged : f.Staged).Select(f => f.Path).ToHashSet();
        var dirty = tabs.Where(t => t.Dirty && t.Path != null && scope.Contains(t.Path)).ToArray();
        if (dirty.Length != 0)
        {
            SelectDocument(dirty[0]);
            throw new IOException("提交范围内有未保存的编辑，请先保存并复核暂存区\n" + string.Join("\n", dirty.Select(t => t.Id)));
        }
        var amend = Amending;
        var key = DraftKey;
        var text = commitMessage;
        await vm.Modify(amend ? "修改最近一次提交" : vm.All ? "提交全部更改" : "提交暂存更改", async git =>
        {
            var result = await git.Commit(state, text, amend, vm.Layout.StagedOnly);
            if (!commitHistory.TryGetValue(state.Path, out var recent)) commitHistory[state.Path] = recent = [];
            recent.Remove(text);
            recent.Insert(0, text);
            if (recent.Count > 10) recent.RemoveAt(10);
            drafts.Remove(key);
            RestoreDraft();
            return result;
        }, amend ? "修改最近一次提交" : "提交更改");
    }
}
