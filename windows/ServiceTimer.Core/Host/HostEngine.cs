using System.Collections.Concurrent;
using System.Text;
using Microsoft.ClearScript;
using Microsoft.ClearScript.V8;

namespace ServiceTimer.Host;

/// <summary>Runs the bundled JavaScript host on one thread for its whole life.</summary>
internal sealed class HostEngine : IDisposable
{
    private readonly BlockingCollection<Action> work = [];
    private readonly Thread thread;
    private V8ScriptEngine engine = null!;
    private ScriptObject invoke = null!;

    private HostEngine() => thread = new Thread(Work) { IsBackground = true, Name = "Service Timer host" };

    public static async Task<HostEngine> StartAsync(HostPlatform platform)
    {
        var host = new HostEngine();
        host.thread.Start();
        try
        {
            await host.RunAsync(() => host.Load(platform));
            return host;
        }
        catch
        {
            host.Dispose();
            throw;
        }
    }

    private void Work()
    {
        foreach (var item in work.GetConsumingEnumerable()) item();
        engine?.Dispose();
    }

    private bool Load(HostPlatform platform)
    {
        engine = new V8ScriptEngine();
        // The script sees one function of ours and nothing else of .NET.
        var prepare = (ScriptObject)engine.Evaluate(
            """
            (function (bridge) {
              globalThis.TVNativeDesktop = true;
              globalThis.TVNative = Object.freeze({ call: (method, raw) => bridge(method, raw) });
            })
            """);
        prepare.InvokeAsFunction(new Func<string, string, string>(platform.Call));
        engine.Execute("service-timer-host.js", Source());
        invoke = (ScriptObject)engine.Evaluate(
            """
            (function (name, raw, done, fail) {
              globalThis[name](raw).then(value => done(String(value)), () => fail());
            })
            """);
        return true;
    }

    private static string Source()
    {
        using var stream = typeof(HostEngine).Assembly.GetManifestResourceStream("service-timer-host.js")
            ?? throw new InvalidOperationException("The host bundle is missing.");
        using var reader = new StreamReader(stream, Encoding.UTF8);
        return reader.ReadToEnd();
    }

    private Task<T> RunAsync<T>(Func<T> action)
    {
        var result = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            work.Add(() =>
            {
                try { result.SetResult(action()); }
                catch (Exception error) { result.SetException(error); }
            });
        }
        catch (InvalidOperationException)
        {
            result.SetException(new KioskException(503, "The kiosk is closing."));
        }
        return result.Task;
    }

    /// <summary>Calls a global function that returns a promise of text.</summary>
    public async Task<string> CallAsync(string function, string argument = "")
    {
        var result = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        await RunAsync(() => invoke.InvokeAsFunction(function, argument,
            new Action<string>(value => result.TrySetResult(value)),
            new Action(() => result.TrySetException(new KioskException(502, "Could not complete the kiosk request.")))));
        return await result.Task;
    }

    /// <summary>Calls a global function that returns text at once.</summary>
    public Task<string> CallNowAsync(string function, string argument) =>
        RunAsync(() => (string)((ScriptObject)engine.Global[function]).InvokeAsFunction(argument));

    public void Dispose()
    {
        if (!work.IsAddingCompleted) work.CompleteAdding();
        // A request to Planning Center may hold the thread for a while. It is a
        // background thread, so quitting does not need to wait for it.
        if (Thread.CurrentThread != thread) thread.Join(TimeSpan.FromSeconds(3));
    }
}
