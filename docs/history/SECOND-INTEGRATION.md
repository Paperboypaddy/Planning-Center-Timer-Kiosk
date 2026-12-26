# Landing order for the second kiosk integration

This record applies to [#13](https://github.com/zemdregon/Planning-Center-Timer-Kiosk/pull/13)
in `zemdregon/Planning-Center-Timer-Kiosk`, based on `claude/combined-native`
at `0382bdc`. [#19](https://github.com/zemdregon/Planning-Center-Timer-Kiosk/pull/19)
includes this integration and subsequent fixes. Check that pull request for
the combined verification results.

## Review together, land once

1. **Start with the shared host and earlier platform fixes.** Review #2–#6,
   then #7, #8, #10 and #11 as part of #9. Its head contains all nine.
   Check the optional web remote, playback history, controller handoff and
   cue output against the same host.
2. **Check pairing across clients.** #19 carries #12 and overlaps #9.
   Compare the first administrator QR flow and subsequent symbol pairing
   with [the accounts guide](../ACCOUNTS.md#pairing). A phone using the
   older protocol cannot complete new symbol pairing with an updated kiosk.
   Update both ends together on a test network.
3. **Review the combined behavior.** Check the interrupted imports and
   recovery changes (#17) with elapsed playback (#14) and the cached reads
   (#18). Rehearse a hold, undo, a late response and a service change.
   Check the installer and first-run steps (#15) in both languages (#16).
   Confirm that localized messages keep the same underlying actions.
4. **Land the combined changes through #19.** Recheck the base and source heads
   first. If a head moves, compare the new commits and repeat affected
   checks. Merging the earlier integrations or their component PRs separately
   would bypass the conflict resolutions tested here. Keep signing,
   TestFlight and release work separate.

## Source heads

All branch names below are under `codex/`. Commit IDs refer to the fork.

| Pull request | Branch | Content reviewed |
| --- | --- | --- |
| #2 | server-bugs | `4153ae1` |
| #3 | pairing-rules | `e010039` |
| #4 | android-tv | `49a1da2` |
| #5 | apple-review | `9fbc737` |
| #6 | linux-windows | `a87fde5` |
| #7 | w2-web-ui | `bfeb881` |
| #8 | w2-test-gaps | `f9358e5` |
| #9 | w2-integrate | `508a585` |
| #10 | w2-e2e | `d902d5f` |
| #11 | w2-features | `b8ebaa9` |
| #14 | w3-reliability | `d60cf4f` |
| #15 | w3-docs-setup | `c6fff98` |
| #16 | w3-localization | `da7b65a` |
| #17 | w3-bughunt2 | `fd6db70` |
| #18 | w3-performance2 | `ba3207b` |
| #19 | land-kiosk | `8b269db` |

The first CI trigger on #19, `4b2fa1a`, was an empty CI trigger without
`[skip ci]`. Its parent `8b269db` has the same Git tree. The snapshot in #13
includes the parent and omits the trigger. The base already contains
`flutter-mobile-rebuild`, `mobile-operator-enhancements`,
`mobile-production-suite` and `service-timer-release`.

## Checks before landing

- Run the [development checks](../DEVELOPMENT.md) with synthetic data and
  the locked toolchains. Check both Node versions, both host variants and
  their release builds. Inspect the release packages for the production
  bundle. Leave external cue output disconnected.
- Run the full Windows suite on Windows, including protected storage and
  the WinUI build. Run the Mac and Apple TV builds and XCTest targets on
  a Mac. Verify the phone analyzer, tests and kiosk contract with the
  repository's Flutter version. Verify the Linux packages on both target
  architectures and run the full Nix flake check.
- Rehearse with disposable profiles before scheduling any rollout. Save
  an earlier app and matching test profile together for rollback. Check
  that an existing service and its history survive a restart. Check that
  freshly paired remotes agree after sleep and a clock adjustment and
  that a stale confirmation cannot replace a newer service.
