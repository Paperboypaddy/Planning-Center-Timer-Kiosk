using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace ServiceTimer.Remote;

/// <summary>How somebody signs in to a kiosk.</summary>
public enum SignInWay { KioskAccount, PlanningCenter }

/// <summary>
/// The choice at the first launch: a Planning Center account, or only the
/// accounts of each kiosk. Readable only by this Windows account.
/// </summary>
public sealed class RemoteAccount
{
    private const string Name = "remote.account";
    private readonly ProtectedStore store;

    public RemoteAccount(ProtectedStore store)
    {
        this.store = store;
        try
        {
            if (store.Read(Name) is not { } data || Json.ParseObject(Encoding.UTF8.GetString(data)) is not { } saved) return;
            Person = saved.Child("person") is { } person && person.Text("id") is { } id && person.Text("name") is { } name && person.Text("organizationId") is { } church
                ? new PlanningCenterPerson(id, name, church, person.Text("organization")) : null;
            Chosen = Person != null || saved.Flag("localOnly");
        }
        // The person simply chooses again.
        catch (Exception error) when (error is CryptographicException or IOException) { AppLog.Write("The saved account could not be read", error); }
    }

    /// <summary>False until the first launch is answered.</summary>
    public bool Chosen { get; private set; }

    /// <summary>Null when only kiosk accounts are used.</summary>
    public PlanningCenterPerson? Person { get; private set; }

    public void UseLocalOnly() => Save(null, new JsonObject { ["localOnly"] = true });

    public void Use(PlanningCenterPerson person) => Save(person, new JsonObject
    {
        ["person"] = new JsonObject { ["id"] = person.Id, ["name"] = person.Name, ["organizationId"] = person.OrganizationId, ["organization"] = person.Organization },
    });

    /// <summary>Asks again, as at the first launch.</summary>
    public void Clear()
    {
        store.Remove(Name);
        (Chosen, Person) = (false, null);
    }

    /// <summary>What the sign-in page of a kiosk shows first. The kiosk account is always one click away.</summary>
    /// <param name="offered">The kiosk accepts Planning Center accounts.</param>
    /// <param name="last">How this person signed in to that kiosk before.</param>
    public SignInWay WayFor(bool offered, SignInWay? last) =>
        Person != null && offered ? last ?? SignInWay.PlanningCenter : SignInWay.KioskAccount;

    private void Save(PlanningCenterPerson? person, JsonObject data)
    {
        store.Save(Name, Encoding.UTF8.GetBytes(data.ToJsonString()));
        (Chosen, Person) = (true, person);
    }
}
