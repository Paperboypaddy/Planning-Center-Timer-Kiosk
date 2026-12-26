namespace ServiceTimer.Tests;

public class TimerTests
{
    private static TimerState Timer(string extra = "", int index = 0) => new(Json.ParseObject(
        $$"""
        {"revision":"r1","id":"a","name":"Sunday","index":{{index}},"now":1000,"deadline":null,"remaining":60000,"warning":60,"showNext":true,"canSchedule":true,
         "timingMode":"duration","planTimeId":"t1","times":[{"id":"t1","startsAt":"2026-12-25T09:00:00Z"}],
         "items":[{"title":"Welcome","seconds":60},{"title":"Message","seconds":300}]{{extra}}}
        """)!);

    [Theory]
    [InlineData(300000, "05:00")]
    [InlineData(59001, "01:00")]
    [InlineData(-1, "00:00")]
    [InlineData(-1000, "+00:01")]
    [InlineData(3723000, "1:02:03")]
    [InlineData(-3600000, "+1:00:00")]
    public void Clock_matches_the_other_kiosks(double ms, string text) => Assert.Equal(text, TimeText.Clock(ms));

    [Fact]
    public void Rules_follow_position_hold_role_and_mode()
    {
        var first = Timer().Rules(false);
        Assert.True(first.Play && first.Next && first.Adjust && first.Hold && first.Mode);
        Assert.False(first.Back || first.Undo);
        Assert.True(Timer(index: 1).Rules(false) is { Back: true, Next: false });

        var held = Timer(""","hold":{"at":1,"by":"x"},"canUndo":false""").Rules(false);
        Assert.False(held.Play || held.Next || held.Load || held.Jump || held.Mode || held.Reset);
        Assert.True(held.Hold && held.Cue && held.Display);

        var viewer = Timer(""","canUndo":true""").Rules(readOnly: true);
        Assert.False(viewer.Play || viewer.Next || viewer.Load || viewer.Hold || viewer.Cue || viewer.Display || viewer.Undo || viewer.Mode);

        Assert.False(new TimerState(Json.ParseObject("""{"revision":"r1"}""")!).Rules(false).Play);
    }

    [Fact]
    public void Only_the_controller_can_load_a_service_and_the_control_revision_is_separate()
    {
        var control = Json.ParseObject("""{"revision":"control-1","enabled":true,"holder":null,"mine":false}""")!;
        var data = new System.Text.Json.Nodes.JsonObject { ["revision"] = "playback-1", ["control"] = control };
        var timer = new TimerState(data);
        Assert.False(timer.Loaded || timer.Rules(false).Load);
        Assert.Equal("take", timer.Control!.Handoff(readOnly: false, admin: false));
        Assert.Null(timer.Control.Handoff(readOnly: true, admin: false));
        var command = timer.Control.Command("take");
        Assert.Equal("take", command.Text("action"));
        Assert.Equal("control-1", command.Text("revision"));
        Assert.Equal("playback-1", timer.Revision);
        control["mine"] = true;
        Assert.True(new TimerState(data).Rules(false).Load);
        control["mine"] = false;
        control["enabled"] = false;
        var shared = new TimerState(data);
        Assert.True(shared.Rules(false).Load);
        Assert.Null(shared.Control!.Handoff(readOnly: false, admin: true));
        data.Remove("control");
        Assert.True(new TimerState(data).Rules(false).Load);
    }

    [Fact]
    public void A_different_controller_blocks_playback_and_shortcuts_but_keeps_emergency_actions()
    {
        using var locale = new TestLanguage("en-US");
        const string other = """
            ,"control":{"revision":"c","enabled":true,"holder":"Pat","mine":false},
             "capabilities":{"cues":1},"automation":{"revision":"r","enabled":true},"canUndo":true
            """;
        var timer = Timer(other);
        Assert.Equal("Pat has control", timer.Control!.Status);
        Assert.Null(timer.Control.Handoff(readOnly: false, admin: false));
        Assert.Equal("release", timer.Control.Handoff(readOnly: false, admin: true));
        var rules = timer.Rules(false);
        Assert.False(rules.Load || rules.Play || rules.Next || rules.Jump || rules.Adjust || rules.Reset ||
            rules.Undo || rules.Cue || rules.Display || rules.Mode);
        Assert.True(rules.Hold && rules.StopCues && rules.SwitchCues);
        Assert.False(timer.Rules(true).Hold || timer.Rules(true).StopCues);
        Assert.False(Timer(other + ""","hold":{"at":1000}""").Rules(false).Hold);
        Assert.Null(Shortcuts.Action(ShortcutKey.Space, KeyboardFocus.Free, timer, false));
        Assert.Null(Shortcuts.Action(ShortcutKey.Right, KeyboardFocus.Free, timer, false));
    }

