using System.Runtime.InteropServices;

namespace ServiceTimer.Host;

/// <summary>Announces the kiosk on the local network, so phones and remotes list it.</summary>
public sealed unsafe partial class KioskAnnouncement : IDisposable
{
    private const int Pending = 9506; // DNS_REQUEST_PENDING

    [StructLayout(LayoutKind.Sequential)]
    private struct RegisterRequest
    {
        public uint Version;
        public uint InterfaceIndex;
        public nint Instance;
        public delegate* unmanaged<uint, nint, nint, void> Completed;
        public nint Context;
        public nint Credentials;
        public int Unicast;
    }

    [LibraryImport("dnsapi.dll", StringMarshalling = StringMarshalling.Utf16)]
    private static partial nint DnsServiceConstructInstance(string service, string host, nint ip4, nint ip6,
        ushort port, ushort priority, ushort weight, uint count, nint keys, nint values);
    [LibraryImport("dnsapi.dll")]
    private static partial void DnsServiceFreeInstance(nint instance);
    [LibraryImport("dnsapi.dll")]
    private static partial int DnsServiceRegister(RegisterRequest* request, nint cancel);
    [LibraryImport("dnsapi.dll")]
    private static partial int DnsServiceDeRegister(RegisterRequest* request, nint cancel);

    // Windows reads the request until the callback runs, so it cannot live on the stack.
    private readonly RegisterRequest* request;
    private bool registered;

    public KioskAnnouncement(int port)
    {
        var computer = Environment.MachineName;
        request = (RegisterRequest*)NativeMemory.AllocZeroed((nuint)sizeof(RegisterRequest));
        request->Version = 1;
        request->Completed = &Completed;
        request->Instance = DnsServiceConstructInstance($"Service Timer {computer}._servicetimer._tcp.local", computer + ".local", 0, 0, (ushort)port, 0, 0, 0, 0, 0);
        if (request->Instance == 0) return;
        var status = DnsServiceRegister(request, 0);
        registered = status == Pending;
        AppLog.Write(registered ? "Announcing the kiosk on the network" : "The kiosk could not be announced: " + status);
    }

    [UnmanagedCallersOnly]
    private static void Completed(uint status, nint context, nint instance)
    {
        if (status != 0) AppLog.Write("The kiosk could not be announced: " + status);
        if (instance != 0) DnsServiceFreeInstance(instance);
    }

    public void Dispose()
    {
        // The request stays allocated: Windows may still use it while the app closes.
        if (registered) DnsServiceDeRegister(request, 0);
        registered = false;
    }
}
