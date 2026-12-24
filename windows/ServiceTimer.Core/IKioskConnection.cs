using System.Text.Json.Nodes;

namespace ServiceTimer;

/// <summary>
/// The kiosk's control API. The kiosk's own window calls the host in this
/// process; the remote control calls it over pinned HTTPS. Pages are written
/// once against this.
/// </summary>
public interface IKioskConnection
{
    /// <summary>True for the kiosk's own window, which needs no account.</summary>
    bool IsLocal { get; }

    /// <param name="path">A route below /api/, such as "timer" or "pco/status".</param>
    /// <exception cref="KioskException">The kiosk refused or could not be reached.</exception>
    Task<JsonObject> SendAsync(HttpMethod method, string path, JsonObject? body = null, CancellationToken cancel = default);
}

public static class KioskConnectionExtensions
{
    public static Task<JsonObject> GetAsync(this IKioskConnection kiosk, string path, CancellationToken cancel = default) =>
        kiosk.SendAsync(HttpMethod.Get, path, null, cancel);

    public static Task<JsonObject> PostAsync(this IKioskConnection kiosk, string path, JsonObject? body = null, CancellationToken cancel = default) =>
        kiosk.SendAsync(HttpMethod.Post, path, body ?? [], cancel);
}

/// <summary>A message for the person, with the HTTP status it came from.</summary>
public sealed class KioskException(int status, string message, string? code = null, Exception? inner = null) : Exception(message, inner)
{
    /// <summary>0 when the kiosk could not be reached at all.</summary>
    public int Status { get; } = status;
    public string? Code { get; } = code;

    /// <summary>
    /// The kiosk no longer knows this session. A Planning Center sign-in that
    /// ended also answers 401, but with its own code.
    /// </summary>
    public bool SignedOut => Status == 401 && Code != "unauthorized";

    internal static KioskException From(int status, JsonObject? body) =>
        new(status, body.Text("error") ?? "The kiosk could not complete this request.", body.Text("code"));
}