    [Fact]
    public void An_operator_can_release_their_own_control_and_enable_cues()
    {
        using var locale = new TestLanguage("en-US");
        const string status = """
            ,"control":{"revision":"c","enabled":true,"holder":"Pat","mine":true},
             "capabilities":{"cues":1},"automation":{"revision":"r","enabled":false,"configured":true}
            """;
        var timer = Timer(status);
        Assert.Equal("You have control", timer.Control!.Status);
        Assert.Equal("release", timer.Control.Handoff(readOnly: false, admin: false));
        Assert.True(timer.Rules(false).Play && timer.Rules(false).SwitchCues);
        Assert.False(timer.Rules(true).Play || timer.Rules(true).SwitchCues);
        Assert.False(Timer(status.Replace("\"mine\":true", "\"mine\":false")).Rules(false).SwitchCues);
    }

    [Fact]
    public void Modes_offer_every_service_time()
    {
        var timer = Timer();
        Assert.Equal(3, timer.Modes.Count);
        Assert.Equal("duration", timer.Mode.Mode);
        Assert.Single(Timer().Modes, mode => mode.Label.StartsWith(Strings.FollowClock("")));
        Assert.Equal("schedule", Timer(""","schedule":"t1" """).Mode.Action);
    }

    [Fact]
    public void Paused_time_only_moves_a_full_length_estimate()
    {
        var estimated = Timer(""","variance":{"predictedFinishAt":100000,"varianceMs":20000,"estimated":true}""");
        var finished = Timer(""","variance":{"predictedFinishAt":100000,"varianceMs":20000,"estimated":false}""");
        var anchored = new TimerState(Json.ParseObject("""
            {"timingMode":"schedule","variance":{"predictedFinishAt":100000,"varianceMs":20000,"estimated":true}}
            """)!);
        Assert.NotEqual(estimated.VarianceText(0), estimated.VarianceText(60_000));
        Assert.Equal(finished.VarianceText(0), finished.VarianceText(60_000));
        Assert.Equal(anchored.VarianceText(0), anchored.VarianceText(60_000));
    }

