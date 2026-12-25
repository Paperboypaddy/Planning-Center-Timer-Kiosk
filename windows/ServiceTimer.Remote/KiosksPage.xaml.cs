using CommunityToolkit.WinUI.Controls;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using ServiceTimer.Controls;
using ServiceTimer.Remote;

namespace ServiceTimer.RemoteApp;

/// <summary>Paired kiosks, kiosks found on the network, and the ways to pair a new one.</summary>
public sealed partial class KiosksPage : UserControl
{
    private readonly SavedKiosks saved;
    private readonly KioskFinder finder;
    private readonly Func<SavedKiosk, string?, Task> open;
    private readonly DispatcherTimer check = new() { Interval = TimeSpan.FromSeconds(10) };

    /// <param name="open">Shows a kiosk, with the token of a setup link if there is one.</param>
    /// <param name="change">Signs out of Planning Center, or asks for the first choice again.</param>
    public KiosksPage(RemoteAccount account, SavedKiosks saved, KioskFinder finder, Func<SavedKiosk, string?, Task> open, Action change)
    {
        this.saved = saved;
        this.finder = finder;
        this.open = open;
        InitializeComponent();
        AccountCard.Header = account.Person?.Name ?? "Local only";
        AccountCard.Description = account.Person?.Church ?? "Each kiosk asks for its own username and password.";
        AccountButton.Content = account.Person != null ? "Sign out" : "Sign in…";
        AutomationProperties.SetName(AccountButton, account.Person != null ? "Sign out of Planning Center" : "Sign in with Planning Center");
        AccountButton.Click += (_, _) => change();
        AddressButton.Click += (_, _) => Attempt(ByAddressAsync);
        LinkButton.Click += (_, _) => Attempt(ByLinkAsync);
        check.Tick += (_, _) => CheckSaved();
        Loaded += (_, _) => { finder.Changed += OnFound; check.Start(); CheckSaved(); Draw(); };
        Unloaded += (_, _) => { finder.Changed -= OnFound; check.Stop(); };
        if (saved.ReadFailed) Fail("Saved kiosks could not be read on this Windows account. Pair them again.");
    }

    public void Open(SavedKiosk kiosk) => Attempt(() => open(kiosk, null));

    private void OnFound() => DispatcherQueue.TryEnqueue(Draw);

    // Discovery can be blocked on a network, so saved addresses are tried as well.
    private void CheckSaved()
    {
        foreach (var kiosk in saved.Items) _ = CheckAsync(kiosk);
    }

    private async Task CheckAsync(SavedKiosk kiosk)
    {
        try { await finder.CheckAsync(kiosk.Address, kiosk.Name); }
        catch (KioskException) { }
    }

    private void Draw()
    {
        SavedSection.Visibility = saved.Items.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        SavedList.Children.Clear();
        foreach (var kiosk in saved.Items.OrderBy(item => item.Name, StringComparer.CurrentCultureIgnoreCase))
        {
            var online = finder.Addresses(kiosk.Id).Any();
            SavedList.Children.Add(Card(kiosk.Name, online ? "On this network" : "Not found yet · " + kiosk.Address.Authority,
                Button("Remove", kiosk.Name, () => RemoveAsync(kiosk)), Button("Open", kiosk.Name, () => open(kiosk, null), accent: true)));
        }

        FoundList.Children.Clear();
        foreach (var kiosk in finder.Kiosks.Where(item => saved.Find(item.Id) == null).OrderBy(item => item.Name, StringComparer.CurrentCultureIgnoreCase))
        {
            FoundList.Children.Add(Card(kiosk.Name, kiosk.Address.Authority, Button("Pair", kiosk.Name, () => PairAsync(kiosk), accent: true)));
        }
        if (FoundList.Children.Count == 0)
        {
            FoundList.Children.Add(Card(saved.Items.Count > 0 ? "No other kiosks found" : "Looking for kiosks…", "Kiosks appear here when they are on and use the same network."));
        }
    }

    private static SettingsCard Card(string header, string description, params Button[] buttons)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        foreach (var button in buttons) row.Children.Add(button);
        return new SettingsCard { Header = header, Description = description, Content = row };
    }

    private Button Button(string text, string subject, Func<Task> action, bool accent = false)
    {
        var button = new Button { Content = text };
        if (accent) button.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        AutomationProperties.SetName(button, text + " " + subject);
        button.Click += (_, _) => Attempt(action);
        return button;
    }

    private async Task RemoveAsync(SavedKiosk kiosk)
    {
        if (!await Dialogs.ConfirmAsync(this, "Remove this kiosk?", kiosk.Name + " must be paired again before you can control it from this computer.", "Remove")) return;
        saved.Remove(kiosk.Id);
        Draw();
    }

    private async Task ByAddressAsync()
    {
        var address = Dialogs.Text("Kiosk name or IP address", placeholder: "192.168.1.20", max: 260);
        KioskEndpoint? kiosk = null;
        if (await Dialogs.FormAsync(this, "Connect by address", "", "Connect", [address], async () =>
        {
            var url = Read(() => KioskAddress.Parse(address.Text));
            kiosk = await finder.CheckAsync(url, url.Host);
        })) await PairAsync(kiosk!);
    }

    private async Task ByLinkAsync()
    {
        var text = Dialogs.Text("Pairing link", placeholder: "servicetimer://pair?…", max: 2048);
        PairLink? link = null;
        KioskEndpoint? kiosk = null;
        if (await Dialogs.FormAsync(this, "Connect with a pairing link", "", "Connect", [text], async () =>
        {
            link = Read(() => PairLink.Parse(text.Text));
            kiosk = await Pairing.VerifyAsync(link);
        })) await PairAsync(kiosk!, link!.SetupToken);
    }

    // The link names the kiosk's certificate, so a setup link needs no symbols.
    private async Task PairAsync(KioskEndpoint kiosk, string? setupToken = null)
    {
        var known = saved.Find(kiosk.Id);
        if (known == null && setupToken == null && !await PairDialog.ConfirmAsync(this, kiosk)) return;
        var item = known ?? new SavedKiosk(kiosk.Id, kiosk.Name, kiosk.Address, null);
        saved.Save(item with { Address = kiosk.Address });
        Draw();
        await open(item with { Address = kiosk.Address }, setupToken);
    }

    private static T Read<T>(Func<T> parse)
    {
        try { return parse(); }
        catch (FormatException error) { throw new KioskException(400, error.Message); }
    }

    private async void Attempt(Func<Task> action)
    {
        Error.IsOpen = false;
        Busy.Visibility = Visibility.Visible;
        try { await action(); }
        catch (Exception error) { Fail(KioskException.Explain(error).Message); }
        finally { Busy.Visibility = Visibility.Collapsed; }
    }

    private void Fail(string message)
    {
        Error.Message = message;
        Error.IsOpen = true;
    }
}
