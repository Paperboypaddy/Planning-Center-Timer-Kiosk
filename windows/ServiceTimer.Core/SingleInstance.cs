namespace ServiceTimer;

/// <summary>Lets one copy of an app run; later copies ask it to show itself.</summary>
public sealed class SingleInstance : IDisposable
{
    private readonly Mutex mutex;
    private readonly EventWaitHandle signal;
    private RegisteredWaitHandle? waiting;

    /// <summary>False when another copy already runs. That copy has been signalled.</summary>
    public bool IsFirst { get; }

    public SingleInstance(string name)
    {
        signal = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\" + name + ".Show");
        mutex = new Mutex(true, @"Local\" + name, out var created);
        IsFirst = created;
        if (!created) signal.Set();
    }

    public void OnShow(Action show) =>
        waiting = ThreadPool.RegisterWaitForSingleObject(signal, (_, _) => show(), null, Timeout.Infinite, executeOnlyOnce: false);

    public void Dispose()
    {
        waiting?.Unregister(null);
        signal.Dispose();
        mutex.Dispose();
    }
}
