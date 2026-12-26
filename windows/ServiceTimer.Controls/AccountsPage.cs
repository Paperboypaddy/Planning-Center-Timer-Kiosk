using System.Text.Json.Nodes;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

public sealed partial class AccountsPage : CardPage
{
    private static readonly (string Id, string Name)[] Roles = [("admin", Strings.Administrator), ("operator", Strings.Operator), ("viewer", Strings.Viewer)];
    private static readonly (string Id, string Name)[] Access = [.. Roles, ("none", Strings.NoAccess)];
    private readonly StackPanel list = Group();
    private readonly StackPanel people = Group();
    private string drawnPeople = "";
    private string drawn = "";

    public AccountsPage(ControlSession session)
        : base(session, Strings.Accounts, Strings.AccountsDescription)
    {
        Body.Children.Add(list);
        Body.Children.Add(Action(Strings.AddAccount, "", Strings.AddMore, () => EditAsync(null, "operator")));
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
            return item.Flag("primary") ? Ui.Card(name, Strings.PrimaryRole(label)) : Ui.Card(name, label,
                Ui.Button(Strings.Edit, name, Session.Click(() => EditAsync(name, role))),
                Ui.Button(Strings.Remove, name, Session.Click(() => RemoveAsync(name))));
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
            Section(Strings.People),
            Ui.Card(Strings.NewPeople, Strings.NewPeopleDescription,
                Choice(Strings.NewPeople, Access[1..], answer.Text("newPeople"), null)),
            .. known.Select(person =>
            {
                var name = person.Text("name") ?? "";
                var picker = Choice(name, Access, person.Text("role"), person.Text("id"));
                picker.IsEnabled = !person.Flag("self");
                return Ui.Card(name, person.Flag("self") ? Strings.You : "", picker);
            }),
        ]);
    }

    /// <summary>What one person, or somebody new, may do. A new choice applies at once.</summary>
    private ComboBox Choice(string name, (string Id, string Name)[] roles, string? current, string? person)
    {
        var picker = new ComboBox { MinWidth = 160, ItemsSource = roles.Select(item => item.Name).ToList(), SelectedIndex = Array.FindIndex(roles, item => item.Id == current) };
        AutomationProperties.SetName(picker, Strings.AccessFor(name));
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
        if (await Dialogs.ConfirmAsync(this, Strings.RemoveAccount, Strings.SignedOutEverywhere(name), Strings.Remove,
            () => Session.Kiosk.PostAsync("operators/remove", new JsonObject { ["username"] = name }))) await RefreshAsync();
    }

    private async Task EditAsync(string? name, string role)
    {
        var username = Dialogs.Text(Strings.Username);
        var password = Dialogs.Password(name == null ? Strings.Password : Strings.NewPassword);
        var picker = new ComboBox { Header = Strings.Role, ItemsSource = Roles.Select(item => item.Name).ToList(), SelectedIndex = Array.FindIndex(Roles, item => item.Id == role) };
        AutomationProperties.SetName(picker, Strings.Role);
        if (await Dialogs.FormAsync(this, name == null ? Strings.AddAccount : Strings.EditAccount(name), "", Strings.Save, name == null ? [username, picker, password] : [picker, password], () =>
        {
            var body = new JsonObject { ["username"] = name ?? username.Text.Trim(), ["role"] = Roles[Math.Max(0, picker.SelectedIndex)].Id };
            if (password.Password != "" || name == null) body["password"] = password.Password;
            return Session.Kiosk.PostAsync("operators", body);
        })) await RefreshAsync();
    }
}
