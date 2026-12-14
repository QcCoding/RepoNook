using System.Diagnostics;
using RepoNook.Platform.Credentials;
using RepoNook.Platform.Storage;

namespace RepoNook.Core.Tests;

public class NativeCredentialTests
{
    [Fact]
    public async Task AskPassRequiresMatchingOrigin()
    {
        if (!OperatingSystem.IsWindows()) return;
        // When validating a release use its native executable. Ordinary test
        // runs also exercise both the CLI entry point and inherited pipes.
        var exe = Environment.GetEnvironmentVariable("REPONOOK_TEST_APP");
        if (exe == null)
        {
            var config = new DirectoryInfo(AppContext.BaseDirectory).Parent!.Name;
            exe = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../RepoNook.Desktop/bin", config, "net10.0/RepoNook.exe"));
            if (!File.Exists(exe)) return;
        }
        const string url = "https://example.invalid/team/repo.git";
        string id = WindowsVault.Id(Guid.NewGuid().ToString(), url);
        Assert.Null(WindowsVault.Read(id));
        try
        {
            WindowsVault.Save(id, new Credential("alice", "synthetic-test"));
            foreach (string host in new[] { "example.invalid", "other.invalid" })
            {
                var start = new ProcessStartInfo(exe)
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    Arguments = $"\"Password for 'https://alice@{host}/team/repo.git': \""
                };
                start.Environment["REPONOOK_ASKPASS_CREDENTIAL"] = id;
                start.Environment["REPONOOK_ASKPASS_URL"] = url;
                using var process = Process.Start(start)!;
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                await process.WaitForExitAsync(timeout.Token);
                var granted = host == "example.invalid";
                Assert.Equal(granted ? 0 : 1, process.ExitCode);
                Assert.Equal(granted ? "synthetic-test" : "", (await process.StandardOutput.ReadToEndAsync()).Trim());
            }
        }
        finally { WindowsVault.Delete(id); }
    }
}
