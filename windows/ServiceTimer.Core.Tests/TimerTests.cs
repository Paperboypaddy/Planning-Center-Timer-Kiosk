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
    public void Modes_offer_every_service_time()
    {
        var timer = Timer();
        Assert.Equal(3, timer.Modes.Count);
        Assert.Equal("duration", timer.Mode.Mode);
        Assert.Single(Timer().Modes, mode => mode.Label.StartsWith("Follow the clock"));
        Assert.Equal("schedule", Timer(""","schedule":"t1" """).Mode.Action);
    }

    [Fact]
    public void A_command_names_the_revision_it_was_based_on()
    {
        var command = Timer(index: 1).Command("jump", new() { ["index"] = 0 });
        Assert.Equal("r1", command.Text("revision"));
        Assert.Equal(1, command.Number("indexAtClick"));
        Assert.Equal(0, command.Number("index"));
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
        var display = DisplaySnapshot.Parse(
            """{"now":1000,"active":true,"title":"Welcome","deadline":62000,"warning":30,"symbols":"🍎 🍌","symbolsTtl":5000,"view":{"screen":"timer","message":"Full item length","overtime":"Overtime"}}""");
        Assert.Equal(new DisplayFrame("01:01", Tone.Normal, "Full item length", "🍎 🍌"), display.Frame(0));
        Assert.Equal(new DisplayFrame("00:30", Tone.Warning, "Full item length", null), display.Frame(31000));
        Assert.Equal(new DisplayFrame("+00:01", Tone.Danger, "Overtime", null), display.Frame(62000));
        Assert.True(display.SameTimer(display with { Now = 2000 }));
        Assert.False(display.SameTimer(display with { Deadline = null }));
    }

    [Fact]
    public void Symbols_match_the_phone_and_tv_apps()
    {
        // From symbols() in server/pairing.js for the certificate bytes 1, 2, 3.
        Assert.Equal("🍔 🐘 🐰 🎁 🦁", PairingSymbols.For([1, 2, 3], Convert.ToBase64String([.. Enumerable.Repeat((byte)7, 32)])));
    }

    [Fact]
    public void Qr_codes_have_no_border()
    {
        var code = new QrModules("servicetimer://pair");
        Assert.True(code[0, 0] && code[code.Size - 1, 0] && code[0, code.Size - 1]);
        Assert.Equal(1, code.Size % 4);
    }
}
