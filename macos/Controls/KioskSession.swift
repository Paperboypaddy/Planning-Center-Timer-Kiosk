import Foundation
import Observation

struct Service: Identifiable, Hashable {
  let id, name, planID: String
  init?(_ json: JSON) {
    guard let id = json["id"] as? String else { return nil }
    self.id = id
    name = json["name"] as? String ?? kioskText("Service")
    planID = json["serviceId"] as? String ?? ""
  }
}

struct Plan: Identifiable, Hashable {
  let id, title, type, date: String
  let saved: Bool
}

/// Keep the timer that was on screen when a confirmation opened.
struct ServiceSelection {
  let service: Service
  let revision: String
}

struct TimerState {
  struct Item: Identifiable {
    let id: Int
    let title: String
    let seconds: Int
    let pre: Bool
    let start: Date?
  }
  struct Time: Identifiable {
    let id: String
    let start: Date
    func label(in zone: TimeZone = .current) -> String {
      let style = Date.FormatStyle(timeZone: zone).weekday().month(.abbreviated).day().hour().minute().timeZone(.localizedGMT(.short))
      return start.formatted(style)
    }
  }

  let revision: String
  let serviceID: String?
  let name: String
  let items: [Item]
  let times: [Time]
  let index, warning: Int
  let running, held, canUndo, canSchedule, showNext, anchored: Bool
  let schedule, planTimeID, cue, lastAction: String?
  let variance, finish: Double?
  let control: TimerControl?
  let automation: CueStatus?
  let role: String
  private let remainingAtRead: Double
  private let read: SnapshotTime

