using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

public sealed partial class ServicesPage : CardPage
{
    private readonly StackPanel saved = Group();
    private readonly StackPanel upcoming = Group();

    public ServicesPage(ControlSession session) : base(session, Strings.Services)
    {
        Body.Children.Add(Section(Strings.Saved));
        Body.Children.Add(saved);
        Body.Children.Add(Section(Strings.Add));
        Body.Children.Add(Action(Strings.FromPlanningCenter, Strings.UpcomingDescription, Strings.BrowsePlans, BrowseAsync, accent: true));
        Body.Children.Add(upcoming);
        Body.Children.Add(Section(Strings.Screens));
        Body.Children.Add(Action(Strings.ClearScreens, Strings.UnloadService, Strings.Clear, async () =>
        {
            await session.Kiosk.PostAsync("deselect", session.State.ServiceCommand());
            await session.RefreshStateAsync();
        }));
    }

    public override void Update()
    {
        var services = Session.State.Services;
        saved.Show(services.Count == 0 ? [Ui.Card(Strings.NoServices, Strings.AddFromPlanningCenter)] : services.Select(service =>
            Ui.Card(service.Name, service.Id == Session.State.ActiveServiceId ? Strings.PlanLoaded(service.PlanId) : Strings.Plan(service.PlanId),
                Ui.Button(Strings.Remove, service.Name, Session.Click(() => RemoveAsync(service))))));
    }

    private async Task RemoveAsync(SavedService service)
    {
        var command = Session.State.ServiceCommand(service);
        if (await Dialogs.ConfirmAsync(this, Strings.RemoveService, Strings.ServiceKept(service.Name), Strings.Remove,
            () => Session.Kiosk.PostAsync("services/remove", command))) await Session.RefreshStateAsync();
    }

    private async Task BrowseAsync()
    {
        upcoming.Show(Ui.Card(Strings.LoadingPlans, "", new ProgressRing { IsActive = true, Width = 20, Height = 20 }));
        IReadOnlyList<UpcomingPlan> plans;
        try { plans = await Plans.UpcomingAsync(Session.Kiosk); }
        catch
        {
            upcoming.Children.Clear();
            throw;
        }
        if (plans.Count == 0)
        {
            upcoming.Show(Ui.Card(Strings.NoPlans, Strings.NoPlansDescription));
            return;
        }

        var boxes = plans.Select(plan =>
        {
            var box = new CheckBox { MinWidth = 0, IsEnabled = !plan.Added, IsChecked = plan.Added, Tag = plan.Id };
            AutomationProperties.SetName(box, plan.Name);
            return box;
        }).ToList();
        var add = new Button { Content = Strings.AddSelected, Style = Ui.Resource<Style>("AccentButtonStyle"), HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
        add.Click += Session.Click(async () =>
        {
            var ids = boxes.Where(box => box.IsEnabled && box.IsChecked == true).Select(box => (string)box.Tag).ToList();
            if (ids.Count == 0) throw new KioskException(400, Strings.SelectPlan);
            var added = await Plans.ImportAsync(Session.Kiosk, ids);
            Session.Notify(added == 1 ? Strings.ServiceAdded : Strings.ServicesAdded(added));
            upcoming.Children.Clear();
            await Session.RefreshStateAsync();
        });
        add.Visibility = Ui.Visible(plans.Any(plan => !plan.Added));
        upcoming.Show([.. plans.Select((plan, at) => Ui.Card(plan.Name, plan.Added ? Strings.AlreadyAdded(plan.When) : plan.When, boxes[at])), add]);
    }
}
