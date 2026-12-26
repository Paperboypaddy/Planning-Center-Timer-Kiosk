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

    public DevicesPage(ControlSession session) : base(session, Strings.Devices)
    {
        Body.Children.Add(Action(Strings.PairPhone, Strings.PhoneCode, Strings.ShowCode, ShowCodeAsync, accent: true));
        if (session.PairingLink != null)
        {
            Body.Children.Add(Action(Strings.PairComputer, Strings.PasteOnComputer, Strings.CopyLink, CopyLinkAsync));
        }
        Body.Children.Add(Section(Strings.TvDisplays));
        Body.Children.Add(list);
        Body.Children.Add(Action(Strings.AddDisplay, Strings.FollowKiosk, Strings.AddMore, AddAsync));
        Body.Children.Add(code);
        expiry.Tick += (_, _) =>
        {
            expiry.Stop();
            code.Show(Ui.Card(Strings.Expired, Strings.CreateAnother));
        };
    }

    public override void Closed() => expiry.Stop();

    public override async Task RefreshAsync()
    {
        var displays = (await Session.Kiosk.GetAsync("displays")).List("displays");
        var key = string.Join('|', displays.Select(item => $"{item.Text("id")},{item.Text("name")},{item.Flag("connected")}"));
        if (key == drawn && list.Children.Count > 0) return;
        drawn = key;
        list.Show(displays.Count == 0 ? [Ui.Card(Strings.NoDisplays, Strings.NoDisplaysDescription)] : displays.Select(item =>
        {
            var name = item.Text("name") ?? Strings.Display;
            return Ui.Card(name, item.Flag("connected") ? Strings.Online : Strings.Offline, Ui.Button(Strings.Remove, name, Session.Click(() => RemoveAsync(item.Text("id"), name))));
        }));
    }

    private async Task RemoveAsync(string? id, string name)
    {
        if (await Dialogs.ConfirmAsync(this, Strings.RemoveDisplay, Strings.StopDisplay(name), Strings.Remove,
            () => Session.Kiosk.PostAsync("displays/revoke", new JsonObject { ["id"] = id }))) await RefreshAsync();
    }

    private async Task AddAsync()
    {
        var name = Dialogs.Text(Strings.Name, placeholder: Strings.Auditorium);
        JsonObject? enrolled = null;
        if (!await Dialogs.FormAsync(this, Strings.AddDisplay, "", Strings.CreateCode, [name],
            async () => enrolled = await Session.Kiosk.PostAsync("displays/enroll", new JsonObject { ["name"] = name.Text }))) return;
        var address = Session.Kiosk is RemoteConnection remote ? remote.Address.ToString().TrimEnd('/') : enrolled.Text("address") ?? Strings.NetworkNeeded;
        code.Show(Ui.Card(Strings.ExternalKiosk, Strings.EnterValues),
            Value(Strings.Address, address), Value(Strings.Fingerprint, enrolled.Text("fingerprint") ?? ""), Value(Strings.SetupCode, enrolled.Text("code") ?? ""));
        expiry.Interval = TimeSpan.FromMilliseconds(enrolled.Number("ttl") ?? 60000);
        expiry.Start();
    }

    private static UIElement Value(string header, string text) => Ui.Card(header, "", new TextBlock
    {
        Text = text, FontFamily = new FontFamily("Cascadia Mono, Consolas"), IsTextSelectionEnabled = true, TextWrapping = TextWrapping.Wrap, MaxWidth = 520,
    });

    private async Task CopyLinkAsync()
    {
        var link = await Session.PairingLink!() ?? throw new KioskException(409, Strings.ConnectFirst);
        var data = new DataPackage();
        data.SetText(link);
        // A link can hold a one-time setup code, so it stays out of clipboard history and sync.
        Clipboard.SetContentWithOptions(data, new ClipboardContentOptions { IsAllowedInHistory = false, IsRoamable = false });
        Session.Notify(Strings.LinkCopied);
    }
}
