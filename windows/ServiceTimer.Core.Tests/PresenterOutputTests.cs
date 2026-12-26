using System.Net;
using System.Text.Json.Nodes;
using ServiceTimer.Host;

namespace ServiceTimer.Tests;

public class PresenterOutputTests
{
    private sealed class RecordingHandler : HttpMessageHandler
    {
        public HttpStatusCode Response { get; set; } = HttpStatusCode.NoContent;
        public List<string> Requests { get; } = [];
        public bool WaitForTimeout { get; init; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel)
        {
            Assert.Empty(request.Headers);
            var body = "";
            if (request.Content != null)
            {
                Assert.Equal("text/plain; charset=utf-8", request.Content.Headers.ContentType?.ToString());
                body = await request.Content.ReadAsStringAsync(cancel);
            }
            Requests.Add($"{request.Method} {request.RequestUri} {body}");
            if (WaitForTimeout) await Task.Delay(Timeout.Infinite, cancel);
            return new HttpResponseMessage(Response);
        }
    }

    private const string Macro = "/v1/macro/A_1-b/trigger";
    private const string Stage = "/v1/stage/message";
    private static string Request(string method, string path, string body = "", string address = "192.168.1.2", int port = 1025) =>
        new JsonObject
        {
            ["method"] = method, ["path"] = path, ["body"] = body, ["address"] = address, ["port"] = port,
            ["headers"] = new JsonObject { ["Authorization"] = "synthetic", ["Cookie"] = "synthetic" },
        }.ToJsonString();

    [Fact]
    public async Task Sends_only_the_expected_method_and_message_and_accepts_only_success()
    {
        var fake = new RecordingHandler();
        using var output = new PresenterOutput(fake);
        Assert.True(await output.SendAsync(Request("GET", Macro)));
        Assert.True(await output.SendAsync(Request("PUT", Stage, "Act II 🎭", "10.0.0.1", 1)));
        Assert.True(await output.SendAsync(Request("DELETE", Stage, address: "172.16.0.1", port: 65535)));
        Assert.Equal([
            "GET http://192.168.1.2:1025/v1/macro/A_1-b/trigger ",
            "PUT http://10.0.0.1:1/v1/stage/message Act II 🎭",
            "DELETE http://172.16.0.1:65535/v1/stage/message "
        ], fake.Requests);
        fake.Response = HttpStatusCode.Redirect;
        Assert.False(await output.SendAsync(Request("GET", Macro)));
        fake.Response = HttpStatusCode.BadRequest;
        Assert.False(await output.SendAsync(Request("GET", Macro)));
        Assert.Equal(5, fake.Requests.Count);
    }

    [Fact]
    public async Task Only_start_and_stop_are_supported_for_timer_ids()
    {
        var fake = new RecordingHandler();
        using var output = new PresenterOutput(fake);
        var id = "A_1-" + new string('b', 76);
        var path = $"/v1/timer/{id}/start";
        Assert.True(await output.SendAsync(Request("GET", path)));
        Assert.True(await output.SendAsync(Request("GET", "/v1/timer/1/stop")));
        foreach (var invalid in new[] { "", id + "x", "a/b", ".", "a?b", "a#b", "%2F", "ä" })
            Assert.False(await output.SendAsync(Request("GET", $"/v1/timer/{invalid}/start")));
        foreach (var raw in new[]
        {
            Request("GET", path, "text"), Request("GET", path + "?x"), Request("PUT", path),
            Request("GET", "/v1/timer/1/trigger"), Request("GET", "/v1/macro/1/start"),
            Request("GET", "/v1/timer/1/reset"), Request("GET", "/v1/timer/1/stop/"),
        }) Assert.False(await output.SendAsync(raw));
        Assert.Equal([
            $"GET http://192.168.1.2:1025{path} ",
            "GET http://192.168.1.2:1025/v1/timer/1/stop "
        ], fake.Requests);
    }

    [Fact]
    public async Task Rejects_noncanonical_addresses_invalid_ports_and_other_actions_before_sending()
    {
        var fake = new RecordingHandler();
        using var output = new PresenterOutput(fake);
        foreach (var address in new[] { "10.1", "010.0.0.1", "172.15.0.1", "172.32.0.1", "192.0.2.1", "127.0.0.1",
            "169.254.1.1", "::ffff:10.1.1.1", "example.test", "10.0.0.1:80", "10.0.0.1@host" })
            Assert.False(await output.SendAsync(Request("GET", Macro, address: address)));
        foreach (var raw in new[]
        {
            Request("GET", Macro, port: 0), Request("GET", Macro, port: 65536), Request("GET", Macro).Replace("1025", "1.5"),
            Request("GET", Stage), Request("GET", Macro, "text"), Request("GET", Macro + "?x"), Request("GET", "/v1/macro/../trigger"),
            Request("POST", Stage), Request("PUT", Stage, " "), Request("PUT", Stage, new string('a', 181)),
            Request("PUT", Macro, "text"), Request("DELETE", Stage, "text"),
        }) Assert.False(await output.SendAsync(raw));
        Assert.Empty(fake.Requests);
    }

    [Fact]
    public async Task Cancels_a_stalled_output_without_retry()
    {
        var fake = new RecordingHandler { WaitForTimeout = true };
        using var output = new PresenterOutput(fake);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => output.SendAsync(Request("GET", Macro)).WaitAsync(TimeSpan.FromSeconds(6)));
        Assert.Single(fake.Requests);
    }
}
