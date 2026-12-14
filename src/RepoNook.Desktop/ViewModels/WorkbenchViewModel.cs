using System.Reflection;
using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using RepoNook.Core.Models;
using RepoNook.Git;
using RepoNook.Platform.Storage;

namespace RepoNook.Desktop.ViewModels;

public sealed partial class WorkbenchViewModel(SettingsStore settings) : ObservableObject
{
    private CancellationTokenSource? task;
    public SettingsStore Store { get; } = settings;
    public Preferences Preferences => Store.Preferences;
    public ProjectPreferences Layout => Preferences.For(Root);
    public event Action<string>? Logged;
    public event Action<bool>? Updated;
    public event Action<bool>? HistoryPublished;
    public string HistoryNotice { get; private set; } = "";
    private HistoryFilter? pendingFilter;
    public event Action? Idle;
    public event Action<string>? Completed;
    public Func<bool>? TerminalRunning { get; set; }
    public Repository State => Repository ?? throw new InvalidOperationException("请先打开仓库。");
    public string Root => Repository?.Path ?? "";
    public string RepoName => Repository?.Name ?? "选择仓库";
    public string Title => Open ? $"{RepoName} · RepoNook" : "RepoNook · Git 工作台";
    public string Branch => Repository?.Title ?? "";
    public string Tracking => Repository?.Branches.FirstOrDefault(b => b.Current)?.Tracking ?? "";
    public string Version => "v" + (typeof(App).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?
        .InformationalVersion.Split('+')[0] ?? "1.0.0");
    public bool Open => Repository != null;
    public bool Locked => Busy || Loading || TerminalRunning?.Invoke() == true;
    public bool Online => Repository?.Remotes.Length > 0 && !Locked;
    public bool CanOpenTerminal => Open && !Loading;
    public bool CanPush => Online && !State.Detached && State.Head.Length > 0;
    public bool CanManage => Open && !Locked;
    public string RepoTip => Open ? Root : "选择仓库";
    public string ChangeCount => Open ? $"{State.Files.Length} 个更改" : "就绪";
    public void TerminalChanged()
    {
        OnPropertyChanged(nameof(Locked));
        OnPropertyChanged(nameof(Online));
        OnPropertyChanged(nameof(CanManage));
        OnPropertyChanged(nameof(CanPush));
    }
    public bool EmptyHistory => Rows.Length == 0;
    public bool All => Open && !Layout.StagedOnly && !State.Files.Any(f => f.Staged) && State.Files.Any(f => f.Unstaged);
    public HistoryFilter Filter { get; private set; } = new();
    public Recovery? Snapshot { get; set; }

    [ObservableProperty, NotifyPropertyChangedFor(nameof(Locked), nameof(Online), nameof(CanManage), nameof(CanPush), nameof(CanOpenTerminal))]
    public partial bool Loading { get; private set; }
    [ObservableProperty] public partial bool Refreshing { get; private set; }
    [ObservableProperty, NotifyPropertyChangedFor(nameof(Locked), nameof(Online), nameof(CanManage), nameof(CanPush))]
    public partial bool Busy { get; private set; }
    [ObservableProperty] public partial string Status { get; set; } = "";
    [ObservableProperty] public partial string GitVersion { get; set; } = "";
    [ObservableProperty] public partial string Scope { get; set; } = "当前分支";
    [ObservableProperty] public partial bool HasMore { get; private set; }
    [ObservableProperty, NotifyPropertyChangedFor(nameof(EmptyHistory))]
    public partial GraphRow[] Rows { get; private set; } = [];
    [ObservableProperty, NotifyPropertyChangedFor(nameof(Root), nameof(RepoName), nameof(Title), nameof(Branch),
        nameof(Open), nameof(CanOpenTerminal), nameof(Online), nameof(CanManage), nameof(CanPush), nameof(ChangeCount), nameof(RepoTip), nameof(Tracking))]
    public partial Repository? Repository { get; private set; }

    public GitClient Client(string? path = null) =>
        new(path ?? Root, Store.Settings, task?.Token ?? default, Report) { ConfigureNetwork = Platform.Credentials.WindowsVault.Configure };

