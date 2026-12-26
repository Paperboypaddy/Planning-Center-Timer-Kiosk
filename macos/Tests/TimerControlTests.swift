import XCTest

final class TimerControlTests: XCTestCase {
  func testSharedAndUnclaimed() throws {
    XCTAssertNil(TimerControl(nil))
    let shared = try XCTUnwrap(TimerControl(["enabled": false, "revision": "v0"]))
    XCTAssertTrue(shared.allowsPlayback)
    XCTAssertNil(shared.handoff(role: "operator"))
    let free = try XCTUnwrap(TimerControl(["enabled": true, "revision": "v1", "holder": NSNull()]))
    XCTAssertFalse(free.allowsPlayback)
    XCTAssertEqual(free.handoff(role: "operator"), "take")
    XCTAssertNil(free.handoff(role: "viewer"))
  }

  func testHandoffUsesSessionOwnershipEvenWithSameAccountName() throws {
    let info: JSON = ["enabled": true, "revision": "v2", "holder": "Pat", "mine": false]
    let other = try XCTUnwrap(TimerControl(info))
    XCTAssertFalse(other.allowsPlayback)
    XCTAssertEqual(other.status, kioskText("%@ has control", "Pat"))
    XCTAssertNil(other.handoff(role: "operator"))
    XCTAssertEqual(other.handoff(role: "admin"), "release")
    var own = info
    own["mine"] = true
    let mine = try XCTUnwrap(TimerControl(own))
    XCTAssertTrue(mine.allowsPlayback)
    XCTAssertEqual(mine.handoff(role: "operator"), "release")
    XCTAssertEqual(mine.status, kioskText("You have control"))
  }
}
