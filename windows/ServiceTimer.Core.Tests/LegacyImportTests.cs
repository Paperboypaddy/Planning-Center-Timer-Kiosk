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
    public void An_interrupted_upgrade_resumes_without_overwriting_the_settings_or_timer()
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        store.Save("host.config", "{}"u8.ToArray());
        File.WriteAllText(folder[HostPlatform.TimerFile], """{"revision":"current"}""");
        File.WriteAllText(folder["config.json"], """{"organization":"Older settings"}""");
        File.WriteAllText(folder["config.json.timer.json"], """{"revision":"old"}""");
        using var certificate = Certificates.Create();
        using var key = certificate.GetRSAPrivateKey()!;
        File.WriteAllText(folder["kiosk-cert.pem"], certificate.ExportCertificatePem());
        File.WriteAllText(folder["kiosk-key.pem"], key.ExportPkcs8PrivateKeyPem());

        LegacyImport.Run(store);

        using var identity = KioskIdentity.LoadOrCreate(store);
        Assert.Equal(certificate.RawData, identity.Certificate.RawData);
        Assert.Equal("{}"u8.ToArray(), store.Read("host.config"));
        Assert.Equal("""{"revision":"current"}""", File.ReadAllText(folder[HostPlatform.TimerFile]));
    }

    [Theory]
    [InlineData(-1)] // Expired.
    [InlineData(90)] // The fixture starts 60 days before its end.
    public void A_date_outside_the_certificate_period_never_changes_the_pin(int endInDays)
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        using var certificate = Certificates.Create(DateTimeOffset.UtcNow.AddDays(endInDays));
        using var key = certificate.GetRSAPrivateKey()!;
        Assert.True(KioskIdentity.Import(store, certificate.ExportCertificatePem(), key.ExportPkcs8PrivateKeyPem()));
        var saved = File.ReadAllBytes(folder["host.identity.dat"]);

        using var identity = KioskIdentity.LoadOrCreate(store);
        Assert.Equal(certificate.RawData, identity.Certificate.RawData);
        Assert.Equal(saved, File.ReadAllBytes(folder["host.identity.dat"]));
    }

    [Theory]
    [InlineData("kiosk-cert.pem")]
    [InlineData("kiosk-key.pem")]
    public void An_incomplete_or_locked_pair_stops_import_until_both_files_are_readable(string name)
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        File.WriteAllText(folder[name], "fixture");
        Assert.Throws<InvalidDataException>(() => LegacyImport.Run(store));
        File.WriteAllText(folder[name == "kiosk-key.pem" ? "kiosk-cert.pem" : "kiosk-key.pem"], "fixture");
        using (File.Open(folder[name], FileMode.Open, FileAccess.Read, FileShare.None))
            Assert.ThrowsAny<IOException>(() => LegacyImport.Run(store));
        Assert.False(KioskIdentity.Exists(store));
    }

    [Fact]
    public void Atomic_writes_preserve_existing_records_unless_overwrite_is_allowed()
    {
        using var folder = new TemporaryFolder();
        var file = folder["host.identity.dat"];
        ProtectedStore.WriteAtomically(file, [1, 2], overwrite: false);
        Assert.ThrowsAny<IOException>(() => ProtectedStore.WriteAtomically(file, [3], overwrite: false));
        Assert.Equal(new byte[] { 1, 2 }, File.ReadAllBytes(file));
        Assert.Single(Directory.GetFiles(folder.Path));

        ProtectedStore.WriteAtomically(file, [4]);
        Assert.Equal(new byte[] { 4 }, File.ReadAllBytes(file));
        Assert.Single(Directory.GetFiles(folder.Path));
    }

    [Theory]
    [InlineData("{ damaged")]
    [InlineData("{\"admin\":{\"username\":\"owner\"}}")]
    public void Damaged_settings_stop_import_without_creating_a_new_kiosk(string contents)
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        File.WriteAllText(folder["config.json"], contents);
        Assert.Throws<InvalidDataException>(() => LegacyImport.Run(store));
        Assert.Equal(contents, File.ReadAllText(folder["config.json"]));
        Assert.False(store.Exists("host.config"));
    }

    [Fact]
    public void An_invalid_pair_is_kept_for_repair()
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        File.WriteAllText(folder["kiosk-cert.pem"], "not a certificate");
        File.WriteAllText(folder["kiosk-key.pem"], "not a key");
        Assert.Throws<InvalidDataException>(() => LegacyImport.Run(store));
        Assert.False(KioskIdentity.Exists(store));
        Assert.Equal("not a key", File.ReadAllText(folder["kiosk-key.pem"]));
    }

    [Fact]
    public void Import_runs_once()
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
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
