using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.UI;

namespace ServiceTimer.Kiosk;

/// <summary>Draws a display snapshot in the look all kiosks and TVs share (apple/Shared/KioskScreen.swift).</summary>
public sealed partial class KioskScreen : UserControl
{
    private static readonly Brush Accent = Paint(KioskColors.Accent), Warning = Paint(KioskColors.Warning), Danger = Paint(KioskColors.Danger),
        Muted = Paint(KioskColors.Muted), Quiet = Paint(KioskColors.Stroke), Plain = Paint(KioskColors.Text);

    // One percent of the height, or of the width of a 16:9 screen if that is smaller.
    private double unit;
    private DisplaySnapshot? shown;

    public KioskScreen()
    {
        InitializeComponent();
        Root.Background = Paint(KioskColors.Background);
        Eyebrow.Foreground = Detail.Foreground = Muted;
        TitleText.Foreground = Next.Foreground = SymbolsLabel.Foreground = Plain;
        Cue.Foreground = Accent;
        SizeChanged += (_, args) =>
        {
            unit = Math.Min(args.NewSize.Height / 100, args.NewSize.Width * .5625 / 100);
            ApplySize();
            if (shown != null) Draw(shown);
        };
    }

    /// <summary>The color around the screen, where the window is larger than it.</summary>
    public Brush Backdrop => Root.Background;

    public void ShowCursor(bool show)
    {
        if (show)
        {
            ProtectedCursor = null;
            return;
        }
        // WinUI has no hidden cursor, but it draws nothing for one that is disposed.
        var cursor = InputSystemCursor.Create(InputSystemCursorShape.Arrow);
        ProtectedCursor = cursor;
        cursor.Dispose();
    }

    private static SolidColorBrush Paint(uint color) =>
        new(Color.FromArgb((byte)(color >> 24), (byte)(color >> 16), (byte)(color >> 8), (byte)color));

    private void ApplySize()
    {
        Root.Padding = new Thickness(5 * unit, 4.5 * unit, 5 * unit, 4.5 * unit);
        Root.RowSpacing = Top.Spacing = Bottom.Spacing = 1.7 * unit;
        Eyebrow.FontSize = 3 * unit;
        TitleText.FontSize = 6 * unit;
        TitleText.LineHeight = 6.9 * unit;
        TitleText.MaxWidth = Cue.MaxWidth = ActualWidth * .9 * .92;
        Message.FontSize = 3.3 * unit;
        Message.MaxWidth = 105 * unit;
        Cue.FontSize = 4.2 * unit;
        Next.FontSize = 3.2 * unit;
        Footer.MinHeight = 5 * unit;
        Footer.Spacing = 2.4 * unit;
        Detail.FontSize = 2.3 * unit;
        SymbolsLabel.FontSize = 3 * unit;
        Symbols.FontSize = 5 * unit;
        SymbolsPanel.Spacing = 1.8 * unit;
    }

    public void Draw(DisplaySnapshot snapshot)
    {
        shown = snapshot;
        if (unit <= 0) return;
        var frame = snapshot.Frame();
        var view = snapshot.View;

        Set(Eyebrow, view.Eyebrow);
        Set(TitleText, view.Title);
        Set(Message, frame.Message);
        Set(Cue, view.Cue);
        Set(Next, view.Next);
        Set(Detail, frame.Detail);
        Set(Symbols, frame.Symbols ?? "");
        SymbolsPanel.Visibility = Symbols.Visibility;

        Set(Clock, frame.Clock ?? "");
        Clock.FontSize = (frame.Clock?.Length > 6 ? 21 : 26) * unit;
        Clock.Foreground = view.Screen == "ready" ? Quiet : frame.Tone switch { Tone.Danger => Danger, Tone.Warning => Warning, _ => Accent };
        Message.Foreground = frame.Tone == Tone.Danger ? Danger : Muted;

        Show(LargeCode, view.Qr == "large" ? snapshot.Locator : null, Math.Min(44 * unit, Math.Floor(StageRow.ActualHeight)));
        Show(SmallCode, view.Qr == "small" ? snapshot.Locator : null, 14 * unit);
    }

    private void Show(QrImage code, string? text, double size)
    {
        code.Visibility = text != null ? Visibility.Visible : Visibility.Collapsed;
        if (text != null) code.Draw(text, size);
    }

    private static void Set(TextBlock block, string text)
    {
        if (block.Text != text) block.Text = text;
        block.Visibility = text != "" ? Visibility.Visible : Visibility.Collapsed;
    }
}
