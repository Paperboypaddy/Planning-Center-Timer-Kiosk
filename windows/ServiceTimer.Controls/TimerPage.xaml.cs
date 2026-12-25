using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Windows.System;

namespace ServiceTimer.Controls;

public sealed record OrderRow(string Title, string Note, string Length)
{
    public Visibility NoteVisibility => Ui.Visible(Note != "");
}

public sealed partial class TimerPage : UserControl, IControlPage
{
    private readonly ControlSession session;
    private readonly TimerSession live;
    private readonly DispatcherTimer ticker = new() { Interval = TimeSpan.FromMilliseconds(100) };
    private string drawn = "";
    private Tone drawnTone;

    public TimerPage(ControlSession session, TimerSession live)
    {
        this.session = session;
        this.live = live;
        InitializeComponent();

        LoadButton.Click += session.Click(LoadAsync);
        BackButton.Click += session.Click(() => live.MoveAsync(-1));
        PlayButton.Click += session.Click(live.ToggleAsync);
        NextButton.Click += session.Click(() => live.MoveAsync(1));
        HoldButton.Click += session.Click(HoldAsync);
        UndoButton.Click += session.Click(() => live.SendAsync("undo"));
        MinusButton.Click += session.Click(() => AdjustAsync(-60));
        PlusButton.Click += session.Click(() => AdjustAsync(60));
        ResetButton.Click += session.Click(() => live.SendAsync("reset"));
        DurationButton.Click += session.Click(SetDurationAsync);
        DurationBox.KeyDown += (_, args) => OnEnter(args, SetDurationAsync);
        CueBox.KeyDown += (_, args) => OnEnter(args, SendCueAsync);
        SendCueButton.Click += session.Click(SendCueAsync);
        ClearCueButton.Click += session.Click(() => live.SendAsync("clearCue"));
        ModePicker.SelectionChanged += (_, _) => session.Attempt(ChangeModeAsync);
        WarningBox.ValueChanged += (_, _) => session.Attempt(SaveDisplayAsync);
        ShowNextSwitch.Toggled += (_, _) => session.Attempt(SaveDisplayAsync);
        OrderList.ItemClick += (_, args) => session.Attempt(() => live.JumpAsync(OrderList.Items.IndexOf(args.ClickedItem)));
        // The selected row marks the current item, so only the kiosk moves it.
        OrderList.SelectionChanged += (_, _) => MarkCurrent();

        ticker.Tick += (_, _) => Tick();
        Loaded += (_, _) => { live.Changed += Draw; ticker.Start(); Draw(); };
        Unloaded += (_, _) => { live.Changed -= Draw; ticker.Stop(); };
    }

    public TimeSpan Every => TimeSpan.FromMilliseconds(750);
    public Task RefreshAsync() => live.RefreshAsync();
    public void Update() => Draw();

    private async Task LoadAsync()
    {
        if (ServicePicker.SelectedItem is not SavedService service) return;
        if (live.Timer?.Loaded == true && !await Dialogs.ConfirmAsync(this, "Replace the current timer?", "The service loads fresh from Planning Center.", "Load")) return;
        await live.SendAsync("load", new JsonObject { ["id"] = service.Id });
    }

    private async Task HoldAsync()
    {
        if (live.Timer?.Held != true) await live.SendAsync("hold");
        else if (await Dialogs.ConfirmAsync(this, "Release the emergency hold?", "The timer stays paused.", "Release")) await live.SendAsync("releaseHold");
    }

    private Task AdjustAsync(int seconds) => live.SendAsync("adjust", new JsonObject { ["seconds"] = seconds });

    private Task SetDurationAsync() => int.TryParse(DurationBox.Text, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds) && seconds <= 86400
        ? live.SendAsync("duration", new JsonObject { ["seconds"] = seconds })
        : throw new KioskException(400, "Enter the countdown in seconds, up to 86400.");

    private Task SendCueAsync() => live.SendAsync("cue", new JsonObject { ["text"] = CueBox.Text });

    private void OnEnter(KeyRoutedEventArgs args, Func<Task> action)
    {
        if (args.Key != VirtualKey.Enter) return;
        args.Handled = true;
        session.Attempt(action);
    }

    // These three run when the page itself sets a value too, so they compare first.
    private async Task ChangeModeAsync()
    {
        if (live.Timer is not { } timer || ModePicker.SelectedItem is not CountdownMode mode || mode == timer.Mode) return;
        var arguments = new JsonObject();
        if (mode.Mode != null) arguments["mode"] = mode.Mode;
        if (mode.TimeId != null) arguments["timeId"] = mode.TimeId;
        try { await live.SendAsync(mode.Action, arguments); }
        finally { drawn = ""; Draw(); }
    }

