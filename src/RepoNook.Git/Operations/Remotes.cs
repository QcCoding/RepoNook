using System.Text;
using System.Text.Json;
using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    private const string OrderKey = "reponook.remoteOrder";

    public async Task<string> CredentialScope()
    {
        var path = Path.GetFullPath(await Run("rev-parse", "--path-format=absolute", "--git-common-dir"));
        // Rust canonicalize() uses the verbatim Windows path in the legacy keyring digest.
        if (!OperatingSystem.IsWindows() || path.StartsWith(@"\\?\")) return path;
        return path.StartsWith(@"\\") ? @"\\?\UNC\" + path[2..] : @"\\?\" + path;
    }

    private async Task<string[]> OrderedRemoteNames()
    {
        var names = Lines(await Run("remote"));
        if (names.Length < 2) return names;
        var saved = await Optional("config", "--local", "--get", OrderKey);
        if (saved == "") return names;
        try
        {
            using var data = JsonDocument.Parse(saved);
            if (data.RootElement.ValueKind != JsonValueKind.Array) return names;
            return data.RootElement.EnumerateArray().Where(s => s.ValueKind == JsonValueKind.String)
                .Select(s => s.GetString()!).Intersect(names).Concat(names).Distinct().ToArray();
        }
        catch (JsonException) { return names; }
    }
    private async Task SaveOrder(IEnumerable<string> names)
    {
        using var data = new MemoryStream();
        using (var json = new Utf8JsonWriter(data))
        {
            json.WriteStartArray();
            foreach (var name in names) json.WriteStringValue(name);
            json.WriteEndArray();
        }
        await Run("config", "--local", "--replace-all", OrderKey, Encoding.UTF8.GetString(data.ToArray()));
    }

    private static void ValidateAddress(string address)
    {
        Name(address);
        if (!address.Contains("://"))
        {
            if (address.Contains("::")) throw new ArgumentException("不支持自定义远程助手地址。");
            return;
        }
        if (!Uri.TryCreate(address, UriKind.Absolute, out var url) || url.Scheme is not ("https" or "http" or "ssh" or "git" or "file"))
            throw new ArgumentException("不支持此远程地址。");
        if (url.UserInfo.Contains(':') || url.Scheme is "https" or "http" && url.UserInfo.Length != 0)
            throw new ArgumentException("请通过凭据管理器保存 HTTP 用户名及密码。");
    }
    public async Task<string[]> RemoteAddresses(string name)
    {
        var fetch = await Run("remote", "get-url", "--all", "--", Name(name));
        var push = await Run("remote", "get-url", "--all", "--push", "--", name);
        return Lines(fetch).Union(Lines(push)).ToArray();
    }
    public async Task<string> RemoveRemote(Remote remote)
    {
        var all = await Remotes();
        if (!all.Contains(remote)) throw new IOException("远程库已更改，请刷新。");
        await Run("remote", "remove", Name(remote.Name));
        await SaveOrder(all.Where(r => r != remote).Select(r => r.Name));
        return "远程库已移除";
    }
}
