using System.Text.Json.Nodes;
using ServiceTimer.Controls;

namespace ServiceTimer.Tests;

public class TimerSessionTests
{
    // Compact view and full page share a session. Complete their polls in
    // either order, without relying on wall time or an actual kiosk.
    private sealed class Kiosk : IKioskConnection
    {
        public bool IsLocal => false;
        public readonly List<TaskCompletionSource<JsonObject>> Polls = [];
        public readonly List<JsonObject> Commands = [];
        public readonly List<JsonObject> CueChanges = [];
        public readonly List<JsonObject> Handoffs = [];
        public bool RejectHandoff;
        public JsonObject? NextPoll;
        public TaskCompletionSource<JsonObject> Reply = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task<JsonObject> SendAsync(HttpMethod method, string path, JsonObject? body, CancellationToken cancel)
        {
            if (path == "timer/control")
            {
                Assert.Equal(HttpMethod.Post, method);
                Handoffs.Add(Assert.IsType<JsonObject>(body));
                if (RejectHandoff) throw new KioskException(409, "Timer control changed.");
                return Task.FromResult(new JsonObject());
            }
            if (path == "cues/enabled")
            {
                Assert.Equal(HttpMethod.Post, method);
                CueChanges.Add(Assert.IsType<JsonObject>(body));
                return Task.FromResult(new JsonObject());
            }
            Assert.Equal("timer", path);
            if (method == HttpMethod.Post)
            {
                Commands.Add(Assert.IsType<JsonObject>(body));
                return Reply.Task;
            }
            Assert.Equal(HttpMethod.Get, method);
            var poll = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
            Polls.Add(poll);
            if (NextPoll != null) poll.SetResult(NextPoll);
            return poll.Task;
        }
    }

    private static JsonObject Snapshot(string revision, int index = 0) => new()
    {
        ["revision"] = revision, ["index"] = index, ["items"] = new JsonArray(),
    };

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_handoff_refreshes_after_an_older_playback_reply_even_on_conflict(bool conflict)
    {
        static JsonObject WithControl(string revision, bool mine)
        {
            var data = Snapshot(revision);
            data["control"] = new JsonObject
            {
                ["revision"] = mine ? "held" : "released", ["enabled"] = true, ["mine"] = mine,
                ["holder"] = mine ? "Pat" : null,
            };
            return data;
        }

        var kiosk = new Kiosk { NextPoll = WithControl("initial", true), RejectHandoff = conflict };
        var session = new TimerSession(kiosk);
        await session.RefreshAsync();
        var playback = session.ToggleAsync();
        var handoff = session.ChangeControlAsync(session.Timer!.Control!, "release");
        var sent = Assert.Single(kiosk.Handoffs);
        Assert.Equal("release", sent.Text("action"));
        Assert.Equal("held", sent.Text("revision"));
        Assert.False(handoff.IsCompleted);

        // The later handoff changed control without changing the timer revision.
        kiosk.NextPoll = WithControl("playing", false);
        kiosk.Reply.SetResult(WithControl("playing", true));
        await playback;
        if (conflict) Assert.Equal(409, (await Assert.ThrowsAsync<KioskException>(() => handoff)).Status);
        else await handoff;
        Assert.Equal(2, kiosk.Polls.Count);
        Assert.Equal("released", session.Timer.Control!.Revision);
        Assert.False(session.Timer.Rules(false).Play);
    }

