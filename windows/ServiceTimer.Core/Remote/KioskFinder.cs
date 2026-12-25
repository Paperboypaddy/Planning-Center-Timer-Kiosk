using System.Collections.Concurrent;
using Windows.Devices.Enumeration;

namespace ServiceTimer.Remote;

/// <summary>
/// Kiosks that answer on this network, found over DNS-SD or by address. Each is
/// identified by its certificate, so one kiosk with several addresses appears once.
/// </summary>
public sealed class KioskFinder : IDisposable
{
    private const string Query =
        "System.Devices.AepService.ProtocolId:=\"{4526e8c1-8aac-4153-9b16-55e86ada0e54}\" AND " +
        "System.Devices.Dnssd.Domain:=\"local\" AND System.Devices.Dnssd.ServiceName:=\"_servicetimer._tcp\"";
    private const string AddressesKey = "System.Devices.IpAddress";
    private const string PortKey = "System.Devices.Dnssd.PortNumber";
    private const string NameKey = "System.Devices.Dnssd.InstanceName";
    private const int MostKiosks = 64;

    private readonly ConcurrentDictionary<string, List<KioskEndpoint>> found = new();
    private readonly ConcurrentDictionary<string, Uri[]> announced = new();
    private readonly SemaphoreSlim probes = new(4);
    private readonly DeviceWatcher? watcher;

    /// <summary>Raised on a pool thread.</summary>
    public event Action? Changed;

    public KioskFinder()
    {
        try
        {
            watcher = DeviceInformation.CreateWatcher(Query, [AddressesKey, PortKey, NameKey], DeviceInformationKind.AssociationEndpointService);
            watcher.Added += (_, device) => Announce(device.Id, device.Properties);
            watcher.Updated += (_, device) => Announce(device.Id, device.Properties);
            watcher.Removed += (_, device) => Withdraw(device.Id);
            // Without these two handlers Windows does not finish the first search.
            watcher.EnumerationCompleted += (_, _) => { };
            watcher.Stopped += (_, _) => { };
            watcher.Start();
        }
        catch (Exception error)
        {
            AppLog.Write("Network discovery is not available", error);
        }
    }

    public bool Available => watcher != null;

    public IReadOnlyList<KioskEndpoint> Kiosks => [.. found.Values.Select(list => { lock (list) return list.FirstOrDefault(); }).OfType<KioskEndpoint>()];

    /// <summary>Every address that proved to be this kiosk.</summary>
    public IEnumerable<Uri> Addresses(string id)
    {
        if (!found.TryGetValue(id, out var list)) return [];
        lock (list) return [.. list.Select(kiosk => kiosk.Address)];
    }

    /// <summary>Checks an address the person typed or that was saved earlier.</summary>
    public async Task<KioskEndpoint> CheckAsync(Uri address, string name)
    {
        await probes.WaitAsync();
        try
        {
            KioskEndpoint kiosk;
            try { kiosk = await PinnedHttps.InspectAsync(address, name); }
            catch (KioskException)
            {
                Forget([address]);
                throw;
            }
            if (found.Count < MostKiosks || found.ContainsKey(kiosk.Id))
            {
                var list = found.GetOrAdd(kiosk.Id, _ => []);
                bool added;
                lock (list)
                {
                    // An address the person typed says less than the announced name.
                    if (list.Count > 0) kiosk = kiosk with { Name = list[0].Name };
                    added = list.All(item => item.Address != address) && list.Count < 6;
                    if (added) list.Add(kiosk);
                }
                if (added) Changed?.Invoke();
            }
            return kiosk;
        }
        finally { probes.Release(); }
    }

    private void Announce(string key, IReadOnlyDictionary<string, object> details)
    {
        if (!details.TryGetValue(AddressesKey, out var hosts) || hosts is not string[] list ||
            !details.TryGetValue(PortKey, out var port)) return;
        var name = details.TryGetValue(NameKey, out var text) && text is string { Length: > 0 } label ? label[..Math.Min(80, label.Length)] : "Service Timer";
        var addresses = new List<Uri>();
        // IPv4 first: the kiosk screens and phones show that form.
        foreach (var host in list.OrderBy(host => host.Contains(':')).Take(4))
        {
            if (host.StartsWith("fe80", StringComparison.OrdinalIgnoreCase)) continue;
            try { addresses.Add(KioskAddress.Parse(host.Contains(':') ? $"[{host}]:{port}" : $"{host}:{port}")); }
            catch (FormatException) { }
        }
        announced[key] = [.. addresses];
        foreach (var address in addresses) _ = ProbeAsync(address, name);
    }

    private async Task ProbeAsync(Uri address, string name)
    {
        try { await CheckAsync(address, name); }
        catch (KioskException) { }
    }

    private void Withdraw(string key)
    {
        if (announced.TryRemove(key, out var addresses)) Forget(addresses);
    }

    private void Forget(Uri[] addresses)
    {
        var removed = 0;
        foreach (var (id, list) in found)
        {
            lock (list)
            {
                removed += list.RemoveAll(kiosk => addresses.Contains(kiosk.Address));
                if (list.Count == 0) found.TryRemove(id, out _);
            }
        }
        if (removed > 0) Changed?.Invoke();
    }

    public void Dispose()
    {
        if (watcher?.Status is DeviceWatcherStatus.Started or DeviceWatcherStatus.EnumerationCompleted) watcher.Stop();
    }
}
