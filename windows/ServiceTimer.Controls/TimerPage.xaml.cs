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
    private bool changingControl;

    public TimerPage(ControlSession session, TimerSession live)
    {
        this.session = session;
        this.live = live;
        InitializeComponent();
        PlayText.Text = Strings.Start;
        HoldButton.Content = Strings.EmergencyHold;

        LoadButton.Click += session.Click(LoadAsync);
        HandoffButton.Click += session.Click(() => ChangeControlAsync(changeMode: false));
        ControlModeButton.Click += session.Click(() => ChangeControlAsync(changeMode: true));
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
        AutomationButton.Click += session.Click(SwitchCuesAsync);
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

    private void DrawControl(TimerControl? control)
    {
        ControlCard.Visibility = Ui.Visible(control != null && (control.Enabled || session.IsAdministrator));
        if (control == null) return;
        ControlCard.Description = control.Status;
        var action = control.Handoff(session.ReadOnly, session.IsAdministrator);
        HandoffButton.Visibility = Ui.Visible(action != null);
        HandoffButton.Content = action == "take" ? Strings.TakeControl : Strings.ReleaseControl;
        ControlModeButton.Visibility = Ui.Visible(session.IsAdministrator);
        ControlModeButton.Content = control.Enabled ? Strings.TurnOff : Strings.TurnOn;
        AutomationProperties.SetName(ControlModeButton, ControlModeButton.Content + " · " + Strings.OneController);
        HandoffButton.IsEnabled = ControlModeButton.IsEnabled = !changingControl;
    }

    private async Task ChangeControlAsync(bool changeMode)
    {
        if (changingControl || live.Timer?.Control is not { } control) return;
        if (changeMode && !session.IsAdministrator) return;
        var action = changeMode ? (control.Enabled ? "disable" : "enable")
            : control.Handoff(session.ReadOnly, session.IsAdministrator);
        if (action == null) return;
        if (action == "release" && !control.Mine && !await Dialogs.ConfirmAsync(this, Strings.ReleaseControlConfirm,
            Strings.ReleaseControlHelp(control.Status), Strings.Release)) return;
        changingControl = true;
        DrawControl(control);
        try
        {
            // Keep the revision shown before confirmation. Never release a
            // different person after a handoff while the dialog was open.
            await live.ChangeControlAsync(control, action);
        }
        finally
        {
            changingControl = false;
            DrawControl(live.Timer.Control);
        }
    }

    private async Task LoadAsync()
    {
        if (ServicePicker.SelectedItem is not SavedService service || live.Timer is not { } timer) return;
        if (timer.Loaded && !await Dialogs.ConfirmAsync(this, Strings.ReplaceTimer, Strings.FreshService, Strings.Load)) return;
        await live.SendAsync("load", new JsonObject { ["id"] = service.Id }, timer);
    }

    private async Task HoldAsync()
    {
        if (live.Timer is not { Held: true } timer) await live.SendAsync("hold");
        else if (await Dialogs.ConfirmAsync(this, Strings.ReleaseConfirm, Strings.RemainsPaused, Strings.Release)) await live.SendAsync("releaseHold", confirmed: timer);
    }

    private Task AdjustAsync(int seconds) => live.SendAsync("adjust", new JsonObject { ["seconds"] = seconds });

    private Task SetDurationAsync() => int.TryParse(DurationBox.Text, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds) && seconds <= 86400
        ? live.SendAsync("duration", new JsonObject { ["seconds"] = seconds })
        : throw new KioskException(400, Strings.InvalidDuration);

    private Task SendCueAsync() => live.SendAsync("cue", new JsonObject { ["text"] = CueBox.Text });

    private Task SwitchCuesAsync() => live.Timer?.Rules(session.ReadOnly).SwitchCues == true
        ? live.SwitchCuesAsync() : Task.CompletedTask;

    private void DrawCues(TimerState timer)
    {
        var cues = timer.Automation;
        AutomationCard.Visibility = Ui.Visible(cues != null);
        CueProblems.IsOpen = cues?.Problems.Length > 0;
        if (cues == null) return;
        CueProblems.Message = cues.Problems;
        AutomationCard.Description = !cues.Configured ? Strings.NoMatchingCue
            : !cues.Enabled ? Strings.Off : cues.Next == "" ? Strings.On : $"{Strings.On} · {Strings.Next} · {cues.Next}";
        AutomationButton.Visibility = Ui.Visible(!session.ReadOnly);
        AutomationButton.IsEnabled = !live.SwitchingCues && timer.Rules(session.ReadOnly).SwitchCues;
        AutomationButton.Content = cues.Enabled ? Strings.TurnCuesOff : Strings.TurnCuesOn;
    }

    private void OnEnter(KeyRoutedEventArgs args, Func<Task> action)
    {
        if (args.Key != VirtualKey.Enter) return;
        args.Handled = true;
        session.Attempt(action);
    }

    // These three run when the page itself sets a value too, so they compare first.
    private async Task ChangeModeAsync()
    {
        if (live.Timer is not { } timer || !timer.Rules(session.ReadOnly).Mode ||
            ModePicker.SelectedItem is not CountdownMode mode || mode == timer.Mode) return;
        var arguments = new JsonObject();
        if (mode.Mode != null) arguments["mode"] = mode.Mode;
        if (mode.TimeId != null) arguments["timeId"] = mode.TimeId;
        try { await live.SendAsync(mode.Action, arguments); }
        finally { drawn = ""; Draw(); }
    }

    private async Task SaveDisplayAsync()
    {
        if (live.Timer is not { } timer || !timer.Rules(session.ReadOnly).Display) return;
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
        // Cues can change between two reads of the same timer revision.
        DrawCues(timer);
        var services = session.State.Services;
        var key = string.Join('|', [timer.Revision, timer.Index, timer.CanUndo, timer.Control?.Revision, .. services]);
        if (key == drawn) return;
        drawn = key;
        DrawControl(timer.Control);

        var chosen = (ServicePicker.SelectedItem as SavedService)?.Id ?? timer.ServiceId;
        if (ServicePicker.ItemsSource is not IReadOnlyList<SavedService> old || !old.SequenceEqual(services)) ServicePicker.ItemsSource = services;
        ServicePicker.SelectedItem = services.FirstOrDefault(service => service.Id == chosen) ?? services.FirstOrDefault();

        var rules = timer.Rules(session.ReadOnly);
        LoadButton.IsEnabled = rules.Load && services.Count > 0;
        ServicePicker.IsEnabled = LoadButton.IsEnabled;
        ServiceText.Text = timer.Loaded ? timer.ServiceName : Strings.NoService;
        TitleText.Text = timer.Loaded ? timer.Title : services.Count > 0 ? Strings.LoadToStart : Strings.AddServiceFirst;
        CueText.Text = timer.Cue;
        CueText.Visibility = Ui.Visible(timer.Cue != "");
        Transport.Visibility = Details.Visibility = OrderPanel.Visibility = Ui.Visible(timer.Loaded);
        if (!timer.Loaded) return;

        PlayText.Text = timer.Running ? Strings.Pause : Strings.Start;
        PlayIcon.Glyph = timer.Running ? "\uE769" : "\uE768";
        AutomationProperties.SetName(PlayButton, PlayText.Text);
        HoldButton.Content = timer.Held ? Strings.ReleaseHold : Strings.EmergencyHold;
        PlayButton.IsEnabled = rules.Play;
        BackButton.IsEnabled = rules.Back;
        NextButton.IsEnabled = rules.Next;
        HoldButton.IsEnabled = rules.Hold;
        UndoButton.IsEnabled = rules.Undo;
        ResetButton.IsEnabled = rules.Reset;
        MinusButton.IsEnabled = PlusButton.IsEnabled = DurationBox.IsEnabled = DurationButton.IsEnabled = rules.Adjust;
        AdjustCard.Description = timer.Anchored ? Strings.AdjustDisabled : Strings.AdjustDescription;
        CueBox.IsEnabled = SendCueButton.IsEnabled = ClearCueButton.IsEnabled = rules.Cue;
        WarningBox.IsEnabled = ShowNextSwitch.IsEnabled = rules.Display;
        ModePicker.IsEnabled = rules.Mode;

        if (ModePicker.ItemsSource is not IReadOnlyList<CountdownMode> modes || !modes.SequenceEqual(timer.Modes)) ModePicker.ItemsSource = timer.Modes;
        ModePicker.SelectedItem = timer.Mode;
        // Both change together, or the first would look like an edit of the second.
        if (WarningBox.FocusState == FocusState.Unfocused) WarningBox.Value = timer.Warning;
        ShowNextSwitch.IsOn = timer.ShowNext;

        var rows = timer.Items.Select(item => new OrderRow(item.Title,
            string.Join(" · ", new[] { item.StartsAt?.ToString("t") ?? "", item.PreService ? Strings.PreService : "" }.Where(text => text != "")),
            item.Seconds > 0 ? TimeText.Clock(item.Seconds * 1000d) : Strings.Untimed)).ToList();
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
