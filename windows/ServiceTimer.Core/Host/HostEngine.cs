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
    private readonly PresenterOutput presenter;
    private ScriptObject? checkCues;
    private V8ScriptEngine engine = null!;
    private ScriptObject invoke = null!;

    private HostEngine(HttpMessageHandler? output)
    {
        presenter = new PresenterOutput(output);
        thread = new Thread(Work) { IsBackground = true, Name = "Service Timer host" };
    }

    public static async Task<HostEngine> StartAsync(HostPlatform platform, HttpMessageHandler? output = null)
    {
        var host = new HostEngine(output);
        host.thread.Start();
        try
        {
            var language = Strings.Language;
            await host.RunAsync(() => host.Load(platform, language));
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
        // Poll on this thread even with the kiosk window closed. Slow work must
        // not accumulate a queue of old ticks.
        var next = Environment.TickCount64 + 250;
        while (!work.IsCompleted)
        {
            if (work.TryTake(out var item, (int)Math.Clamp(next - Environment.TickCount64, 0, 250))) item();
            if (Environment.TickCount64 < next || work.IsAddingCompleted) continue;
            try { checkCues?.InvokeAsFunction(); }
            catch (Exception error) { AppLog.Write("Cue check failed", error); }
            next = Environment.TickCount64 + 250;
        }
        presenter.Dispose();
        engine?.Dispose();
    }

    private bool Load(HostPlatform platform, string language)
    {
        engine = new V8ScriptEngine();
        // The script sees only the bridge functions, never the HTTP client.
        var prepare = (ScriptObject)engine.Evaluate(
            """
            (function (bridge, language, send, http) {
              globalThis.TVNativeLanguage = language;
              globalThis.TVNativeDesktop = true;
              globalThis.TVNative = Object.freeze({
                call: (method, raw) => bridge(method, raw),
                sendCue: (raw, done) => send(raw, done),
                sendHttp: (raw, done) => http(raw, done)
              });
            })
            """);
        prepare.InvokeAsFunction(new Func<string, string, string>(platform.Call), language,
            new Action<string, ScriptObject>((raw, done) => _ = SendCueAsync(raw, done)),
            new Action<string, ScriptObject>((raw, done) => _ = SendHttpAsync(platform, raw, done)));
        engine.Execute("service-timer-host.js", Source());
        checkCues = (ScriptObject)engine.Global["serviceTimerCueTick"];
        invoke = (ScriptObject)engine.Evaluate(
            """
            (function (name, raw, done, fail) {
              globalThis[name](raw).then(value => done(String(value)), () => fail());
            })
            """);
        return true;
    }

    private async Task SendCueAsync(string raw, ScriptObject done)
    {
        var sent = false;
        try { sent = await Task.Run(() => presenter.SendAsync(raw)); }
        catch (Exception error) { AppLog.Write("ProPresenter request failed", error); }
        await AnswerAsync(done, sent);
    }

    private async Task SendHttpAsync(HostPlatform platform, string raw, ScriptObject done) =>
        await AnswerAsync(done, await Task.Run(() => platform.HttpAsync(raw)));

    /// <summary>Only reenter V8 through the work queue, also after a failure.</summary>
    private async Task AnswerAsync(ScriptObject done, object value)
    {
        try { await RunAsync(() => done.InvokeAsFunction(value)); }
        catch (KioskException error) when (error.Status == 503) { } // Closing
        catch (Exception error) { AppLog.Write("Host completion failed", error); }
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
            result.SetException(new KioskException(503, Strings.KioskClosing));
        }
        return result.Task;
    }

    /// <summary>Calls a global function that returns a promise of text.</summary>
    public async Task<string> CallAsync(string function, string argument = "")
    {
        var result = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        await RunAsync(() => invoke.InvokeAsFunction(function, argument,
            new Action<string>(value => result.TrySetResult(value)),
            new Action(() => result.TrySetException(new KioskException(502, Strings.KioskRequestFailed)))));
        return await result.Task;
    }

    /// <summary>Calls a global function that returns text at once.</summary>
    public Task<string> CallNowAsync(string function, string argument) =>
        RunAsync(() => (string)((ScriptObject)engine.Global[function]).InvokeAsFunction(argument));

    public void Dispose()
    {
        if (!work.IsAddingCompleted) work.CompleteAdding();
        // It is a background thread, so quitting does not need to wait for it.
        if (Thread.CurrentThread != thread) thread.Join(TimeSpan.FromSeconds(3));
    }
}
