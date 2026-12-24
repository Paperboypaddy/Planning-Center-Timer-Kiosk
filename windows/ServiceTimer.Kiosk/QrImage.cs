using System.Runtime.InteropServices.WindowsRuntime;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;

namespace ServiceTimer.Kiosk;

/// <summary>A QR code drawn on whole pixels, so that it stays sharp at any size.</summary>
internal sealed partial class QrImage : UserControl
{
    private const int QuietZone = 4;
    private readonly Image image = new() { Stretch = Stretch.Fill };
    private readonly Border card;
    private (string? Text, double Size, double Scale) drawn;

    public QrImage()
    {
        card = new Border { Background = new SolidColorBrush(Microsoft.UI.Colors.White), Child = image };
        Content = card;
    }

    public void Draw(string text, double size)
    {
        var scale = XamlRoot?.RasterizationScale ?? 1;
        if (drawn == (text, size, scale) || size <= 0) return;
        drawn = (text, size, scale);

        var code = new QrModules(text);
        var modules = code.Size + QuietZone * 2;
        var dot = Math.Max(1, (int)(size * scale / modules));
        var pixels = modules * dot;
        var data = new byte[pixels * pixels * 4];
        for (var y = 0; y < pixels; y++)
        {
            for (var x = 0; x < pixels; x++)
            {
                var (column, row) = (x / dot - QuietZone, y / dot - QuietZone);
                var dark = column >= 0 && row >= 0 && column < code.Size && row < code.Size && code[column, row];
                var at = (y * pixels + x) * 4;
                data[at] = data[at + 1] = data[at + 2] = dark ? (byte)0 : (byte)255;
                data[at + 3] = 255;
            }
        }
        var bitmap = new WriteableBitmap(pixels, pixels);
        data.CopyTo(bitmap.PixelBuffer);
        image.Source = bitmap;
        image.Width = image.Height = pixels / scale;
        card.Width = card.Height = size;
        card.CornerRadius = new CornerRadius(size * .04);
    }
}
