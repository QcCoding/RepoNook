using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using RepoNook.Platform.Storage;

namespace RepoNook.Platform.Credentials;

public static unsafe partial class WindowsVault
{
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeCredential
    {
        public uint Flags, Type;
        public char* Target;
        public char* Comment;
        public long LastWritten;
        public uint Size;
        public byte* Blob;
        public uint Persist, AttributeCount;
        public nint Attributes, Alias;
        public char* User;
    }
    [LibraryImport("advapi32.dll", EntryPoint = "CredReadW", SetLastError = true, StringMarshalling = StringMarshalling.Utf16)]
    private static partial int ReadNative(string target, uint type, uint flags, out NativeCredential* result);
    [LibraryImport("advapi32.dll", EntryPoint = "CredWriteW", SetLastError = true)]
    private static partial int WriteNative(NativeCredential* data, uint flags);
    [LibraryImport("advapi32.dll", EntryPoint = "CredDeleteW", SetLastError = true, StringMarshalling = StringMarshalling.Utf16)]
    private static partial int DeleteNative(string target, uint type, uint flags);
    [LibraryImport("advapi32.dll", EntryPoint = "CredFree")]
    private static partial void Free(void* data);

    private const string Service = ".app.reponook.desktop.http";
    private const string IdKey = "REPONOOK_ASKPASS_CREDENTIAL";
    private const string UrlKey = "REPONOOK_ASKPASS_URL";
    public static string Id(string root, string url) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(root + "\0" + url)));

    public static Credential? Read(string id)
    {
        if (!OperatingSystem.IsWindows()) return null;
        if (ReadNative(id + Service, 1, 0, out var data) == 0)
        {
            var error = Marshal.GetLastPInvokeError();
            if (error == 1168) return null;
            throw new Win32Exception(error);
        }
        try
        {
            var text = new ReadOnlySpan<char>((char*)data->Blob, checked((int)data->Size / 2));
            return JsonSerializer.Deserialize(text, AppJson.Default.Credential);
        }
        finally { Free(data); }
    }
    public static void Save(string id, Credential value)
    {
        if (string.IsNullOrWhiteSpace(value.Username) || string.IsNullOrEmpty(value.Password) ||
            value.Username.Any(char.IsControl) || value.Password.Any(char.IsControl)) throw new ArgumentException("请输入单行的用户名和密码。");
        byte[] bytes = Encoding.Unicode.GetBytes(JsonSerializer.Serialize(value, AppJson.Default.Credential));
        try
        {
            fixed (char* target = id + Service, user = id)
            fixed (byte* blob = bytes)
            {
                var data = new NativeCredential { Target = target, Type = 1, User = user, Blob = blob, Size = (uint)bytes.Length, Persist = 2 };
                if (WriteNative(&data, 0) == 0) throw new Win32Exception(Marshal.GetLastPInvokeError());
            }
        }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }
    public static void Delete(string id)
    {
        if (DeleteNative(id + Service, 1, 0) == 0 && Marshal.GetLastPInvokeError() != 1168)
            throw new Win32Exception(Marshal.GetLastPInvokeError());
    }
    public static bool Http(string url) => Uri.TryCreate(url, UriKind.Absolute, out var u) && u.Scheme is "http" or "https";
    public static Func<string, string>? Configure(ProcessStartInfo start, string root, string url)
    {
        if (!OperatingSystem.IsWindows() || !Http(url)) return null;
        var uri = new Uri(url);
        var key = uri.Scheme + "_proxy";
        if (!start.Environment.ContainsKey(key) && !start.Environment.ContainsKey("all_proxy"))
        {
            var proxy = HttpClient.DefaultProxy;
            if (!proxy.IsBypassed(uri) && proxy.GetProxy(uri) is { } address && address != uri &&
                address.Scheme is "http" or "https" or "socks5" && address.UserInfo == "")
                start.Environment[key] = address.GetLeftPart(UriPartial.Authority);
        }
        if (root == "") return null;
        var id = Id(root, url);
        var secret = Read(id);
        if (string.IsNullOrEmpty(secret?.Password)) return null;
        foreach (var setting in new[] {"credential.helper=","credential.useHttpPath=true","http.followRedirects=false",
                     "credential.username="+secret.Username})
        {
            start.ArgumentList.Insert(0, setting);
            start.ArgumentList.Insert(0, "-c");
        }
        start.Environment["GIT_ASKPASS"] = Environment.ProcessPath;
        start.Environment[IdKey] = id;
        start.Environment[UrlKey] = url;
        return message => message.Replace(secret.Password, "***", StringComparison.Ordinal);
    }

    public static string? Answer(Credential credential, string url, string prompt)
    {
        bool password = prompt.StartsWith("Password for '", StringComparison.Ordinal);
        if (!password && !prompt.StartsWith("Username for '", StringComparison.Ordinal)) return null;
        if (!prompt.EndsWith("': ", StringComparison.Ordinal) || prompt.Length < 18 || !Http(url)) return null;
        var expected = new Uri(url);
        if (!Uri.TryCreate(prompt[14..^3], UriKind.Absolute, out var request) ||
            request.Scheme != expected.Scheme || request.Host != expected.Host || request.Port != expected.Port ||
            request.AbsolutePath.TrimEnd('/') != expected.AbsolutePath.TrimEnd('/') ||
            (password && Uri.UnescapeDataString(request.UserInfo) != credential.Username)) return null;
        return password ? credential.Password : credential.Username;
    }

    public static int? AskPass(string[] args)
    {
        if (Environment.GetEnvironmentVariable(IdKey) is not string id) return null;
        try
        {
            if (id.Length != 64 || !id.All(Uri.IsHexDigit) || args.Length != 1 || Read(id) is not { } saved ||
                Answer(saved, Environment.GetEnvironmentVariable(UrlKey) ?? "", args[0]) is not { } answer) return 1;
            using var stream = Console.OpenStandardOutput();
            stream.Write(Encoding.UTF8.GetBytes(answer + "\n"));
            return 0;
        }
        catch { return 1; }
    }
}
