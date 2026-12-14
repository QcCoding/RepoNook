using Avalonia;

namespace RepoNook.Desktop;

internal static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        if (args is ["--reponook-sequence", var path])
            return GitClient.EditSequence(path, Environment.GetEnvironmentVariable("REPONOOK_PLAN") ?? "");
        if (Platform.Credentials.WindowsVault.AskPass(args) is int status) return status;
        return BuildAvaloniaApp().StartWithClassicDesktopLifetime(args);
    }

    public static AppBuilder BuildAvaloniaApp() =>
        AppBuilder.Configure<App>().UsePlatformDetect().LogToTrace();
}
