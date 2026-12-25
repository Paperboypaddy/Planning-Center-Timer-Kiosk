using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using ServiceTimer.Remote;
using Windows.ApplicationModel.DataTransfer;

namespace ServiceTimer.Controls;

public sealed partial class DevicesPage : CardPage
{
    private readonly StackPanel list = Group();
    private readonly StackPanel code = Group();
    private readonly DispatcherTimer expiry = new();
    private string drawn = "";

    public DevicesPage(ControlSession session) : base(session, "Phones and displays")
    {
        Body.Children.Add(Action("Pair a phone", "Shows a code to scan in the Service Timer app.", "Show code on screens", ShowCodeAsync, accent: true));
        if (session.PairingLink != null)
        {
            Body.Children.Add(Action("Pair another computer", "Paste the link in Service Timer Remote on that computer.", "Copy pairing link", CopyLinkAsync));
        }
        Body.Children.Add(Section("TV displays"));
        Body.Children.Add(list);
        Body.Children.Add(Action("Add a TV display", "For a TV that should follow this kiosk.", "Add…", AddAsync));
        Body.Children.Add(code);
        expiry.Tick += (_, _) =>
        {
            expiry.Stop();
            code.Show(Ui.Card("Setup code expired", "Create a new one to continue."));
        };
    }

    public override void Closed() => expiry.Stop();

    public override async Task RefreshAsync()
    {
        var displays = (await Session.Kiosk.GetAsync("displays")).List("displays");
        var key = string.Join('|', displays.Select(item => $"{item.Text("id")},{item.Text("name")},{item.Flag("connected")}"));
        if (key == drawn && list.Children.Count > 0) return;
        drawn = key;
        list.Show(displays.Count == 0 ? [Ui.Card("No extra displays", "Apple TV and Android TV can also show this kiosk's timer.")] : displays.Select(item =>
        {
            var name = item.Text("name") ?? "Display";
            return Ui.Card(name, item.Flag("connected") ? "Online" : "Offline", Ui.Button("Remove", name, Session.Click(() => RemoveAsync(item.Text("id"), name))));
        }));
    }

    private async Task RemoveAsync(string? id, string name)
    {
        if (await Dialogs.ConfirmAsync(this, "Remove this display?", name + " stops showing the timer.", "Remove",
            () => Session.Kiosk.PostAsync("displays/revoke", new JsonObject { ["id"] = id }))) await RefreshAsync();
    }

    private async Task AddAsync()
    {
        var name = Dialogs.Text("Name", placeholder: "Main auditorium");
        JsonObject? enrolled = null;
        if (!await Dialogs.FormAsync(this, "Add a TV display", "", "Create code", [name],
            async () => enrolled = await Session.Kiosk.PostAsync("displays/enroll", new JsonObject { ["name"] = name.Text }))) return;
        var address = Session.Kiosk is RemoteConnection remote ? remote.Address.ToString().TrimEnd('/') : enrolled.Text("address") ?? "Connect this computer to the network";
        code.Show(Ui.Card("On the TV, open Settings and choose Connect external kiosk", "Enter these values there."),
            Value("Address", address), Value("Fingerprint", enrolled.Text("fingerprint") ?? ""), Value("Setup code", enrolled.Text("code") ?? ""));
        expiry.Interval = TimeSpan.FromMilliseconds(enrolled.Number("ttl") ?? 60000);
        expiry.Start();
    }

    private static UIElement Value(string header, string text) => Ui.Card(header, "", new TextBlock
    {
        Text = text, FontFamily = new FontFamily("Cascadia Mono, Consolas"), IsTextSelectionEnabled = true, TextWrapping = TextWrapping.Wrap, MaxWidth = 520,
    });

    private async Task CopyLinkAsync()
    {
        var link = await Session.PairingLink!() ?? throw new KioskException(409, "Connect this computer to the network first.");
        var data = new DataPackage();
        data.SetText(link);
        // A link can hold a one-time setup code, so it stays out of clipboard history and sync.
        Clipboard.SetContentWithOptions(data, new ClipboardContentOptions { IsAllowedInHistory = false, IsRoamable = false });
        Session.Notify("Pairing link copied.");
    }
}