    [Fact]
    public void Repeated_local_hours_and_weekly_starts_have_distinct_labels()
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("Eastern Standard Time");
        var first = new DateTimeOffset(2026, 11, 1, 5, 30, 0, TimeSpan.Zero);
        var later = first.AddHours(1);
        Assert.EndsWith("UTC-04:00", TimerState.ServiceTime(first, zone));
        Assert.EndsWith("UTC-05:00", TimerState.ServiceTime(later, zone));
        Assert.NotEqual(TimerState.ServiceTime(later, zone), TimerState.ServiceTime(later.AddDays(7), zone));
    }

    [Fact]
    public void Only_selectable_times_appear_in_the_picker()
    {
        var timer = new TimerState(Json.ParseObject("""
            {"canSchedule":true,"times":[{"id":"bad","startsAt":"unknown"},{"startsAt":"2026-11-01T05:30:00Z"},
              {"id":"valid","startsAt":"2026-11-01T06:30:00Z"}]}
            """)!);
        Assert.Equal(3, timer.Modes.Count);
        Assert.All(timer.Modes.Skip(1), mode => Assert.Equal("valid", mode.TimeId));
    }

    [Fact]
    public void A_command_names_the_revision_it_was_based_on()
    {
        var command = Timer(index: 1).Command("jump", new() { ["index"] = 0 });
        Assert.Equal("r1", command.Text("revision"));
        Assert.Equal(1, command.Number("indexAtClick"));
        Assert.Equal(0, command.Number("index"));
    }

    [Fact]
    public void A_paused_countdown_stays_fixed_while_its_estimated_finish_slips()
    {
        using var locale = new TestLanguage("en-US");
        var timer = Timer(""","variance":{"varianceMs":-2000,"predictedFinishAt":1730000000000}""");
        Assert.Equal(60000, timer.Left(3000));
        Assert.Equal("Paused", timer.PhaseFor(timer.Left(3000)));
        Assert.StartsWith("00:02 ahead", timer.VarianceText(0));
        Assert.StartsWith("On schedule", timer.VarianceText(2000));
        Assert.StartsWith("00:01 behind", timer.VarianceText(3000));
    }

    [Fact]
    public void Following_the_clock_before_the_first_item_uses_the_pre_service_deadline()
    {
        using var locale = new TestLanguage("en-US");
        var timer = new TimerState(Json.ParseObject("""
            {"revision":"r1","items":[{"title":"Doors","pre":true,"seconds":30}],"index":-1,
             "now":50000,"deadline":51000,"warning":0,"showNext":false,
             "timingMode":"schedule","schedule":"s1","planTimeId":"s1","canSchedule":true,
             "times":[{"id":"s1","startsAt":"2026-12-25T09:00:00Z"}],
             "variance":{"varianceMs":0,"predictedFinishAt":1730000000000}}
            """)!);
        Assert.Equal("Pre-service starts in", timer.Title);
        Assert.False(timer.ShowNext);
        Assert.Equal("schedule", timer.Mode.Action);
        Assert.True(timer.Rules(false) is { Next: true, Back: false, Reset: false, Adjust: false });
        Assert.Equal("pause", Shortcuts.Action(ShortcutKey.Space, KeyboardFocus.Free, timer, false));
        Assert.Equal(1, timer.Left(999));
        Assert.Equal(Tone.Normal, timer.ToneFor(timer.Left(999)));
        Assert.Equal(Tone.Warning, timer.ToneFor(timer.Left(1000)));
        Assert.StartsWith("On schedule", timer.VarianceText(999));
        Assert.Equal(timer.VarianceText(0), timer.VarianceText(999));
    }

    [Theory]
    [InlineData(ShortcutKey.Space, KeyboardFocus.Free, "start")]
    [InlineData(ShortcutKey.Right, KeyboardFocus.Free, "next")]
    [InlineData(ShortcutKey.Right, KeyboardFocus.Button, "next")]
    [InlineData(ShortcutKey.Space, KeyboardFocus.Button, null)]
    [InlineData(ShortcutKey.Space, KeyboardFocus.Input, null)]
    [InlineData(ShortcutKey.Right, KeyboardFocus.Input, null)]
    [InlineData(ShortcutKey.Left, KeyboardFocus.Free, null)]
    public void Shortcuts_never_fire_while_typing(ShortcutKey key, KeyboardFocus focus, string? action)
    {
        Assert.Equal(action, Shortcuts.Action(key, focus, Timer(), false));
        Assert.Null(Shortcuts.Action(key, focus, Timer(), readOnly: true));
    }

    [Fact]
    public void The_screen_counts_between_snapshots()
    {
        using var locale = new TestLanguage("en-US");
        var display = DisplaySnapshot.Parse(
            """{"now":1000,"active":true,"title":"Welcome","deadline":62000,"warning":30,"symbols":"🍎 🍌","symbolsTtl":5000,"view":{"screen":"timer","message":"Full item length","overtime":"Overtime"}}""");
        Assert.Equal(new DisplayFrame("01:01", Tone.Normal, "Full item length", "🍎 🍌", ""), display.Frame(0));
        Assert.Equal(new DisplayFrame("00:30", Tone.Warning, "Full item length", null, "Local update delayed · 31s ago"), display.Frame(31000));
        Assert.Equal(new DisplayFrame("+00:01", Tone.Danger, "Overtime", null, "Local update delayed · 62s ago"), display.Frame(62000));
        Assert.True(display.SameTimer(display with { Now = 2000 }));
        Assert.False(display.SameTimer(display with { Deadline = null }));
    }

    [Fact]
    public void A_delayed_screen_keeps_its_hold_and_recovers_the_network_detail()
    {
        using var locale = new TestLanguage("en-US");
        var held = new DisplaySnapshot
        {
            Hold = true, Remaining = 16500, Symbols = "🍎 🍌", SymbolsTtl = 5000,
            View = new DisplayView { Screen = "timer", Message = "Emergency hold", Detail = "No network" },
        };
        Assert.Equal("No network", held.Frame(2500).Detail);
        Assert.Equal(new DisplayFrame("00:17", Tone.Danger, "Emergency hold", null, "Local update delayed · 3600s ago"),
            held.Frame(3600000));
        Assert.Equal("No network", held.Frame(0).Detail);
        using (new TestLanguage("es-ES"))
        {
            Assert.Equal("Actualización local retrasada · hace 3 s", held.Frame(3999).Detail);
            Assert.Equal("No network", held.Frame(2500).Detail);
        }
    }

    [Fact]
    public void Symbols_match_the_phone_and_tv_apps()
    {
        // From symbols() in server/pairing.js for the certificate bytes 1, 2, 3.
        Assert.Equal("🍔 🐘 🐰 🎁 🦁", PairingSymbols.For([1, 2, 3], Convert.ToBase64String([.. Enumerable.Repeat((byte)7, 32)])));
    }

    [Fact]
    public void Pairing_seed_matches_the_kiosk_server()
    {
        // sha256("kiosk.phone"), as server/pairing-session.js derives it.
        Assert.Equal("BKutokGAi4PQZr4vIpQVLQSKSIIMgtkhxltBuBqORsc=", PairingSymbols.Seed("kiosk", "phone"));
    }

    [Fact]
    public void Qr_codes_have_no_border()
    {
        var code = new QrModules("servicetimer://pair");
        Assert.True(code[0, 0] && code[code.Size - 1, 0] && code[0, code.Size - 1]);
        Assert.Equal(1, code.Size % 4);
    }
}
