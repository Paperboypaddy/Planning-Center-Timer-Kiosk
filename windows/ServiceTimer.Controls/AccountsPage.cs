using System.Text.Json.Nodes;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

public sealed partial class AccountsPage : CardPage
{
    private static readonly (string Id, string Name)[] Roles = [("admin", "Administrator"), ("operator", "Operator"), ("viewer", "Viewer")];
    private static readonly (string Id, string Name)[] Access = [.. Roles, ("none", "No access")];
    private readonly StackPanel list = Group();
    private readonly StackPanel people = Group();
    private string drawnPeople = "";
    private string drawn = "";

    public AccountsPage(ControlSession session)
        : base(session, "Accounts", "Administrators change settings, operators run the timer, and viewers only watch.")
    {
        Body.Children.Add(list);
        Body.Children.Add(Action("Add an account", "", "Add…", () => EditAsync(null, "operator")));
        Body.Children.Add(people);
    }

    public override TimeSpan Every => TimeSpan.FromSeconds(15);

    public override async Task RefreshAsync()
    {
        var answer = await Session.Kiosk.GetAsync("operators");
        ShowPeople(answer);
        var accounts = answer.List("accounts");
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

    /// <summary>Without a list, the kiosk belongs to no church yet.</summary>
    private void ShowPeople(JsonObject answer)
    {
        var known = answer.List("people").ToList();
        var key = answer["people"] == null ? "" : answer.Text("newPeople") + answer["people"]!.ToJsonString();
        if (key == drawnPeople) return;
        drawnPeople = key;
        people.Show(key == "" ? [] :
        [
            Section("Planning Center people"),
            Ui.Card("New people", "Anyone in the kiosk's church can sign in with Planning Center. They appear here after the first time. A change applies at once.",
                Choice("New people", Access[1..], answer.Text("newPeople"), null)),
            .. known.Select(person =>
            {
                var name = person.Text("name") ?? "";
                var picker = Choice(name, Access, person.Text("role"), person.Text("id"));
                picker.IsEnabled = !person.Flag("self");
                return Ui.Card(name, person.Flag("self") ? "You" : "", picker);
            }),
        ]);
    }

    /// <summary>What one person, or somebody new, may do. A new choice applies at once.</summary>
    private ComboBox Choice(string name, (string Id, string Name)[] roles, string? current, string? person)
    {
        var picker = new ComboBox { MinWidth = 160, ItemsSource = roles.Select(item => item.Name).ToList(), SelectedIndex = Array.FindIndex(roles, item => item.Id == current) };
        AutomationProperties.SetName(picker, "Access for " + name);
        picker.SelectionChanged += (_, _) => Session.Attempt(async () =>
        {
            if (picker.SelectedIndex < 0) return;
            var body = new JsonObject { ["role"] = roles[picker.SelectedIndex].Id };
            if (person != null) body["id"] = person;
            try { ShowPeople(await Session.Kiosk.PostAsync(person == null ? "operators/new-people" : "operators/people", body)); }
            catch
            {
                // Shows what the kiosk still has.
                drawnPeople = "";
                await RefreshAsync();
                throw;
            }
        });
        return picker;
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
