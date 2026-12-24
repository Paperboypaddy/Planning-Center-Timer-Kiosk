using System.Text;
using System.Text.Json.Nodes;

namespace ServiceTimer.Host;

/// <summary>
/// Copies the data of the older Electron kiosk on the first run. Its files stay
/// as they are. Its Planning Center sign-in was encrypted by Electron, so that
/// one step has to be repeated.
/// </summary>
public static class LegacyImport
{
    public static void Run(ProtectedStore store)
    {
        if (KioskIdentity.Exists(store) || store.Exists("host.config")) return;

        if (Read(store, "config.json") is { } text)
        {
            if (Json.ParseObject(text) is { } old)
            {
                store.Save("host.config", Encoding.UTF8.GetBytes(Convert(old).ToJsonString()));
                AppLog.Write("Imported the settings of the older kiosk app");
            }
            else AppLog.Write("The older config.json is damaged and was not imported");
        }
        if (Read(store, "config.json.timer.json") is { } timer && Json.ParseObject(timer) != null)
        {
            ProtectedStore.WriteAtomically(Path.Combine(store.Folder, HostPlatform.TimerFile), Encoding.UTF8.GetBytes(timer));
        }
        if (Read(store, "kiosk-cert.pem") is { } certificate && Read(store, "kiosk-key.pem") is { } key)
        {
            AppLog.Write(KioskIdentity.Import(store, certificate, key)
                ? "Kept the older kiosk certificate" : "The older kiosk certificate could not be used");
        }
    }

    private static string? Read(ProtectedStore store, string name)
    {
        var file = Path.Combine(store.Folder, name);
        return File.Exists(file) ? File.ReadAllText(file) : null;
    }

    internal static JsonObject Convert(JsonObject old)
    {
        var admin = old.Child("admin");
        var username = admin.Text("username");
        var hash = admin.Text("passwordHash");
        var hasAdmin = !string.IsNullOrEmpty(username) && !string.IsNullOrEmpty(hash);

        static JsonArray Copy(IEnumerable<JsonObject> items, params string[] fields) =>
            new(items.Select(item => new JsonObject(fields.Select(field => KeyValuePair.Create(field, item[field]?.DeepClone())))).ToArray<JsonNode?>());
        static bool Has(JsonObject item, params string[] fields) => fields.All(field => !string.IsNullOrEmpty(item.Text(field)));

        var config = new JsonObject
        {
            ["admin"] = hasAdmin ? new JsonObject { ["username"] = username, ["role"] = "admin", ["passwordHash"] = hash } : null,
            ["operators"] = Copy(old.List("operators").Where(item => Has(item, "username", "role", "passwordHash")), "username", "role", "passwordHash"),
            ["services"] = Copy(old.List("services").Where(item => Has(item, "id", "name", "serviceId")), "id", "name", "serviceId", "serviceTypeId"),
            ["nativeDisplays"] = Copy(old.List("nativeDisplays").Where(item => Has(item, "id", "name", "tokenHash")), "id", "name", "tokenHash"),
        };
        if (old.Text("organization") is { Length: > 0 } organization) config["organization"] = organization;
        if (old.Child("pco").Text("apiKey") is { Length: > 0 } apiKey) config["pco"] = new JsonObject { ["apiKey"] = apiKey };
        return config;
    }
}
