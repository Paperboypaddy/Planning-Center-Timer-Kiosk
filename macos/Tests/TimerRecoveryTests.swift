import XCTest

final class TimerRecoveryTests: XCTestCase {
  @MainActor func testOnlyAFreshTimerEndsReconnection() async {
    let kiosk = DelayedKiosk()
    let session = KioskSession(connection: kiosk, isLocal: false)
    await session.refresh()
    XCTAssertEqual(session.timer?.title, "Welcome")
    kiosk.offline = true
    await session.refresh()
    XCTAssertFalse(session.reachable)
    XCTAssertEqual(session.timer?.title, "Welcome")
    kiosk.offline = false
    kiosk.index = 1
    await session.refresh()
    XCTAssertTrue(session.reachable)
    XCTAssertEqual(session.timer?.title, "Talk")
  }

  @MainActor func testDelayedPollCannotRewindAutomaticPlaybackOrReportAnOldFailure() async {
    for failure in [false, true] {
      let kiosk = DelayedKiosk()
      let session = KioskSession(connection: kiosk, isLocal: false)
      await session.refresh()
      kiosk.offline = failure
      let pending = expectation(description: "first request started")
      kiosk.pause = pending
      let old = Task { await session.refresh() }
      await fulfillment(of: [pending], timeout: 3)
      kiosk.offline = false
      kiosk.index = 1
      await session.refresh()
      kiosk.resume()
      await old.value
      XCTAssertEqual(session.timer?.title, "Talk")
      XCTAssertTrue(session.reachable)
    }
  }

  @MainActor func testDelayedLoadReplyCannotRewindANewerPoll() async throws {
    let kiosk = DelayedKiosk()
    let session = KioskSession(connection: kiosk, isLocal: false)
    await session.refresh()
    let selection = ServiceSelection(service: try XCTUnwrap(Service(["id": "saved"])), revision: "unchanged")
    let pending = expectation(description: "load applied, waiting for the reply")
    kiosk.pause = pending
    let load = Task { try await session.load(selection) }
    await fulfillment(of: [pending], timeout: 3)
    // The schedule has advanced before the load response reaches this window.
    // Automatic transitions keep the same revision.
    kiosk.index = 1
    await session.refresh()
    XCTAssertEqual(session.timer?.title, "Talk")
    kiosk.resume()
    try await load.value
    XCTAssertEqual(session.timer?.title, "Talk")
  }

  @MainActor func testCompactWindowTakesOverPollingAfterMainWindowCloses() async {
    let kiosk = DelayedKiosk()
    let session = KioskSession(connection: kiosk, isLocal: false)
    let pending = expectation(description: "main window polling")
    kiosk.pause = pending
    let main = Task { await session.run() }
    await fulfillment(of: [pending], timeout: 3)
    let compact = Task { await session.run() }
    await Task.yield()
    main.cancel()
    kiosk.index = 1
    let resumed = expectation(description: "compact window polling")
    kiosk.nextRead = resumed
    kiosk.resume()
    await main.value
    await fulfillment(of: [resumed], timeout: 3)
    compact.cancel()
    await compact.value
    XCTAssertEqual(session.timer?.title, "Talk")
  }
}

@MainActor private final class DelayedKiosk: KioskConnection {
  var index = 0
  var offline = false
  var pause: XCTestExpectation?
  var nextRead: XCTestExpectation?
  private var waiting: CheckedContinuation<Void, Never>?

  func resume() {
    waiting?.resume()
    waiting = nil
  }

  func send(_ method: String, _ path: String, _ body: JSON?) async throws -> JSON {
    if path == "auth/status" { return ["authenticated": true] }
    if path == "pco/status" {
      nextRead?.fulfill()
      nextRead = nil
    }
    guard path == "timer" else { return [:] }
    let failed = offline
    let item = index
    if let pending = pause {
      pause = nil
      await withCheckedContinuation { continuation in
        waiting = continuation
        pending.fulfill()
      }
    }
    if failed { throw KioskError(status: 0, message: "No network") }
    return ["revision": "unchanged", "schedule": "morning", "index": item,
      "items": [["title": "Welcome"], ["title": "Talk"]]]
  }
}
