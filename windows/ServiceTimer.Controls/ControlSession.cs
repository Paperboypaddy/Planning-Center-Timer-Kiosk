using Microsoft.UI.Xaml;
using ServiceTimer.Remote;

namespace ServiceTimer.Controls;

/// <summary>A control page. The shell runs it only while it is on screen.</summary>
public interface IControlPage
{
    /// <summary>How often <see cref="RefreshAsync"/> runs.</summary>
    TimeSpan Every { get; }
    Task RefreshAsync();
    /// <summary>The shared kiosk state changed.</summary>
    void Update();
    void Closed() { }
}

/// <summary>What the pages of one open kiosk share. Used on the window's thread only.</summary>
public sealed class ControlSession(IKioskConnection kiosk, AuthStatus account)
{
    public IKioskConnection Kiosk { get; } = kiosk;
    public AuthStatus Account { get; } = account;
    public KioskState State { get; private set; } = KioskState.Empty;
    public PlanningCenterStatus PlanningCenter { get; private set; } = new(false, null, false);

    /// <summary>Operators run the timer and viewers watch. Only administrators see other pages.</summary>
    public bool IsAdministrator => Kiosk.IsLocal || Account.Role == "admin";
    public bool ReadOnly => !Kiosk.IsLocal && Account.Role == "viewer";

    /// <summary>The kiosk's own window can offer its pairing link for copying.</summary>
    public Func<Task<string?>>? PairingLink { get; init; }

    public event Action? StateChanged;
    public event Action<string, bool>? Notified;
    public event Action<KioskException>? Failed;

    /// <summary>Shows a short message. Errors stay longer.</summary>
    public void Notify(string text, bool error = false) => Notified?.Invoke(text, error);

    public async Task RefreshStateAsync()
    {
        var state = await KioskState.LoadAsync(Kiosk);
        var planningCenter = IsAdministrator ? await Plans.StatusAsync(Kiosk) : PlanningCenter;
        if (state.SameAs(State) && planningCenter == PlanningCenter) return;
        (State, PlanningCenter) = (state, planningCenter);
        StateChanged?.Invoke();
    }

    /// <summary>Runs what a button does and shows its error, if any.</summary>
    public async void Attempt(Func<Task> action)
    {
        try { await action(); }
        catch (OperationCanceledException) { }
        catch (Exception error) { Fail(KioskException.Explain(error)); }
    }

    public void Fail(KioskException error)
    {
        if (Failed is { } failed) failed(error);
        else Notify(error.Message, true);
    }

    public RoutedEventHandler Click(Func<Task> action) => (_, _) => Attempt(action);
}
