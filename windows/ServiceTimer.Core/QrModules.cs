using QRCoder;

namespace ServiceTimer;

/// <summary>The dark squares of a QR code, without the quiet zone.</summary>
public sealed class QrModules
{
    public int Size { get; }
    private readonly bool[,] dark;

    public QrModules(string text)
    {
        using var generator = new QRCodeGenerator();
        using var code = generator.CreateQrCode(text, QRCodeGenerator.ECCLevel.M);
        // QRCoder always adds a four-module quiet zone around the code.
        const int Border = 4;
        Size = code.ModuleMatrix.Count - Border * 2;
        dark = new bool[Size, Size];
        for (var y = 0; y < Size; y++)
            for (var x = 0; x < Size; x++)
                dark[x, y] = code.ModuleMatrix[y + Border][x + Border];
    }

    public bool this[int x, int y] => dark[x, y];
}
