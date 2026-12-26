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
        // Identity is written last. Retry an interrupted upgrade without
        // replacing settings or a timer that already made it to disk.
        if (KioskIdentity.Exists(store)) return;

        if (!store.Exists("host.config") && Read(store, "config.json") is { } text)
        {
            var old = Json.ParseObject(text) ?? throw new InvalidDataException("Restore the older config.json before importing.");
            store.Save("host.config", Encoding.UTF8.GetBytes(Convert(old).ToJsonString()), overwrite: false);
            AppLog.Write("Imported the settings of the older kiosk app");
        }
        var timerPath = Path.Combine(store.Folder, HostPlatform.TimerFile);
        if (!File.Exists(timerPath) && Read(store, "config.json.timer.json") is { } timer && Json.ParseObject(timer) != null)
        {
            ProtectedStore.WriteAtomically(timerPath, Encoding.UTF8.GetBytes(timer), overwrite: false);
        }
        var certificate = Read(store, "kiosk-cert.pem");
        var key = Read(store, "kiosk-key.pem");
        if (certificate == null && key == null) return;
        if (certificate == null || key == null || !KioskIdentity.Import(store, certificate, key))
            throw new InvalidDataException("The older kiosk certificate and key must be restored together.");
        AppLog.Write("Kept the older kiosk certificate");
    }

    private static string? Read(ProtectedStore store, string name)
    {
        // Access and sharing errors must stop the import until a retry.
        try { return File.ReadAllText(Path.Combine(store.Folder, name)); }
        catch (FileNotFoundException) { return null; }
    }

    internal static JsonObject Convert(JsonObject old)
    {
        var admin = old.Child("admin");
        var username = admin.Text("username");
        var hash = admin.Text("passwordHash");
        var hasAdmin = !string.IsNullOrEmpty(username) && !string.IsNullOrEmpty(hash);
        if (!hasAdmin && old["admin"] != null && (admin == null || admin["username"] != null || admin["passwordHash"] != null))
            throw new InvalidDataException("Restore the administrator in the older config.json before importing.");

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