    public void Log(string text, string body = "")
    {
        if (text.Length == 0) return;
        string details = body.Length == 0 ? "" : "\n" + GitClient.Redact(body.TrimEnd());
        if (details.Length > 131073) details = "\n前面的输出已省略。\n" + details[^131072..];
        Logged?.Invoke($"[{DateTime.Now:HH:mm:ss}]  {GitClient.Redact(text.Trim())}{details}\n");
    }
    private void Report(string text) => Dispatcher.UIThread.Post(() =>
    {
        if (Busy) Status = text.Trim().Split(['\r', '\n']).Last();
        Log(text);
    });
    public void Cancel() => task?.Cancel();
    public async Task Execute(string label, Func<Task> action)
    {
        if (Busy || Loading) throw new IOException("请等待当前 Git 任务完成。");
        ++loadRequest;
        Refreshing = false;
        using var cancellation = new CancellationTokenSource();
        task = cancellation;
        Status = label;
        Busy = true;
        try
        {
            await action();
            Status = "";
        }
        catch (OperationCanceledException)
        {
            Status = "操作已取消";
            Log(Status);
            throw;
        }
        catch (Exception e)
        {
            Status = "";
            e.Data["RepoNook.Operation"] = label;
            throw;
        }
        finally { task = null; Busy = false; Idle?.Invoke(); }
    }

    private long loadRequest, historyRequest;
    public long WorkspaceId { get; private set; }

    private static string BranchRef(Branch branch) => "refs/" + (branch.Remote ? "remotes/" : "heads/") + branch.Name;

    private static bool ResetScope(Repository previous, Repository next, HistoryFilter filter)
    {
        var revision = filter.Revision;
        bool current = revision == (previous.Detached ? "HEAD" : "refs/heads/" + previous.Branch) ||
            revision == null && !filter.Follow && !filter.Directory;
        if (current && previous.Branch != next.Branch || filter.Divergence && next.Upstream == "") return true;
        return (revision?.StartsWith("refs/heads/") == true || revision?.StartsWith("refs/remotes/") == true) &&
            previous.Branches.Any(b => BranchRef(b) == revision) && !next.Branches.Any(b => BranchRef(b) == revision);
    }