  init(_ json: JSON, read: SnapshotTime = SnapshotTime()) {
    self.read = read
    let starts = json["starts"] as? [Any] ?? []
    let date = { (value: Any?) in (value as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue / 1000) } }
    items = (json["items"] as? [JSON] ?? []).enumerated().map { at, item in
      Item(id: at, title: item["title"] as? String ?? kioskText("Untitled item"), seconds: item["seconds"] as? Int ?? 0,
        pre: item["pre"] as? Bool ?? false, start: starts.indices.contains(at) ? date(starts[at]) : nil)
    }
    let format = ISO8601DateFormatter()
    let precise = ISO8601DateFormatter()
    precise.formatOptions.insert(.withFractionalSeconds)
    times = (json["times"] as? [JSON] ?? []).compactMap { time in
      guard let id = time["id"] as? String, !id.isEmpty, let text = time["startsAt"] as? String,
            let start = format.date(from: text) ?? precise.date(from: text) else { return nil }
      return Time(id: id, start: start)
    }
    control = TimerControl(json["control"] as? JSON)
    automation = CueStatus(timer: json)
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
    if let last = json["lastAction"] as? JSON, let actor = last["actor"] as? JSON, let username = actor["username"] as? String, let at = date(last["at"]) {
      let who = actor["local"] as? Bool == true ? kioskText("This kiosk") : username
      lastAction = "\(who), \(at.formatted(date: .omitted, time: .standard))"
    } else { lastAction = nil }
  }

  var loaded: Bool { !items.isEmpty }
  var title: String {
    guard loaded else { return "" }
    return items.indices.contains(index) ? items[index].title : items[0].pre ? kioskText("Pre-service starts in") : kioskText("Service starts in")
  }
  var remaining: Double { running ? remainingAtRead - read.age() * 1000 : remainingAtRead }
  var status: String {
    if !loaded { return "" }
    if held { return kioskText("Emergency hold · Stand by") }
    return [running ? nil : kioskText("Paused"), remaining < 0 ? kioskText("Overtime") : nil].compactMap { $0 }.joined(separator: " · ")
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
  @ObservationIgnored private var polling = false
  @ObservationIgnored private var pollNumber = 0
  private let signIn = PlanningCenterSignIn()

  init(connection: KioskConnection, isLocal: Bool) {
    self.connection = connection
    self.isLocal = isLocal
  }

  var isAdmin: Bool { timer?.role == "admin" }
  var canOperate: Bool { timer != nil && timer?.role != "viewer" }

  var canControl: Bool { canOperate && timer?.control?.allowsPlayback != false }

  func changeControl(_ action: String, revision: String) {
    attempt { [self] in
      do {
        try await connection.post("timer/control", ["action": action, "revision": revision])
      } catch {
        await refreshTimer()
        throw error
      }
      await refreshTimer()
    }
  }

  /// Either window can own polling. A second window waits for the first
  /// to close so we never send two periodic requests for the same session.
  func run() async {
    while polling && !Task.isCancelled && !signedOut {
      try? await Task.sleep(for: .milliseconds(750))
    }
    guard !Task.isCancelled, !signedOut else { return }
    polling = true
    defer { polling = false }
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
      guard await refreshTimer() else { return }
      if timer?.role != "viewer" { try await refreshPlanningCenter() }
    } catch { note(error) }
  }
  @discardableResult private func refreshTimer() async -> Bool {
    guard !busy, !signedOut, !Task.isCancelled else { return false }
    // Automatic transitions can have the same revision. Order overlapping
    // manual and periodic refreshes by request, even when one fails.
    pollNumber += 1
    let request = pollNumber
    let before = timer?.revision
    let sent = ContinuousClock().now
    func current() -> Bool {
      !Task.isCancelled && !signedOut && !busy && request == pollNumber && timer?.revision == before
    }
    do {
      let data = try await connection.get("timer")
      guard current() else { return false }
      let sample = SnapshotTime(sent: isLocal ? nil : sent)
      guard sample.isFresh() else { reachable = false; return false }
      timer = TimerState(data, read: sample)
      reachable = true
      return true
    } catch {
      if current() { note(error) }
      return false
    }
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

  func command(_ action: String, _ arguments: JSON = [:], confirmed: TimerState? = nil,
               onSuccess: @escaping @MainActor () -> Void = {}) {
    guard let timer = confirmed ?? timer, !busy, !signedOut, canControl || (action == "hold" && canOperate) else { return }
    busy = true
    pollNumber += 1
    attempt { [self] in
      let body: JSON = ["action": action, "revision": timer.revision, "indexAtClick": timer.index].merging(arguments) { $1 }
      do {
        let sent = ContinuousClock().now
        let data = try await connection.post("timer", body)
        let sample = SnapshotTime(sent: isLocal ? nil : sent)
        busy = false
        if sample.isFresh() {
          self.timer = TimerState(data, read: sample)
          reachable = true
        } else {
          await refreshTimer()
        }
        onSuccess()
      } catch {
        busy = false
        note(error)
        throw error
      }
    }
  }
  func toggle() { if let timer, timer.loaded, !timer.held { command(timer.running ? "pause" : "start") } }
  func step(_ by: Int) {
    if let timer, timer.items.indices.contains(timer.index + by) { command("jump", ["index": timer.index + by]) }
  }

  func setCues(_ enabled: Bool, revision: String) {
    guard canOperate, !enabled || canControl else { return }
    attempt { [self] in
      try await connection.post("cues/enabled", ["enabled": enabled, "revision": revision])
      await refreshTimer()
    }
  }

  // MARK: Services and Planning Center

  func plans() async throws -> [Plan] {
    let groups = try await connection.get("pco/plans")["groups"] as? [JSON] ?? []
    return groups.flatMap { $0["serviceTypes"] as? [JSON] ?? [] }.flatMap { type in
      (type["plans"] as? [JSON] ?? []).compactMap { plan in
        guard let id = plan["id"] as? String else { return nil }
        return Plan(id: id, title: plan["title"] as? String ?? "", type: type["name"] as? String ?? plan["serviceTypeName"] as? String ?? kioskText("Service"),
          date: plan["shortDates"] as? String ?? plan["sortDate"] as? String ?? "", saved: plan["existing"] as? Bool ?? false)
      }
    }
  }
  /// Saves a plan if it is new, then puts it on every screen.
  func use(_ plan: Plan, revision: String) async throws {
    try Task.checkCancellation()
    if !services.contains(where: { $0.planID == plan.id }) { try await connection.post("pco/import", ["planIds": [plan.id]]) }
    try Task.checkCancellation()
    let state = try await connection.get("state")
    try Task.checkCancellation()
    services = (state["services"] as? [JSON] ?? []).compactMap(Service.init)
    guard let service = services.first(where: { $0.planID == plan.id }) else { throw KioskError(status: 404, message: kioskText("This plan is no longer available.")) }
    try await load(ServiceSelection(service: service, revision: revision))
  }
  func load(_ selection: ServiceSelection) async throws {
    do {
      pollNumber += 1
      let request = pollNumber
      let data = try await connection.post("timer", ["action": "load", "id": selection.service.id, "revision": selection.revision])
      guard !signedOut, !Task.isCancelled else { return }
      // A poll during the import can show either the old plan or the new
      // one already playing. Read again instead of guessing from revisions.
      guard pollNumber == request, !busy else {
        await refreshTimer()
        return
      }
      timer = TimerState(data)
      reachable = true
    } catch let error as KioskError where error.status == 409 {
      // First-run setup can show the picker without a periodic polling task.
      await refreshTimer()
      throw error
    }
  }
  func remove(_ selection: ServiceSelection) async throws {
    try await connection.post("services/remove", ["id": selection.service.id, "revision": selection.revision])
    await refresh()
  }
  func clear(revision: String) async throws {
    try await connection.post("deselect", ["revision": revision])
    await refresh()
  }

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