    [Fact]
    public async Task Stopping_cues_during_playback_waits_for_a_fresh_snapshot_before_unlocking_both_windows()
    {
        static JsonObject WithCues(string revision, bool enabled)
        {
            var data = Snapshot(revision);
            data["capabilities"] = new JsonObject { ["cues"] = 1 };
            data["automation"] = new JsonObject { ["revision"] = "run:settings", ["enabled"] = enabled };
            return data;
        }

        var kiosk = new Kiosk { NextPoll = WithCues("initial", true) };
        var session = new TimerSession(kiosk);
        await session.RefreshAsync();
        var playback = session.ToggleAsync();
        var stop = session.SwitchCuesAsync();
        // The cue request goes out immediately. The other window cannot repeat it.
        var change = Assert.Single(kiosk.CueChanges);
        Assert.False(change.Flag("enabled"));
        Assert.Equal("run:settings", change.Text("revision"));
        Assert.True(session.SwitchingCues);
        await session.SwitchCuesAsync();
        Assert.Single(kiosk.CueChanges);

        // Playback was accepted before the cue change, but its response arrived later.
        kiosk.NextPoll = WithCues("playing", false);
        kiosk.Reply.SetResult(WithCues("playing", true));
        await Task.WhenAll(stop, playback).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.False(session.SwitchingCues);
        Assert.False(session.Timer!.Automation!.Enabled);
        Assert.Equal("playing", session.Timer.Revision);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Overlapping_polls_keep_the_most_recent_request_that_has_answered(bool olderFirst)
    {
        var kiosk = new Kiosk();
        var session = new TimerSession(kiosk);
        var changes = new List<int>();
        session.Changed += () => changes.Add(session.Timer!.Index);
        var early = session.RefreshAsync();
        var late = session.RefreshAsync();

        // Automatic playback can advance with no revision change.
        kiosk.Polls[olderFirst ? 0 : 1].SetResult(Snapshot("same", olderFirst ? 0 : 1));
        await (olderFirst ? early : late);
        kiosk.Polls[olderFirst ? 1 : 0].SetResult(Snapshot("same", olderFirst ? 1 : 0));
        await (olderFirst ? late : early);
        Assert.Equal(1, session.Timer!.Index);
        Assert.Equal(olderFirst ? new[] { 0, 1 } : new[] { 1 }, changes);
    }

    [Fact]
    public async Task Conflict_reloads_once_and_blocks_double_clicks_until_the_new_timer_is_visible()
    {
        var kiosk = new Kiosk();
        var session = new TimerSession(kiosk);
        var first = session.RefreshAsync();
        kiosk.Polls[0].SetResult(Snapshot("initial", 1));
        await first;
        var oldPoll = session.RefreshAsync();

        kiosk.Reply.SetException(new KioskException(409, "Timer changed."));
        var jump = session.ShortcutAsync("next");
        var command = Assert.Single(kiosk.Commands);
        Assert.Equal(("jump", "initial", 1d, 2d),
            (command.Text("action"), command.Text("revision"), command.Number("indexAtClick"), command.Number("index")));
        Assert.Equal(3, kiosk.Polls.Count);

        kiosk.Polls[1].SetResult(Snapshot("initial", 1));
        await oldPoll;
        var duplicate = session.ToggleAsync();
        Assert.Single(kiosk.Commands);
        await duplicate;

        kiosk.Polls[2].SetResult(Snapshot("replacement"));
        Assert.Equal(409, (await Assert.ThrowsAsync<KioskException>(() => jump)).Status);
        Assert.Equal("replacement", session.Timer!.Revision);

        kiosk.Reply = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var retry = session.ToggleAsync();
        Assert.Equal("replacement", kiosk.Commands.Last().Text("revision"));
        Assert.Equal("start", kiosk.Commands.Last().Text("action"));
        kiosk.Reply.SetResult(Snapshot("running"));
        await retry;
        Assert.Equal("running", session.Timer.Revision);
    }

    [Theory]
    [InlineData("load")]
    [InlineData("releaseHold")]
    public async Task A_poll_during_confirmation_cannot_change_which_timer_the_operator_approved(string action)
    {
        var kiosk = new Kiosk { NextPoll = Snapshot("shown", 1) };
        var session = new TimerSession(kiosk);
        await session.RefreshAsync();
        var confirmed = session.Timer;
        kiosk.NextPoll = Snapshot("newer", 2);
        await session.RefreshAsync();

        kiosk.Reply.SetException(new KioskException(409, "Timer changed."));
        var args = action == "load" ? new JsonObject { ["id"] = "sunday" } : null;
        var error = await Assert.ThrowsAsync<KioskException>(() => session.SendAsync(action, args, confirmed));
        Assert.Equal(409, error.Status);
        var sent = Assert.Single(kiosk.Commands);
        Assert.Equal("shown", sent.Text("revision"));
        Assert.Equal(1, sent.Number("indexAtClick"));
        Assert.Equal("newer", session.Timer!.Revision);
        Assert.Equal(2, session.Timer.Index);
    }

    [Fact]
    public async Task A_delayed_poll_cannot_undo_a_successful_command()
    {
        var kiosk = new Kiosk();
        var session = new TimerSession(kiosk);
        var first = session.RefreshAsync();
        kiosk.Polls[0].SetResult(Snapshot("initial"));
        await first;
        var delayed = session.RefreshAsync();
        var start = session.ToggleAsync();
        await session.RefreshAsync();
        Assert.Equal(2, kiosk.Polls.Count);
        kiosk.Reply.SetResult(Snapshot("started"));
        await start;
        kiosk.Polls[1].SetResult(Snapshot("initial"));
        await delayed;
        Assert.Equal("started", session.Timer!.Revision);
    }
}
