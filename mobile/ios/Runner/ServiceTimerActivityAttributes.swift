import Foundation
import ActivityKit

@available(iOS 16.1, *)
struct ServiceTimerActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let title: String
        let next: String?
        let cue: String?
        let running: Bool
        let held: Bool
        let deadlineMs: Int64?
        let remainingMs: Int64
        let synchronizedAtMs: Int64
        var deadline: Date? { deadlineMs.map { Date(timeIntervalSince1970: Double($0) / 1000) } }
        var synchronizedAt: Date { Date(timeIntervalSince1970: Double(synchronizedAtMs) / 1000) }
    }
    let kioskName: String
    let service: String
}
