import Foundation
import XCTest

final class PresenterTests: XCTestCase {
  func testCapabilityAndLiveResults() {
    let cue = PresenterCue(id: "welcome", itemId: "10", action: .clear)
    let result: JSON = ["cue": cue.json, "at": 1000, "status": "missed"]
    let status: JSON = ["revision": "v1", "enabled": true, "configured": true,
      "next": ["cue": cue.json, "at": 2000], "recent": [result]]
    XCTAssertNil(CueStatus(timer: ["automation": status]))
    let state = CueStatus(timer: ["capabilities": ["cues": 1], "automation": status])
    XCTAssertEqual(state?.enabled, true)
    XCTAssertEqual(state?.configured, true)
    XCTAssertEqual(state?.revision, "v1")
    XCTAssertTrue(state?.next?.contains(kioskText("Clear stage message")) == true)
    XCTAssertTrue(state?.issue?.contains(kioskText("Missed")) == true)
  }

  func testEditingKeepsRevisionAndUnmatchedCues() throws {
    let saved = PresenterCue(id: "welcome", itemId: "10", action: .clear)
    let orphan = PresenterCue(id: "old", itemId: "11", action: .clear)
    let current = try CueSettings.read(["revision": "v1", "items": [["id": "10", "title": "Welcome"]],
      "serviceId": "service", "cues": [saved.json, orphan.json]])
    var change = saved
    change.when = .remaining
    change.seconds = 15
    let body = current.updated(change)
    XCTAssertEqual(body["revision"] as? String, "v1")
    XCTAssertEqual(body["serviceId"] as? String, "service")
    let cues = try XCTUnwrap(body["cues"] as? [JSON])
    XCTAssertEqual(cues[0]["id"] as? String, "welcome")
    XCTAssertEqual(cues[0]["seconds"] as? Int, 15)
    XCTAssertEqual(cues[1]["itemId"] as? String, "11")
    XCTAssertEqual((current.updated(orphan, remove: true)["cues"] as? [JSON])?.count, 1)
    XCTAssertEqual((current.updated(PresenterCue(itemId: "10", action: .clear))["cues"] as? [JSON])?.count, 3)
  }

  func testEditorBoundsAndActionChanges() {
    var cue = PresenterCue(itemId: "10", when: .remaining, seconds: 0, value: "house-lights_1")
    XCTAssertFalse(cue.valid)
    cue.seconds = 60
    XCTAssertTrue(cue.valid)
    XCTAssertNil(cue.json["id"])
    for action in [PresenterCue.Action.timerStart, .timerStop] {
      cue.action = action
      XCTAssertTrue(cue.valid)
      XCTAssertEqual(cue.json["action"] as? String, action.rawValue)
      XCTAssertEqual(cue.json["value"] as? String, "house-lights_1")
    }
    cue.value = "abc/def"
    XCTAssertFalse(cue.valid)
    cue.action = .stage
    cue.value = String(repeating: "🎤", count: 180)
    XCTAssertTrue(cue.valid)
    cue.value! += "x"
    XCTAssertFalse(cue.valid)
    cue.action = .clear
    cue.when = .hold
    XCTAssertTrue(cue.valid)
    XCTAssertNil(cue.json["value"])
    XCTAssertNil(cue.json["seconds"])
  }
}
