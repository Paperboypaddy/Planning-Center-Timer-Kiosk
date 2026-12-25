import Foundation
import Observation

struct Service: Identifiable, Hashable {
  let id, name, planID: String
  init?(_ json: JSON) {
    guard let id = json["id"] as? String else { return nil }
    self.id = id
    name = json["name"] as? String ?? "Service"
    planID = json["serviceId"] as? String ?? ""
  }
}

struct Plan: Identifiable, Hashable {
  let id, title, type, date: String
  let saved: Bool
}

struct TimerState {
  struct Item: Identifiable {
    let id: Int
    let title: String
    let seconds: Int
    let pre: Bool
    let start: Date?
  }
  struct Time: Identifiable { let id: String; let start: Date }

  let revision: String
  let serviceID: String?
  let name: String
  let items: [Item]
  let times: [Time]
  let index, warning: Int
  let running, held, canUndo, canSchedule, showNext, anchored: Bool
  let schedule, planTimeID, cue, lastAction: String?
  let variance, finish: Double?
  let role: String
  private let remainingAtRead: Double
  private let read = ProcessInfo.processInfo.systemUptime

  init(_ json: JSON) {
    let starts = json["starts"] as? [Any] ?? []
    let date = { (value: Any?) in (value as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue / 1000) } }
    items = (json["items"] as? [JSON] ?? []).enumerated().map { at, item in
      Item(id: at, title: item["title"] as? String ?? "Untitled item", seconds: item["seconds"] as? Int ?? 0,
        pre: item["pre"] as? Bool ?? false, start: starts.indices.contains(at) ? date(starts[at]) : nil)
    }
    let format = ISO8601DateFormatter()
    let precise = ISO8601DateFormatter()
    precise.formatOptions.insert(.withFractionalSeconds)
    times = (json["times"] as? [JSON] ?? []).compactMap { time in
      guard let text = time["startsAt"] as? String, let start = format.date(from: text) ?? precise.date(from: text) else { return nil }
      return Time(id: time["id"] as? String ?? "", start: start)
    }
    revision = json["revision"] as? String ?? ""
    serviceID = json["id"] as? String
    name = json["name"] as? String ?? ""
    index = json["index"] as? Int ?? -1
    warning = json["warning"] as? Int ?? 60
    held = json["hold"] is JSON
    canUndo = json["canUndo"] as? Bool ?? false
    canSchedule = json["canSchedule"] as? Bool ?? false
    showNext = json["showNext"] as? Bool ?? true
    anchored = json["timingMode"] as? String == "schedule"
    schedule = json["schedule"] as? String
    planTimeID = json["planTimeId"] as? String
    cue = (json["cue"] as? JSON)?["text"] as? String
    role = (json["account"] as? JSON)?["role"] as? String ?? "admin"
    let drift = json["variance"] as? JSON
    variance = drift?["varianceMs"] as? Double
    finish = drift?["predictedFinishAt"] as? Double
    if let deadline = json["deadline"] as? Double, let now = json["now"] as? Double {
      running = true
      remainingAtRead = deadline - now
    } else {
      running = false
      remainingAtRead = json["remaining"] as? Double ?? 0
    }
    if let last = json["lastAction"] as? JSON, let who = (last["actor"] as? JSON)?["username"] as? String, let at = date(last["at"]) {
      lastAction = "\(who), \(at.formatted(date: .omitted, time: .standard))"
    } else { lastAction = nil }
  }

  var loaded: Bool { !items.isEmpty }
  var title: String {
    guard loaded else { return "" }
    return items.indices.contains(index) ? items[index].title : items[0].pre ? "Pre-service starts in" : "Service starts in"
  }
  var remaining: Double { running ? remainingAtRead - (ProcessInfo.processInfo.systemUptime - read) * 1000 : remainingAtRead }
  var status: String {
    if !loaded { return "" }
    if held { return "Emergency hold · Stand by" }
    return [running ? nil : "Paused", remaining < 0 ? "Overtime" : nil].compactMap { $0 }.joined(separator: " · ")
  }
}

/// One signed-in kiosk. The kiosk app's settings and the remote app share it.
@MainActor @Observable final class KioskSession {
  let connection: KioskConnection
  /// True in the kiosk app itself.
  let isLocal: Bool
  private(set) var timer: TimerState?
  private(set) var services: [Service] = []
  private(set) var planningCenter: (connected: Bool, organization: String?)?
  private(set) var needsAdministrator = false
  private(set) var reachable = true
  private(set) var signedOut = false
  private(set) var signingIn = false
  var errorMessage: String?
  private var busy = false
  private let signIn = PlanningCenterSignIn()

