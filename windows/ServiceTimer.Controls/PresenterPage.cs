using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

/// <summary>Only available to administrators of a kiosk that can send cues.</summary>
public sealed partial class PresenterPage : CardPage
{
    private static readonly (string Id, string Name)[] Events =
    [
        ("start", Strings.ItemStarts), ("remaining", Strings.TimeRemaining), ("overtime", Strings.Overtime),
        ("hold", Strings.HoldStarts), ("release", Strings.HoldEnds)
    ];
    private static readonly (string Id, string Name)[] Actions =
    [
        ("macro", Strings.RunMacro), ("stage", Strings.ShowStageMessage), ("clear", Strings.ClearStageMessage),
        ("timerStart", Strings.StartPresenterTimer), ("timerStop", Strings.StopPresenterTimer)
    ];
    private readonly StackPanel cards = Group();
    private (string Revision, bool CanTest, bool Held)? drawn;
    private int request;

    public PresenterPage(ControlSession session) : base(session, Strings.PresenterCues,
        Strings.PresenterHelp)
    {
        Body.Children.Add(cards);
    }

    public override async Task RefreshAsync()
    {
        var asked = ++request;
        var settings = new PresenterCues(await Session.Kiosk.GetAsync("cues"));
        var timer = new TimerState(await Session.Kiosk.GetAsync("timer"));
        var canTest = settings.CanTest(timer);
        var key = (settings.Revision, canTest, timer.Held);
        if (asked != request || key == drawn) return;
        drawn = key;
        var name = Session.State.Services.FirstOrDefault(item => item.Id == settings.ServiceId)?.Name;
        var disconnect = Ui.Button(Strings.Disconnect, "ProPresenter", Session.Click(() => DisconnectAsync(settings)));
        disconnect.Visibility = Ui.Visible(settings.Address != null);
        cards.Show(
            Ui.Card(Strings.Connection, settings.Address == null ? Strings.NoConnectionSaved : $"{settings.Address}:{settings.Port}",
                Ui.Button(Strings.Edit, Strings.Connection, Session.Click(() => ConnectAsync(settings))), disconnect),
            Section(name ?? Strings.LoadedService));
        if (settings.ServiceId == null)
        {
            cards.Children.Add(Ui.Card(Strings.NoService, Strings.LoadForCues));
            return;
        }
        if (!canTest && settings.Address != null && settings.Rules.Count > 0)
            cards.Children.Add(Ui.Card(Strings.TestUnavailable, timer.Held
                ? Strings.ReleaseFirst : Strings.ControlFirst));
        foreach (var cue in settings.Rules) cards.Children.Add(CueCard(settings, cue, canTest));
        if (settings.Items.Count == 0)
            cards.Children.Add(Ui.Card(Strings.NoItemIds, Strings.ReloadForCues));
        else if (settings.Rules.Count < 50)
            cards.Children.Add(Action(Strings.NewCue, Strings.ChooseCue, Strings.AddMore, () => EditAsync(settings, null)));
    }

    private UIElement CueCard(PresenterCues settings, JsonObject cue, bool canTest)
    {
        var id = cue.Text("id")!;
        var title = settings.Items.FirstOrDefault(item => item.Text("id") == cue.Text("itemId")).Text("title")
            ?? Strings.UnmatchedItem(cue.Text("itemId"));
        var when = cue.Text("when") == "remaining" ? Strings.SecondsLeft((int)(cue.Number("seconds") ?? 0))
            : Events.FirstOrDefault(entry => entry.Id == cue.Text("when")).Name;
        var description = when + " · " + PresenterCues.ActionLabel(cue);
        var send = Ui.Button(Strings.SendNow, title, Session.Click(async () =>
        {
            if (await Dialogs.ConfirmAsync(this, Strings.SendNowConfirm, PresenterCues.ActionLabel(cue) +
                "\n" + Strings.SendNowHelp, Strings.Send,
                () => Session.Kiosk.PostAsync("cues/test", settings.Test(id)))) Session.Notify(Strings.SentToPresenter);
        }));
        send.IsEnabled = canTest;
        return Ui.Card(title, description, send,
            Ui.Button(Strings.Edit, title, Session.Click(() => EditAsync(settings, cue))),
            Ui.Button(Strings.Remove, title, Session.Click(async () =>
            {
                if (await Dialogs.ConfirmAsync(this, Strings.RemoveCue, title + " · " + description, Strings.Remove,
                    () => Session.Kiosk.PostAsync("cues", settings.Change(id, null)))) await RefreshAsync();
            })));
    }

