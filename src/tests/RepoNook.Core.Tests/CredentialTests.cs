using RepoNook.Platform.Credentials;
using RepoNook.Platform.Storage;

namespace RepoNook.Core.Tests;

public class CredentialTests
{
    [Theory]
    [InlineData("Password for 'https://alice@example.invalid/team/repo.git': ", "token")]
    [InlineData("Username for 'https://example.invalid/team/repo.git': ", "alice")]
    [InlineData("Password for 'https://alice@example.invalid:8443/team/repo.git': ", null)]
    [InlineData("Password for 'http://alice@example.invalid/team/repo.git': ", null)]
    [InlineData("Password for 'https://alice@example.invalid/team/other.git': ", null)]
    [InlineData("Password for 'https://bob@example.invalid/team/repo.git': ", null)]
    public void PromptBoundToOrigin(string prompt, string? expected)
    {
        Assert.Equal(expected, WindowsVault.Answer(new("alice", "token"), "https://example.invalid/team/repo.git", prompt));
    }

    [Fact]
    public void RoundTripIsolatedWindowsEntry()
    {
        if (!OperatingSystem.IsWindows()) return;
        var id = WindowsVault.Id(Guid.NewGuid().ToString(), "https://example.invalid");
        Assert.Null(WindowsVault.Read(id));
        try
        {
            var value = new Credential("test", "临时测试");
            WindowsVault.Save(id, value);
            Assert.Equal(value, WindowsVault.Read(id));
        }
        finally { WindowsVault.Delete(id); }
        Assert.Null(WindowsVault.Read(id));
    }
}