    private async Task SaveDisplayAsync()
    {
        if (live.Timer is not { } timer) return;
        if (double.IsNaN(WarningBox.Value)) { WarningBox.Value = timer.Warning; return; }
        if ((int)WarningBox.Value == timer.Warning && ShowNextSwitch.IsOn == timer.ShowNext) return;
        await live.SendAsync("settings", new JsonObject { ["seconds"] = (int)WarningBox.Value, ["showNext"] = ShowNextSwitch.IsOn });
    }

    private void MarkCurrent()
    {
        var index = live.Timer is { Loaded: true } timer && timer.Index < OrderList.Items.Count ? timer.Index : -1;
        if (OrderList.SelectedIndex != index) OrderList.SelectedIndex = index;
    }

    private void Draw()
    {
        if (live.Timer is not { } timer) return;
        Tick();
        var services = session.State.Services;
        var key = string.Join('|', [timer.Revision, timer.Index, timer.CanUndo, .. services]);
        if (key == drawn) return;
        drawn = key;

        var chosen = (ServicePicker.SelectedItem as SavedService)?.Id ?? timer.ServiceId;
        if (ServicePicker.ItemsSource is not IReadOnlyList<SavedService> old || !old.SequenceEqual(services)) ServicePicker.ItemsSource = services;
        ServicePicker.SelectedItem = services.FirstOrDefault(service => service.Id == chosen) ?? services.FirstOrDefault();

        var rules = timer.Rules(session.ReadOnly);
        LoadButton.IsEnabled = rules.Load && services.Count > 0;
        ServicePicker.IsEnabled = LoadButton.IsEnabled;
        ServiceText.Text = timer.Loaded ? timer.ServiceName : "No service loaded";
        TitleText.Text = timer.Loaded ? timer.Title : services.Count > 0 ? "Load a service to begin" : "Add a service first";
        CueText.Text = timer.Cue;
        CueText.Visibility = Ui.Visible(timer.Cue != "");
        Transport.Visibility = Details.Visibility = OrderPanel.Visibility = Ui.Visible(timer.Loaded);
        if (!timer.Loaded) return;

        PlayText.Text = timer.Running ? "Pause" : "Start";
        PlayIcon.Glyph = timer.Running ? "\uE769" : "\uE768";
        AutomationProperties.SetName(PlayButton, PlayText.Text);
        HoldButton.Content = timer.Held ? "Release hold" : "Emergency hold";
        PlayButton.IsEnabled = rules.Play;
        BackButton.IsEnabled = rules.Back;
        NextButton.IsEnabled = rules.Next;
        HoldButton.IsEnabled = rules.Hold;
        UndoButton.IsEnabled = rules.Undo;
        ResetButton.IsEnabled = rules.Reset;
        MinusButton.IsEnabled = PlusButton.IsEnabled = DurationBox.IsEnabled = DurationButton.IsEnabled = rules.Adjust;
        AdjustCard.Description = timer.Anchored ? "Switch to Full item length to change the countdown." : "Changes only the current countdown.";
        CueBox.IsEnabled = SendCueButton.IsEnabled = ClearCueButton.IsEnabled = rules.Cue;
        WarningBox.IsEnabled = ShowNextSwitch.IsEnabled = rules.Display;
        ModePicker.IsEnabled = rules.Mode;

        if (ModePicker.ItemsSource is not IReadOnlyList<CountdownMode> modes || !modes.SequenceEqual(timer.Modes)) ModePicker.ItemsSource = timer.Modes;
        ModePicker.SelectedItem = timer.Mode;
        // Both change together, or the first would look like an edit of the second.
        if (WarningBox.FocusState == FocusState.Unfocused) WarningBox.Value = timer.Warning;
        ShowNextSwitch.IsOn = timer.ShowNext;

        var rows = timer.Items.Select(item => new OrderRow(item.Title,
            string.Join(" · ", new[] { item.StartsAt?.ToString("t") ?? "", item.PreService ? "Pre-service" : "" }.Where(text => text != "")),
            item.Seconds > 0 ? TimeText.Clock(item.Seconds * 1000d) : "Untimed")).ToList();
        if (OrderList.ItemsSource is not List<OrderRow> shown || !shown.SequenceEqual(rows)) OrderList.ItemsSource = rows;
        OrderList.IsItemClickEnabled = rules.Jump;
        MarkCurrent();
        LastChangeText.Text = timer.LastChange;
    }

    private void Tick()
    {
        if (live.Timer is not { } timer) return;
        var left = timer.Left();
        ClockText.Text = timer.Loaded ? TimeText.Clock(left) : "--:--";
        if (timer.ToneFor(left) is var tone && tone != drawnTone) ClockText.Style = Ui.ClockStyle(drawnTone = tone);
        PhaseText.Text = timer.PhaseFor(left);
        PhaseText.Visibility = Ui.Visible(PhaseText.Text != "");
        if (timer.VarianceText() is var variance && variance != ModeCard.Description as string) ModeCard.Description = variance;
    }
}