    private async Task ConnectAsync(PresenterCues settings)
    {
        var address = Dialogs.Text(Strings.PrivateAddress, settings.Address ?? "", "192.168.1.50", 15);
        var port = Dialogs.Text(Strings.Port, settings.Port == 0 ? "" : settings.Port.ToString(CultureInfo.InvariantCulture), max: 5);
        if (await Dialogs.FormAsync(this, Strings.PresenterConnection,
            Strings.PresenterNetwork,
            Strings.Save, [address, port], () => Session.Kiosk.PostAsync("cues/connections",
                settings.Connection(address.Text, Number(port, 65535))))) await RefreshAsync();
    }

    private async Task DisconnectAsync(PresenterCues settings)
    {
        if (await Dialogs.ConfirmAsync(this, Strings.DisconnectPresenter, Strings.KeepCues, Strings.Disconnect,
            () => Session.Kiosk.PostAsync("cues/connections", settings.Connection(null)))) await RefreshAsync();
    }

    private async Task EditAsync(PresenterCues settings, JsonObject? cue)
    {
        var items = settings.Items.Select((item, i) => (Id: item.Text("id")!, Name: $"{i + 1}. {item.Text("title")}")).ToArray();
        var item = Choice(Strings.ServiceItem, items, cue.Text("itemId"));
        var when = Choice(Strings.When, Events, cue.Text("when"));
        var action = Choice(Strings.Action, Actions, cue.Text("action"));
        var seconds = Dialogs.Text(Strings.SecondsRemaining, cue.Number("seconds")?.ToString(CultureInfo.InvariantCulture) ?? "60", max: 5);
        var macro = Dialogs.Text(Strings.MacroId, cue.Text("action") == "macro" ? cue.Text("value") ?? "" : "");
        var timer = Dialogs.Text(Strings.TimerId, cue.Text("action") is "timerStart" or "timerStop" ? cue.Text("value") ?? "" : "");
        var message = Dialogs.Text(Strings.StageMessage, cue.Text("action") == "stage" ? cue.Text("value") ?? "" : "", max: 180);
        void Fields()
        {
            var selected = action.SelectedIndex < 0 ? null : Actions[action.SelectedIndex].Id;
            seconds.Visibility = Ui.Visible(when.SelectedIndex == 1);
            macro.Visibility = Ui.Visible(selected == "macro");
            timer.Visibility = Ui.Visible(selected is "timerStart" or "timerStop");
            message.Visibility = Ui.Visible(selected == "stage");
        }
        when.SelectionChanged += (_, _) => Fields();
        action.SelectionChanged += (_, _) => Fields();
        Fields();
        if (await Dialogs.FormAsync(this, cue == null ? Strings.AddCue : Strings.EditCue, "", Strings.Save,
            [item, when, seconds, action, macro, timer, message], () =>
            {
                if (item.SelectedIndex < 0 || when.SelectedIndex < 0 || action.SelectedIndex < 0)
                    throw new KioskException(400, Strings.ChooseCue);
                var update = new JsonObject
                {
                    ["itemId"] = items[item.SelectedIndex].Id,
                    ["when"] = Events[when.SelectedIndex].Id,
                    ["action"] = Actions[action.SelectedIndex].Id,
                };
                if (when.SelectedIndex == 1) update["seconds"] = Number(seconds, 86400);
                var selected = Actions[action.SelectedIndex].Id;
                if (selected is "macro" or "timerStart" or "timerStop")
                {
                    var id = (selected == "macro" ? macro.Text : timer.Text).Trim();
                    if (!PresenterCues.ValidId(id))
                        throw new KioskException(400, Strings.InvalidCueId);
                    update["value"] = id;
                }
                if (selected == "stage") update["value"] = message.Text;
                return Session.Kiosk.PostAsync("cues", settings.Change(cue.Text("id"), update));
            })) await RefreshAsync();
    }

    private static ComboBox Choice(string header, (string Id, string Name)[] options, string? value)
    {
        var picker = new ComboBox { Header = header, ItemsSource = options.Select(item => item.Name).ToList(),
            SelectedIndex = Array.FindIndex(options, item => item.Id == value) };
        AutomationProperties.SetName(picker, header);
        return picker;
    }

    private static int Number(TextBox box, int max) =>
        int.TryParse(box.Text, NumberStyles.None, CultureInfo.InvariantCulture, out var number) && number > 0 && number <= max
            ? number : throw new KioskException(400, Strings.WholeNumber(max));
}
