import Foundation
import XCTest

final class SnapshotTimeTests: XCTestCase {
  func testSleepAdvancesOnlyRunningCountdowns() throws {
    let before = ContinuousClock().now
    let wake = before.advanced(by: .seconds(65))
    let age = SnapshotTime(received: before).age(at: wake)
    let running = try JSONDecoder().decode(DisplaySnapshot.self, from: Data(
      #"{"now":1000,"deadline":61000,"active":true}"#.utf8))
    let held = try JSONDecoder().decode(DisplaySnapshot.self, from: Data(
      #"{"now":1000,"remaining":60000,"hold":true,"active":true}"#.utf8))
    XCTAssertEqual(countdown(running.remaining(age: age)), "+00:05")
    XCTAssertEqual(countdown(held.remaining(age: age)), "01:00")
  }

  func testRemoteUsesMidpointForCountdownAndRequestStartForExpiry() {
    let start = ContinuousClock().now
    let receipt = start.advanced(by: .milliseconds(1500))
    let remote = SnapshotTime(sent: start, received: receipt)
    XCTAssertEqual(remote.age(at: receipt), 0.75)
    XCTAssertEqual(SnapshotTime(received: receipt).age(at: receipt), 0)
    XCTAssertTrue(remote.isFresh(at: start.advanced(by: .milliseconds(9999))))
    XCTAssertFalse(remote.isFresh(at: start.advanced(by: .seconds(10))))
    let wake = start.advanced(by: .seconds(3600))
    XCTAssertFalse(SnapshotTime(sent: start, received: wake).isFresh(at: wake))
    XCTAssertTrue(SnapshotTime(sent: wake, received: wake).isFresh(at: wake))
  }
}
