using System.Security.Cryptography.X509Certificates;
using System.Text.Json.Nodes;
using ServiceTimer.Host;
using ServiceTimer.Remote;

namespace ServiceTimer.Tests;

public class LegacyImportTests
{
    // bcrypt of "synthetic-password", as the older app stored it.
    private const string Hash = "$2b$10$vtjB6SH4I9Kg7ccPvSPawuKDXmCp./6kgmwD0Sywm7oLbpyF57C2a";

    [Fact]
    public async Task An_upgrade_keeps_accounts_services_timer_and_certificate()
    {
        using var folder = new TemporaryFolder();
        using var certificate = Certificates.Create();
        File.WriteAllText(folder["kiosk-cert.pem"], certificate.ExportCertificatePem());
        File.WriteAllText(folder["kiosk-key.pem"], certificate.GetRSAPrivateKey()!.ExportPkcs8PrivateKeyPem());
        File.WriteAllText(folder["config.json"], new JsonObject
        {
            ["urlTemplate"] = "/timer.html?tv",
            ["admin"] = new JsonObject { ["username"] = "owner", ["passwordHash"] = Hash },
            ["operators"] = new JsonArray(new JsonObject { ["username"] = "sam", ["role"] = "operator", ["passwordHash"] = Hash }, new JsonObject { ["username"] = "broken" }),
            ["services"] = new JsonArray(new JsonObject { ["id"] = "a", ["name"] = "Sunday", ["serviceId"] = "12", ["displayType"] = "", ["serviceTypeId"] = "1" }),
            ["nativeDisplays"] = new JsonArray(new JsonObject { ["id"] = "d", ["name"] = "Lobby", ["tokenHash"] = new string('a', 64) }),
            ["organization"] = "Synthetic church",
            ["pco"] = new JsonObject { ["apiKey"] = null },
        }.ToJsonString());
        File.WriteAllText(folder["config.json.timer.json"],
            """{"revision":"r1","id":"a","name":"Sunday","items":[{"title":"Welcome","seconds":60}],"order":[{"title":"Welcome","seconds":60}],"times":[],"index":0,"remaining":45000,"deadline":null,"warning":30,"showNext":true,"events":[],"history":[]}""");
        var before = Directory.GetFiles(folder.Path).ToDictionary(file => file, File.ReadAllBytes);

        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        // A phone that paired with the older app still sees the same identity.
        var endpoint = await PinnedHttps.InspectAsync(kiosk.Address, "Kiosk");
        Assert.Equal(PinnedHttps.Identity(certificate.RawData), endpoint.Id);

        using var phone = new RemoteConnection(endpoint.Id, kiosk.Address);
        await KioskAccounts.SignInAsync(phone, "owner", TestKiosk.Password);
        var state = await KioskState.LoadAsync(phone);
        Assert.Equal(new SavedService("a", "Sunday", "12"), Assert.Single(state.Services));
        Assert.Equal(["owner", "sam"], (await phone.GetAsync("operators")).List("accounts").Select(item => item.Text("username")));
        Assert.Equal("Lobby", Assert.Single((await phone.GetAsync("displays")).List("displays")).Text("name"));
        var timer = new TimerState(await phone.GetAsync("timer"));
        Assert.Equal("Welcome", timer.Title);
        Assert.Equal(45000, timer.Left());

        foreach (var (file, bytes) in before) Assert.Equal(bytes, File.ReadAllBytes(file));
    }

    [Fact]
    public void Import_runs_once_and_survives_damaged_files()
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        File.WriteAllText(folder["config.json"], "{ damaged");
        File.WriteAllText(folder["kiosk-cert.pem"], "not a certificate");
        File.WriteAllText(folder["kiosk-key.pem"], "not a key");
        LegacyImport.Run(store);
        Assert.False(store.Exists("host.config"));
        using (KioskIdentity.LoadOrCreate(store)) { }

        File.WriteAllText(folder["config.json"], """{"admin":{"username":"late","passwordHash":"x"}}""");
        LegacyImport.Run(store);
        Assert.False(store.Exists("host.config"));
    }

    [Fact]
    public void An_unfinished_setup_imports_without_an_administrator()
    {
        var config = LegacyImport.Convert(Json.ParseObject("""{"admin":{"username":null,"passwordHash":null},"pco":{"apiKey":"synthetic-key"}}""")!);
        Assert.Null(config["admin"]);
        Assert.Equal("synthetic-key", config.Child("pco").Text("apiKey"));
        Assert.Empty(config.List("services"));
    }
}