  init(connection: KioskConnection, isLocal: Bool) {
    self.connection = connection
    self.isLocal = isLocal
  }

  var isAdmin: Bool { timer?.role == "admin" }
  var canOperate: Bool { timer != nil && timer?.role != "viewer" }

  /// Polls until the task is cancelled or the session ends.
  func run() async {
    var turn = 0
    while !Task.isCancelled && !signedOut {
      if turn % 7 == 0 { await refresh() } else { await refreshTimer() }
      turn += 1
      try? await Task.sleep(for: .milliseconds(750))
    }
  }

  func refresh() async {
    do {
      let status = try await connection.get("auth/status")
      needsAdministrator = status["setupRequired"] as? Bool ?? false
      guard isLocal || status["authenticated"] as? Bool == true else { signedOut = true; return }
      let state = try await connection.get("state")
      services = (state["services"] as? [JSON] ?? []).compactMap(Service.init)
      await refreshTimer()
      if timer?.role != "viewer" { try await refreshPlanningCenter() }
      reachable = true
    } catch { note(error) }
  }
  private func refreshTimer() async {
    guard !busy else { return }
    let before = timer?.revision
    do {
      let next = TimerState(try await connection.get("timer"))
      if !busy && timer?.revision == before { timer = next }
      reachable = true
    } catch { note(error) }
  }
  private func refreshPlanningCenter() async throws {
    let status = try await connection.get("pco/status")
    planningCenter = (status["connected"] as? Bool ?? false, status["organization"] as? String)
  }
  private func note(_ error: Error) {
    guard let error = error as? KioskError else { return }
    if error.status == 401 { signedOut = true } else if error.status == 0 || error.status == 503 { reachable = false }
  }

  /// Runs something a person asked for and shows them any problem.
  func attempt(_ work: @escaping @MainActor () async throws -> Void) {
    Task {
      do { try await work() }
      catch is CancellationError {}
      catch { errorMessage = error.localizedDescription }
    }
  }

  func command(_ action: String, _ arguments: JSON = [:]) {
    guard let timer, !busy else { return }
    attempt { [self] in
      busy = true
      defer { busy = false }
      let body: JSON = ["action": action, "revision": timer.revision, "indexAtClick": timer.index].merging(arguments) { $1 }
      self.timer = TimerState(try await connection.post("timer", body))
    }
  }
  func toggle() { if let timer, timer.loaded, !timer.held { command(timer.running ? "pause" : "start") } }
  func step(_ by: Int) {
    if let timer, timer.items.indices.contains(timer.index + by) { command("jump", ["index": timer.index + by]) }
  }

  // MARK: Services and Planning Center

  func plans() async throws -> [Plan] {
    let groups = try await connection.get("pco/plans")["groups"] as? [JSON] ?? []
    return groups.flatMap { $0["serviceTypes"] as? [JSON] ?? [] }.flatMap { type in
      (type["plans"] as? [JSON] ?? []).compactMap { plan in
        guard let id = plan["id"] as? String else { return nil }
        return Plan(id: id, title: plan["title"] as? String ?? "", type: type["name"] as? String ?? plan["serviceTypeName"] as? String ?? "Service",
          date: plan["shortDates"] as? String ?? plan["sortDate"] as? String ?? "", saved: plan["existing"] as? Bool ?? false)
      }
    }
  }
  /// Saves a plan if it is new, then puts it on every screen.
  func use(_ plan: Plan) async throws {
    if !services.contains(where: { $0.planID == plan.id }) { try await connection.post("pco/import", ["planIds": [plan.id]]) }
    await refresh()
    guard let service = services.first(where: { $0.planID == plan.id }) else { throw KioskError(status: 404, message: "This plan is no longer available.") }
    try await load(service)
  }
  func load(_ service: Service) async throws {
    let current = TimerState(try await connection.get("timer"))
    timer = TimerState(try await connection.post("timer", ["action": "load", "id": service.id, "revision": current.revision]))
  }
  func clear() async throws { try await connection.post("deselect"); await refresh() }

  func createAdministrator(_ username: String, _ password: String, setupToken: String? = nil) async throws {
    try await connection.post("auth/setup", ["username": username, "password": password].merging(setupToken.map { ["setupToken": $0] } ?? [:]) { $1 })
    await refresh()
  }
  func connectPlanningCenter() async throws {
    signingIn = true
    defer { signingIn = false }
    try await signIn.connect(connection)
    await refresh()
  }
  func cancelSignIn() { signIn.cancel() }
  func disconnectPlanningCenter() async throws { try await connection.post("pco/oauth/disconnect"); await refresh() }
}
