using System.Text.Json.Nodes;

namespace ServiceTimer.Tests;

public class PresenterCueTests
{
    private static JsonObject Snapshot() => Json.ParseObject("""
        {"revision":"playback","items":[{"id":"9","title":"Welcome"}],"capabilities":{"cues":1},
         "automation":{"revision":"run:settings","configured":true,"enabled":true,
          "next":{"at":1700000000000,"cue":{"itemId":"9","action":"macro","value":"Intro"}},
          "recent":[{"status":"sent","cue":{"action":"macro","value":"Done"}},
                    {"status":"failed","cue":{"action":"stage","value":"Wrap up"}},
                    {"status":"missed","cue":{"action":"clear"}}]}}
        """)!;

    [Fact]
    public void Timer_shows_predictions_and_failures_and_uses_the_cue_revision()
    {
        using var locale = new TestLanguage("en-US");
        var data = Snapshot();
        var status = new TimerState(data).Automation!;
        Assert.Contains("Welcome · Macro Intro", status.Next);
        Assert.Contains("Failed · Stage message · Wrap up", status.Problems);
        Assert.Contains("Missed · Clear stage message", status.Problems);
        Assert.DoesNotContain("Done", status.Problems);
        Assert.Equal("run:settings", status.Toggle().Text("revision"));
        Assert.False(status.Toggle().Flag("enabled"));
        data["automation"]!["enabled"] = false;
        Assert.True(new TimerState(data).Automation!.Toggle().Flag("enabled"));
    }

    [Fact]
    public void Spanish_handoffs_and_cues_preserve_names_ids_and_wire_values()
    {
        using var locale = new TestLanguage("es-MX");
        var data = Snapshot();
        data["control"] = Json.ParseObject("""{"revision":"c","enabled":true,"holder":"Start {0}","mine":false}""");
        data["variance"] = Json.ParseObject("""{"varianceMs":0,"predictedFinishAt":120000}""");
        var timer = new TimerState(data);
        Assert.StartsWith("En horario", timer.VarianceText(0));
        Assert.Equal("Start {0} tiene el control", timer.Control!.Status);
        Assert.Equal("release", timer.Control.Handoff(readOnly: false, admin: true));
        var status = timer.Automation!;
        Assert.Contains("Welcome · Macro de ProPresenter Intro", status.Next);
        Assert.Contains("Error al enviar · Mensaje para el escenario · Wrap up", status.Problems);
        Assert.Contains("Señal omitida · Borrar mensaje del escenario", status.Problems);
        Assert.Equal("run:settings", status.Toggle().Text("revision"));
        var cue = Json.ParseObject("""{"action":"timerStart","value":"Start_1"}""")!;
        Assert.Equal("Iniciar temporizador Start_1", PresenterCues.ActionLabel(cue));
        Assert.Equal("timerStart", cue.Text("action"));
    }

    [Fact]
    public void Timer_actions_identify_the_timer_in_the_list_and_predictions()
    {
        using var locale = new TestLanguage("en-US");
        var data = Snapshot();
        var cue = data.Child("automation").Child("next").Child("cue")!;
        cue["value"] = "Countdown_1";
        cue["action"] = "timerStart";
        Assert.Contains("Welcome · Start timer Countdown_1", new TimerState(data).Automation!.Next);
        cue["action"] = "timerStop";
        Assert.Equal("Stop timer Countdown_1", PresenterCues.ActionLabel(cue));
    }

    [Fact]
    public void Operators_can_switch_during_a_hold_but_viewers_and_older_kiosks_cannot()
    {
        var data = Snapshot();
        data["hold"] = new JsonObject();
        var held = new TimerState(data);
        Assert.True(held.Rules(false).SwitchCues);
        Assert.True(held.Rules(false).StopCues);
        Assert.False(held.Rules(true).SwitchCues);
        Assert.False(held.Rules(true).StopCues);
        data["automation"]!["enabled"] = false;
        Assert.True(new TimerState(data).Rules(false).SwitchCues);
        Assert.False(new TimerState(data).Rules(false).StopCues);
        data["automation"]!["enabled"] = true;
        data["automation"]!["configured"] = false;
        Assert.True(new TimerState(data).Rules(false).SwitchCues);
        data["automation"]!["enabled"] = false;
        Assert.False(new TimerState(data).Rules(false).SwitchCues);
        data.Remove("capabilities");
        Assert.Null(new TimerState(data).Automation);
        Assert.False(new TimerState(data).Rules(false).SwitchCues);
    }

    [Fact]
    public void Service_edits_keep_unmatched_rules_order_and_ids()
    {
        var settings = new PresenterCues(Json.ParseObject("""
            {"serviceId":"early","revision":"run:settings","items":[{"id":"9","title":"Welcome"}],
             "cues":[{"id":"a","itemId":"9","action":"clear","when":"release"},
                     {"id":"b","itemId":"10","action":"stage","when":"hold","value":"Wait"}]}
            """)!);
        var replacement = Json.ParseObject("""{"itemId":"9","when":"start","action":"macro","value":"Intro"}""")!;
        var changed = settings.Change("a", replacement);
        Assert.Equal("early", changed.Text("serviceId"));
        Assert.Equal("run:settings", changed.Text("revision"));
        var rules = changed.List("cues");
        Assert.Equal("a", rules[0].Text("id"));
        Assert.Equal("Intro", rules[0].Text("value"));
        Assert.True(JsonNode.DeepEquals(settings.Rules[1], rules[1]));
        Assert.Equal("b", Assert.Single(settings.Change("a", null).List("cues")).Text("id"));
        var added = settings.Change(null, replacement).List("cues");
        Assert.Equal(3, added.Count);
        Assert.Null(added[2]["id"]);
        Assert.Equal("clear", settings.Rules[0].Text("action"));
    }

    [Fact]
    public void Send_now_requires_control_of_the_same_run_and_no_hold()
    {
        var settings = new PresenterCues(Json.ParseObject("""
            {"revision":"run:settings","serviceId":"s","connection":{"address":"10.0.0.1","port":1025}}
            """)!);
        var data = Snapshot();
        data["id"] = "s";
        data["automation"]!["enabled"] = false;
        Assert.True(settings.CanTest(new TimerState(data)));
        data["control"] = Json.ParseObject("""{"revision":"controller","enabled":true,"holder":"Pat","mine":false}""");
        Assert.False(settings.CanTest(new TimerState(data)));
        data["control"]!["mine"] = true;
        Assert.True(settings.CanTest(new TimerState(data)));
        data["hold"] = new JsonObject();
        Assert.False(settings.CanTest(new TimerState(data)));
        data.Remove("hold");
        data["automation"]!["revision"] = "new-run:settings";
        Assert.False(settings.CanTest(new TimerState(data)));
    }

    [Fact]
    public void Connection_and_send_now_are_bound_to_the_open_settings()
    {
        var settings = new PresenterCues(Json.ParseObject("""{"revision":"r","serviceId":"service"}""")!);
        var change = settings.Connection(" 10.1.2.3 ", 1025);
        Assert.Equal("r", change.Text("revision"));
        Assert.Equal("10.1.2.3", change.Child("connection").Text("address"));
        Assert.Equal(1025, change.Child("connection").Number("port"));
        Assert.True(JsonNode.DeepEquals(settings.Connection(null), Json.ParseObject("""{"revision":"r","connection":null}""")));
        Assert.True(JsonNode.DeepEquals(settings.Test("item"), Json.ParseObject("""{"serviceId":"service","revision":"r","id":"item"}""")));
    }
}