    // Only the newest request can publish. Never expose a new root with another
    // repository's commits, even when the first page fails to load.
    public async Task Load(string path, bool opening = true, bool restore = false, bool quiet = false)
    {
        if (opening && Busy || !opening && Loading) return;
        var request = ++loadRequest;
        if (opening) InvalidateHistory();
        Loading = opening;
        Refreshing = !opening && !Busy;
        if (!Busy) Status = opening ? "打开仓库…" : "刷新中…";
        try
        {
            var state = await Client(path).Inspect();
            if (request != loadRequest) return;
            bool changed = state.Path != Root;
            var history = historyRequest;
            var filter = pendingFilter ?? Filter;
            bool reset = opening || changed || ResetScope(State, state, filter);
            if (reset) filter = new(Query: quiet && !changed ? filter.Query : "");
            bool preserve = !reset && filter == Filter;
            HistoryPage? page = null;
            string notice = "";
            try
            {
                page = await ReadPage(state, filter, [], preserve);
            }
            catch (Exception e) when (e is not OperationCanceledException && preserve)
            {
                notice = GitClient.Redact(e.Message) + "，当前保留上次读取的历史。";
            }
            if (request != loadRequest) return;
            task?.Token.ThrowIfCancellationRequested();
            bool newBranch = changed || Repository?.Branch != state.Branch;
            if (changed) WorkspaceId++;
            Repository = state;
            if (opening || changed || history == historyRequest)
            {
                if (reset) InvalidateHistory();
                if (page != null) Publish(page, reset && !quiet);
                else HistoryNotice = notice;
            }
            if (opening) Preferences.Opened(state, !restore);
            else if (newBranch) Preferences.RememberBranch(state);
            Updated?.Invoke(changed);
            if (opening) Log("打开仓库", state.Path);
            if (opening || newBranch)
            {
                try { Store.Save(Preferences); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
                {
                    Log(e.Message);
                }
            }
        }
        catch when (request != loadRequest) { }
        finally
        {
            if (request == loadRequest)
            {
                Loading = Refreshing = false;
                if (!Busy) { Status = ""; Idle?.Invoke(); }
            }
        }
    }

    private sealed record HistoryPage(HistoryFilter Filter, bool More, GraphRow[] Rows);
    private static string? Tip(Repository repo, HistoryFilter filter)
    {
        if (filter.Divergence)
            return $"{repo.Head}:{repo.Upstream}:{repo.Branches.FirstOrDefault(b => b.Remote && b.Name == repo.Upstream)?.Hash}";
        return filter.Revision is null or "HEAD" ? repo.Head :
            repo.Branches.FirstOrDefault(b => BranchRef(b) == filter.Revision)?.Hash;
    }

    private async Task<HistoryPage> ReadPage(Repository state, HistoryFilter filter, GraphRow[] before,
        bool preserve = false, bool independent = false)
    {
        // Searches may run while the user is waiting for an unrelated operation.
        var git = independent ? new GitClient(state.Path, Store.Settings) : Client(state.Path);
        var previous = Rows;
        var sameTip = preserve && Tip(state, filter) is { } tip && tip == Tip(State, filter);
        int count = preserve && !sameTip ? Math.Max(GitClient.PageSize, previous.Length) : GitClient.PageSize;
        var branch = filter.Revision == null ? state.Branches.FirstOrDefault(b => b.Current) :
            state.Branches.FirstOrDefault(b => !b.Remote && "refs/heads/" + b.Name == filter.Revision);
        var log = git.History(filter, before.Length, count + 1);
        var outgoing = branch?.Tracking.Contains('↑') == true ? git.Outgoing(filter.Revision) : null;
        if (outgoing != null) await Task.WhenAll(log, outgoing);
        var page = await log;
        var commits = before.Select(r => r.Commit).Concat(page.Take(count)).ToList();
        bool more = page.Length > count;
        if (more && sameTip && previous.Length > commits.Count &&
            commits.Select(c => c.Hash).SequenceEqual(previous.Take(commits.Count).Select(r => r.Commit.Hash)))
        {
            commits.AddRange(previous.Skip(commits.Count).Select(r => r.Commit));
            more = HasMore;
        }
        else if (more && preserve && !sameTip && previous.Length != 0 && commits.All(c => c.Hash != previous[^1].Commit.Hash))
        {
            var extra = await git.History(filter, commits.Count, GitClient.PageSize + 1);
            commits.AddRange(extra.Take(GitClient.PageSize));
            more = extra.Length > GitClient.PageSize;
        }
        return new(filter, more, GraphRow.Build(commits, outgoing == null ? null : await outgoing, filter.Query.Trim() != ""));
    }

    private void Publish(HistoryPage page, bool reset)
    {
        HistoryNotice = "";
        Filter = page.Filter;
        HasMore = page.More;
        Scope = Filter.Revision is { Length: 40 or 64 } hash && hash.All(char.IsAsciiHexDigit) ? "提交 " + hash[..8] :
            Filter.Revision?.StartsWith("refs/tags/") == true ? "标签 · " + Filter.Revision[10..] :
            Filter.Follow || Filter.Directory ? $"{(Filter.Follow ? "文件" : "目录")}历史：{Filter.Path}" :
            Filter.Revision?.Replace("refs/heads/", "").Replace("refs/remotes/", "") ?? Branch;
        Rows = page.Rows;
        HistoryPublished?.Invoke(reset);
    }

    public void InvalidateHistory()
    {
        ++historyRequest;
        pendingFilter = null;
    }
    public async Task<bool> Browse(HistoryFilter filter, bool more = false)
    {
        if (!Open || Loading) return false;
        var request = ++historyRequest;
        pendingFilter = filter;
        try
        {
            var page = await ReadPage(State, filter, more ? Rows : [], independent: true);
            if (request != historyRequest) return false;
            Publish(page, !more && filter with { Query = "" } != Filter with { Query = "" });
            return true;
        }
        catch when (request != historyRequest) { return false; }
        finally { if (request == historyRequest) pendingFilter = null; }
    }

    public async Task<T> Query<T>(string label, string success, Func<GitClient, Task<T>> read, string output = "")
    {
        if (TerminalRunning?.Invoke() == true) throw new IOException("当前仓库仍有终端命令在运行。");
        T result = default!;
        await Execute(label, async () =>
        {
            Log("开始 · " + label);
            result = await read(Client());
            Log("成功 · " + label, success + (output.Length == 0 ? "" : "\n" + output));
        });
        Completed?.Invoke(success);
        return result;
    }

    public void Complete(string label, string message, string output)
    {
        Log("成功 · " + label, message + "\n" + output);
        Completed?.Invoke(message);
    }

    public async Task Modify(string label, Func<GitClient, Task<string>> operation, string? success = null)
    {
        if (TerminalRunning?.Invoke() == true) throw new IOException("当前仓库仍有终端命令在运行。");
        string summary = success ?? label;
        await Execute(label, async () =>
        {
            Log("开始 · " + label);
            try
            {
                var output = await operation(Client());
                if (success == null && !output.Contains('\n') && output.Length is > 0 and < 180 && output.Any(c => c > 255))
                    summary = output;
                var details = new[] { summary == label ? "" : summary, output == summary ? "" : output };
                Log("成功 · " + label, string.Join("\n", details.Where(s => s.Length != 0)));
            }
            catch (OperationCanceledException)
            {
                // The process may have changed HEAD before acknowledging cancellation.
                var current = await new GitClient(Root, Store.Settings).Head();
                if (current != State.Head) Log($"取消时 HEAD 已更新到 {current}，请检查提交历史。");
                throw;
            }
            finally
            {
                if (task?.IsCancellationRequested != true) await Load(Root, opening: false);
            }
        });
        Completed?.Invoke(summary);
    }
}
