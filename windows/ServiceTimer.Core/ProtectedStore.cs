using System.Security.Cryptography;
using System.Text;

namespace ServiceTimer;

/// <summary>Small files that only this Windows account can decrypt (DPAPI).</summary>
public sealed class ProtectedStore(string folder)
{
    public string Folder { get; } = folder;

    private string File(string name) => Path.Combine(Folder, name + ".dat");
    private static byte[] Purpose(string name) => Encoding.UTF8.GetBytes("Service Timer " + name);

    public byte[]? Read(string name)
    {
        var file = File(name);
        return System.IO.File.Exists(file)
            ? ProtectedData.Unprotect(System.IO.File.ReadAllBytes(file), Purpose(name), DataProtectionScope.CurrentUser)
            : null;
    }

    public void Save(string name, byte[] data)
    {
        Directory.CreateDirectory(Folder);
        WriteAtomically(File(name), ProtectedData.Protect(data, Purpose(name), DataProtectionScope.CurrentUser));
    }

    public void Remove(string name) => System.IO.File.Delete(File(name));

    public bool Exists(string name) => System.IO.File.Exists(File(name));

    /// <summary>A power cut leaves either the old file or the new one.</summary>
    internal static void WriteAtomically(string file, byte[] data)
    {
        var temporary = file + ".new";
        using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            stream.Write(data);
            stream.Flush(flushToDisk: true);
        }
        System.IO.File.Move(temporary, file, overwrite: true);
    }
}
