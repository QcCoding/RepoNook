using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using RepoNook.Core.Models;

namespace RepoNook.Platform.Storage;

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, WriteIndented = true)]
[JsonSerializable(typeof(GitSettings))]
[JsonSerializable(typeof(Preferences))]
[JsonSerializable(typeof(Credential))]
internal partial class AppJson : JsonSerializerContext;
public sealed record Credential(string Username, string Password);

public sealed class SettingsStore(string? directory = null, bool persistent = true)
{
    public string DirectoryPath { get; } = directory ?? Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "app.reponook.desktop");
    private string SettingsPath => Path.Combine(DirectoryPath, "settings.json");
    private string PreferencesPath => Path.Combine(DirectoryPath, "preferences.json");
    public GitSettings Settings { get; private set; } = new();
    public Preferences Preferences { get; private set; } = new();

    public void Load()
    {
        if (!persistent) return;
        // A damaged optional file must not prevent the other file or Git from loading.
        try
        {
            if (File.Exists(SettingsPath))
            {
                var settings = Read(SettingsPath, AppJson.Default.GitSettings);
                if (settings.GitPath != null && settings.UserName != null && settings.UserEmail != null &&
                    settings.EditorPath != null && settings.ProjectEditors != null && settings.ProjectEditors.Values.All(path => path != null))
                    Settings = settings;
            }
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException or InvalidDataException) { }
        try
        {
            if (File.Exists(PreferencesPath)) Preferences = Import(PreferencesPath);
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException or InvalidDataException or ArgumentException) { }
    }

    public static Preferences Import(string path)
    {
        if (new FileInfo(path).Length > 8 * 1024 * 1024) throw new InvalidDataException("偏好文件过大。");
        if (JsonNode.Parse(File.ReadAllBytes(path)) is not JsonObject obj ||
            !obj.Any(pair => pair.Key is "recent" or "projects" or "theme" or "lastRepositoryPath" or "pinned" or "fontSize"
                or "compactChanges" or "showOutput" or "conflictLayout" or "collapsedFiles" or "collapsedBranches" or "collapsedSections" or "shortcuts"))
            throw new InvalidDataException("请选择 RepoNook 的偏好 JSON 文件。");

        static string? Text(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var text) ? text : null;
        static bool Flag(JsonNode? node, bool fallback = false) =>
            node is JsonValue v && v.TryGetValue<bool>(out var flag) ? flag : fallback;
        static double Number(JsonNode? node, int min, int max, int fallback) =>
            node is JsonValue v && v.TryGetValue<double>(out var n) && double.IsFinite(n) ? Math.Clamp(n, min, max) : fallback;
        static List<string> Strings(JsonNode? node) =>
            node is JsonArray items ? items.Select(Text).OfType<string>().Take(100).ToList() : [];
        static Dictionary<string, bool> Flags(JsonNode? node) =>
            node is JsonObject flags ? flags.Where(e => e.Value is JsonValue v && v.TryGetValue<bool>(out _))
                .ToDictionary(e => e.Key, e => Flag(e.Value)) : [];
        static string Restore(string value)
        {
            if (!value.StartsWith(@"UNC\", StringComparison.Ordinal)) return value;
            var parts = value[4..].Split('\\', 3);
            return parts.Length >= 2 && parts[0] != "" && parts[1] != "" ? @"\\" + value[4..] : value;
        }

        var preferences = new Preferences
        {
            Pinned = Strings(obj["pinned"]),
            Theme = Text(obj["theme"]) == "light" ? "light" : "dark",
            FontSize = (int)Number(obj["fontSize"], 11, 16, 13),
            ShowOutput = Flag(obj["showOutput"], true),
            CompactChanges = Flag(obj["compactChanges"], true),
            ConflictLayout = Text(obj["conflictLayout"]) switch { "columns" => "columns", "stacked" => "stacked", _ => "mixed" },
            CollapsedSections = Flags(obj["collapsedSections"]),
            CollapsedBranches = Flags(obj["collapsedBranches"]),
            CollapsedFiles = Flags(obj["collapsedFiles"])
        };
        preferences.CollapsedSections.TryAdd("remote", true);
        if (obj["recent"] is JsonArray recent)
        {
            foreach (var item in recent.OfType<JsonObject>())
            {
                if (Text(item["path"]) is not { } root || Text(item["name"]) is not { } name) continue;
                if (!DateTimeOffset.TryParse(Text(item["openedAt"]), out var date)) date = DateTimeOffset.UnixEpoch;
                preferences.Recent.Add(new(Restore(root), name, date));
                if (preferences.Recent.Count == 20) break;
            }
        }
        preferences.LastRepositoryPath = !obj.ContainsKey("lastRepositoryPath")
            ? preferences.Recent.FirstOrDefault()?.Path
            : Text(obj["lastRepositoryPath"]) is { Length: > 0 } last ? Restore(last) : null;
        if (obj["projects"] is JsonObject projects)
        {
            foreach (var (root, entry) in projects)
            {
                if (entry is not JsonObject project) continue;
                preferences.Projects[root] = new ProjectPreferences
                {
                    Remote = Text(project["remote"]),
                    Template = Text(project["template"]) ?? "",
                    StagedOnly = Flag(project["stagedOnly"]),
                    FavoriteBranches = Strings(project["favoriteBranches"]),
                    RecentBranches = Strings(project["recentBranches"]),
                    LeftWidth = Number(project["leftWidth"], 180, 360, 232),
                    RightWidth = Number(project["rightWidth"], 260, 560, 360),
                    OutputHeight = Number(project["outputHeight"], 90, 500, 240),
                    HideLeft = Flag(project["hideLeft"]),
                    HideRight = Flag(project["hideRight"]),
                    HideBottom = Flag(project["hideBottom"])
                };
            }
        }
        if (obj["shortcuts"] is JsonObject shortcuts)
            foreach (var (key, value) in shortcuts)
                if (Text(value) is { Length: > 0 } binding) preferences.Shortcuts[key] = binding;
        return preferences;
    }

    public void Save(Preferences preferences)
    {
        if (persistent) Write(PreferencesPath, preferences, AppJson.Default.Preferences);
        Preferences = preferences;
    }
    public void Save(GitSettings settings)
    {
        static string SingleLine(string value)
        {
            value = value.Trim();
            if (value.IndexOfAny(['\n', '\r', '\0']) >= 0) throw new InvalidDataException("设置需要单行值");
            return value;
        }
        static void Validate(string path, string label)
        {
            if (path.Length > 0 && (!Path.IsPathFullyQualified(path) || !File.Exists(path)))
                throw new FileNotFoundException("请选择有效的" + label, path);
        }
        settings.GitPath = SingleLine(settings.GitPath);
        settings.UserName = SingleLine(settings.UserName);
        settings.UserEmail = SingleLine(settings.UserEmail);
        settings.EditorPath = SingleLine(settings.EditorPath);
        Validate(settings.GitPath, "Git 路径");
        Validate(settings.EditorPath, "外部编辑器路径");
        foreach (var (root, path) in settings.ProjectEditors.ToArray())
        {
            if (path.Length == 0) settings.ProjectEditors.Remove(root);
            else if (Settings.ProjectEditors.GetValueOrDefault(root) != path) Validate(path, "仓库编辑器路径");
        }
        if (persistent) Write(SettingsPath, settings, AppJson.Default.GitSettings);
        Settings = settings;
    }

    private static T Read<T>(string path, JsonTypeInfo<T> type) =>
        JsonSerializer.Deserialize(File.ReadAllText(path), type) ?? throw new InvalidDataException(path);

    private static void Write<T>(string path, T data, JsonTypeInfo<T> type)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(temp, JsonSerializer.SerializeToUtf8Bytes(data, type));
            File.Move(temp, path, true);
        }
        finally { File.Delete(temp); }
    }
}
