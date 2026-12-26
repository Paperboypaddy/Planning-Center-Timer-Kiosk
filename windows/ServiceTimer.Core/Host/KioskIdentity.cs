using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace ServiceTimer.Host;

/// <summary>
/// The certificate that phones, TVs and remotes pin. It is made once and then
/// kept, because replacing it means pairing every device again.
/// </summary>
public sealed class KioskIdentity : IDisposable
{
    private const string Name = "host.identity";

    public X509Certificate2 Certificate { get; }

    private KioskIdentity(byte[] pfx)
    {
        // Schannel cannot use an in-memory key, so the default key set matters.
        Certificate = X509CertificateLoader.LoadPkcs12(pfx, null);
    }

    public static bool Exists(ProtectedStore store) => store.Exists(Name);

    public static KioskIdentity LoadOrCreate(ProtectedStore store)
    {
        if (store.Read(Name) is { } saved)
        {
            var identity = new KioskIdentity(saved);
            // A clock correction must never invalidate every paired device.
            // Remotes still check the dates when they connect.
            if (!IsCurrent(identity.Certificate))
                AppLog.Write("The kiosk certificate is outside its validity period. Check the system clock.");
            return identity;
        }
        var created = Create();
        store.Save(Name, created, overwrite: false);
        return new KioskIdentity(created);
    }

    /// <summary>Keeps the certificate of an older installation. False when it cannot be used.</summary>
    public static bool Import(ProtectedStore store, string certificatePem, string keyPem)
    {
        if (Exists(store)) return false;
        byte[] pfx;
        try
        {
            using var certificate = X509Certificate2.CreateFromPem(certificatePem, keyPem);
            pfx = certificate.Export(X509ContentType.Pfx);
        }
        catch (Exception error) when (error is CryptographicException or ArgumentException)
        {
            return false;
        }
        // If Windows cannot protect the record, retry next launch instead of
        // falling back to a new certificate.
        store.Save(Name, pfx, overwrite: false);
        return true;
    }

    private static bool IsCurrent(X509Certificate2 certificate) =>
        DateTime.Now >= certificate.NotBefore && DateTime.Now <= certificate.NotAfter;

    private static byte[] Create()
    {
        using var key = RSA.Create(2048);
        var request = new CertificateRequest("CN=Service Timer", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        var names = new SubjectAlternativeNameBuilder();
        names.AddDnsName(Environment.MachineName.ToLowerInvariant() + ".local");
        request.CertificateExtensions.Add(names.Build());
        var now = DateTimeOffset.UtcNow;
        using var certificate = request.CreateSelfSigned(now.AddDays(-1), now.AddDays(3650));
        return certificate.Export(X509ContentType.Pfx);
    }

    public void Dispose() => Certificate.Dispose();
}
