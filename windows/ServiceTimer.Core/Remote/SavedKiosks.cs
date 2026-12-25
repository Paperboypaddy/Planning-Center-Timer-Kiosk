using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace ServiceTimer.Remote;

/// <param name="Id">The pinned certificate identity.</param>
/// <param name="Cookie">The session with this kiosk, or null after signing out.</param>
public sealed record SavedKiosk(string Id, string Name, Uri Address, string? Cookie)
{
    /// <summary>How the person signed in last, to offer the same again.</summary>
    public SignInWay? Way { get; init; }
}

/// <summary>Paired kiosks and their sessions, readable only by this Windows account.</summary>
public sealed class SavedKiosks
{
    private const string Name = "remote.kiosks";
    private readonly ProtectedStore store;
    private readonly List<SavedKiosk> items = [];

    public SavedKiosks(ProtectedStore store)
    {
        this.store = store;
        try
        {
            if (store.Read(Name) is { } data && Json.ParseObject(Encoding.UTF8.GetString(data)) is { } saved)
            {
                foreach (var item in saved.List("kiosks"))
                {
                    items.Add(new SavedKiosk(item.Text("id")!, item.Text("name")!, KioskAddress.Parse(item.Text("address")!), item.Text("cookie"))
                    {
                        Way = Enum.TryParse<SignInWay>(item.Text("way"), out var way) ? way : null,
                    });
                }
            }
        }
        catch (Exception error) when (error is CryptographicException or IOException or FormatException or NullReferenceException)
        {
            // Another Windows account or a reset password. Pairing again repairs it.
            AppLog.Write("Saved kiosks could not be read", error);
            ReadFailed = true;
        }
    }

    public bool ReadFailed { get; }
    /// <summary>The one used last comes first.</summary>
    public IReadOnlyList<SavedKiosk> Items => items;
    public SavedKiosk? Find(string id) => items.Find(item => item.Id == id);

    public void Save(SavedKiosk kiosk)
    {
        items.RemoveAll(item => item.Id == kiosk.Id);
        items.Insert(0, kiosk);
        Write();
    }

    public void Remove(string id)
    {
        items.RemoveAll(item => item.Id == id);
        Write();
    }

    /// <summary>
    /// Drops the sessions that came from a Planning Center account, and which
    /// way was used. Returns the kiosks as they were, so they can be told.
    /// </summary>
    public IReadOnlyList<SavedKiosk> ForgetPlanningCenter()
    {
        var ended = items.Where(item => item.Way == SignInWay.PlanningCenter).ToList();
        for (var at = 0; at < items.Count; at++)
        {
            items[at] = items[at] with { Way = null, Cookie = items[at].Way == SignInWay.PlanningCenter ? null : items[at].Cookie };
        }
        Write();
        return ended;
    }

    private void Write()
    {
        var list = new JsonArray(items.Select(item => new JsonObject
        {
            ["id"] = item.Id,
            ["name"] = item.Name,
            ["address"] = item.Address.ToString(),
            ["cookie"] = item.Cookie,
            ["way"] = item.Way?.ToString(),
        }).ToArray<JsonNode?>());
        store.Save(Name, Encoding.UTF8.GetBytes(new JsonObject { ["kiosks"] = list }.ToJsonString()));
    }
}
