using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

/// <summary>The timer in a small window that stays above others.</summary>
public sealed partial class CompactTimer : UserControl
{
    private readonly ControlSession session;
    private readonly TimerSession live;
    private readonly DispatcherTimer ticker = new() { Interval = TimeSpan.FromMilliseconds(100) };
    private long nextPoll;
    private bool failed;
    private bool cueError;

    /// <param name="full">Goes back to the full window.</param>
    public CompactTimer(ControlSession session, TimerSession live, Action full)
    {
        this.session = session;
        this.live = live;
        InitializeComponent();
        FullButton.Click += (_, _) => full();
        CuesOffButton.Click += session.Click(async () =>
        {
            if (live.Timer?.Rules(session.ReadOnly).StopCues != true) return;
            cueError = false;
            try { await live.SwitchCuesAsync(); }
            catch { cueError = true; throw; }
        });
        BackButton.Click += session.Click(() => live.MoveAsync(-1));
        PlayButton.Click += session.Click(live.ToggleAsync);
        NextButton.Click += session.Click(() => live.MoveAsync(1));
        var shortcuts = new ShortcutHandler(session, live);
        PreviewKeyDown += (_, args) => shortcuts.Handle(args, XamlRoot);
        ticker.Tick += (_, _) => Tick();
        Loaded += (_, _) => { live.Changed += Draw; ticker.Start(); Draw(); PlayButton.Focus(FocusState.Programmatic); };
        Unloaded += (_, _) => { live.Changed -= Draw; ticker.Stop(); };
    }

    private async void Tick()
    {
        Draw();
        if (Environment.TickCount64 < nextPoll) return;
        nextPoll = Environment.TickCount64 + 750;
        try
        {
            await live.RefreshAsync();
            failed = false;
        }
        catch (KioskException) { failed = true; }
    }

    private void Draw()
    {
        if (live.Timer is not { } timer) return;
        var left = timer.Left();
        var rules = timer.Rules(session.ReadOnly);
        if (!rules.StopCues) cueError = false;
        CuesOffButton.Visibility = Ui.Visible(rules.StopCues);
        CuesOffButton.IsEnabled = !live.SwitchingCues;
        ControlText.Visibility = Ui.Visible(timer.Control?.Enabled == true);
        ControlText.Text = timer.Control?.Status ?? "";
        var phase = failed ? Strings.Reconnecting : cueError && !timer.Held ? Strings.CheckCues : timer.PhaseFor(left);
        TitleText.Text = !timer.Loaded ? Strings.NoService : phase == "" ? timer.Title : phase + " · " + timer.Title;
        ClockText.Text = timer.Loaded ? TimeText.Clock(left) : "--:--";
        ClockText.Style = Ui.ClockStyle(timer.ToneFor(left));
        PlayButton.Content = timer.Running ? Strings.Pause : Strings.Start;
        PlayButton.IsEnabled = rules.Play;
        BackButton.IsEnabled = rules.Back;
        NextButton.IsEnabled = rules.Next;
    }
}
