using System.Text.Json.Nodes;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

public sealed partial class AccountsPage : CardPage
{
    private static readonly (string Id, string Name)[] Roles = [("admin", "Administrator"), ("operator", "Operator"), ("viewer", "Viewer")];
    private readonly StackPanel list = Group();
    private string drawn = "";

    public AccountsPage(ControlSession session)
        : base(session, "Accounts", "Administrators change settings, operators run the timer, and viewers only watch.")
    {
        Body.Children.Add(list);
        Body.Children.Add(Action("Add an account", "", "Add…", () => EditAsync(null, "operator")));
    }

    public override TimeSpan Every => TimeSpan.FromSeconds(15);

    public override async Task RefreshAsync()
    {
        var accounts = (await Session.Kiosk.GetAsync("operators")).List("accounts");
        var key = string.Join('|', accounts.Select(item => $"{item.Text("username")},{item.Text("role")},{item.Flag("primary")}"));
        if (key == drawn) return;
        drawn = key;
        list.Show(accounts.Select(item =>
        {
            var name = item.Text("username") ?? "";
            var role = item.Text("role") ?? "";
            var label = Roles.FirstOrDefault(known => known.Id == role).Name ?? role;
            return item.Flag("primary") ? Ui.Card(name, label + " · primary") : Ui.Card(name, label,
                Ui.Button("Edit", name, Session.Click(() => EditAsync(name, role))),
                Ui.Button("Remove", name, Session.Click(() => RemoveAsync(name))));
        }));
    }

    private async Task RemoveAsync(string name)
    {
        if (await Dialogs.ConfirmAsync(this, "Remove this account?", name + " is signed out everywhere.", "Remove",
            () => Session.Kiosk.PostAsync("operators/remove", new JsonObject { ["username"] = name }))) await RefreshAsync();
    }

    private async Task EditAsync(string? name, string role)
    {
        var username = Dialogs.Text("Username");
        var password = Dialogs.Password(name == null ? "Password" : "New password (leave empty to keep)");
        var picker = new ComboBox { Header = "Role", ItemsSource = Roles.Select(item => item.Name).ToList(), SelectedIndex = Array.FindIndex(Roles, item => item.Id == role) };
        AutomationProperties.SetName(picker, "Role");
        if (await Dialogs.FormAsync(this, name == null ? "Add an account" : "Edit " + name, "", "Save", name == null ? [username, picker, password] : [picker, password], () =>
        {
            var body = new JsonObject { ["username"] = name ?? username.Text.Trim(), ["role"] = Roles[Math.Max(0, picker.SelectedIndex)].Id };
            if (password.Password != "" || name == null) body["password"] = password.Password;
            return Session.Kiosk.PostAsync("operators", body);
        })) await RefreshAsync();
    }
}
