import Network
import XCTest

final class ControlsTests: XCTestCase {
  func testSymbolsMatchTheKioskServer() {
    // node -e "require('./test/helpers/kiosk').symbols(Buffer.from('certificate'), Buffer.alloc(32, 7))"
    XCTAssertEqual(pairingSymbols(certificate: Data("certificate".utf8), nonce: Data(repeating: 7, count: 32)), "🦊 🎩 🍇 🍉 🍩")
  }

  func testPairingSeedMatchesTheKioskServer() {
    // sha256("kiosk.phone"), as server/pairing-session.js derives it.
    XCTAssertEqual(pairingSeed(kiosk: "kiosk", phone: "phone").base64EncodedString(), "BKutokGAi4PQZr4vIpQVLQSKSIIMgtkhxltBuBqORsc=")
  }

  func testShowingTheQRCodeRequiresTheSessionWhilePairingDoesNot() throws {
    let kiosk = KioskAddress(id: Data(repeating: 1, count: 32).base64EncodedString(),
      name: "Test", url: URL(string: "https://127.0.0.1:8443")!, cookie: "kiosk_session=synthetic")
    let connection = try NetworkConnection(kiosk)
    for path in ["pairing/start", "pairing/reveal", "pairing/finish"] {
      let request = try connection.makeRequest("POST", path, [:])
      XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"), path)
    }
    let show = try connection.makeRequest("POST", "pairing/showqr", [:])
    XCTAssertEqual(show.value(forHTTPHeaderField: "Cookie"), kiosk.cookie)
  }

  func testPairingLinksAreStrict() {
    let id = Data(repeating: 1, count: 32).base64EncodedString().addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    let token = String(repeating: "a", count: 43)
    let link = PairingLink("servicetimer://pair?address=https%3A%2F%2F10.0.0.5%3A8443&id=\(id)&setupToken=\(token)")
    XCTAssertEqual(link?.addresses.first?.absoluteString, "https://10.0.0.5:8443")
    XCTAssertEqual(link?.setupToken, token)
    for bad in [
      "servicetimer://pair?address=http%3A%2F%2F10.0.0.5&id=\(id)", "servicetimer://pair?address=https%3A%2F%2F10.0.0.5",
      "servicetimer://pair?address=https%3A%2F%2F10.0.0.5&id=short", "https://pair?address=https%3A%2F%2F10.0.0.5&id=\(id)",
      "servicetimer://pair?address=https%3A%2F%2Fuser%4010.0.0.5&id=\(id)",
      "servicetimer://pair?address=https%3A%2F%2F10.0.0.5&id=\(id)&setupToken=short",
      "servicetimer://pair?address=https%3A%2F%2F10.0.0.5&id=\(id)&extra=1",
    ] { XCTAssertNil(PairingLink(bad), bad) }
  }

  func testOnlyThisAppsPlanningCenterPageOpens() {
    let token = String(repeating: "a", count: 43)
    let good = "https://api.planningcenteronline.com/oauth/authorize?client_id=\(PlanningCenterSignIn.clientID)"
      + "&redirect_uri=http%3A%2F%2F127.0.0.1%3A3001%2Fapi%2Fpco%2Foauth%2Fcallback&response_type=code&scope=openid%20services"
      + "&state=\(token)&nonce=\(token)&code_challenge=\(token)&code_challenge_method=S256"
    XCTAssertEqual(PlanningCenterSignIn.validate(good, .services)?.state, token)
    XCTAssertNil(PlanningCenterSignIn.validate(good, .identity))
    for (from, to) in [
      ("api.planningcenteronline.com", "planningcenter.example"), ("https:", "http:"), ("openid%20services", "people"), ("&nonce=\(token)", ""),
      ("127.0.0.1", "10.0.0.5"), ("S256", "plain"), ("response_type=code", "response_type=token"), ("state=\(token)", "state=x"),
    ] { XCTAssertNil(PlanningCenterSignIn.validate(good.replacingOccurrences(of: from, with: to), .services), to) }
    XCTAssertNil(PlanningCenterSignIn.validate(good + "&scope=people", .services))
  }

  @MainActor func testSignInReturnsTheCodeForItsOwnStateOnly() async throws {
    let kiosk = FakeKiosk()
    let signIn = PlanningCenterSignIn()
    signIn.open = { url in
      let state = PlanningCenterSignIn.validate(url.absoluteString, .services)!.state
      Task {
        for query in ["code=stolen&state=wrong", "code=real&state=\(state)"] {
          _ = try? await URLSession.shared.data(from: URL(string: PlanningCenterSignIn.callback + "?" + query)!)
        }
      }
      return true
    }
    try await signIn.connect(kiosk)
    XCTAssertEqual(kiosk.finished?["code"] as? String, "real")
  }

  @MainActor func testAKioskMustProveThatTheSignInIsItsOwn() async throws {
    let signIn = PlanningCenterSignIn()
    signIn.open = { url in
      let state = PlanningCenterSignIn.validate(url.absoluteString, .identity)!.state
      URLSession.shared.dataTask(with: URL(string: PlanningCenterSignIn.callback + "?code=real&state=" + state)!).resume()
      return true
    }
    let honest = FakeKiosk(id: "own certificate")
    try await signIn.signIn(to: honest, kioskID: "own certificate")
    XCTAssertEqual(honest.finished?["code"] as? String, "real")
    // One sign-in right after another, as when someone has just signed in to the app.
    let next = FakeKiosk(id: "own certificate")
    try await signIn.signIn(to: next, kioskID: "own certificate")
    XCTAssertEqual(next.finished?["code"] as? String, "real")

    let relay = FakeKiosk(id: "another kiosk's certificate")
    do { try await signIn.signIn(to: relay, kioskID: "own certificate"); XCTFail("The relayed sign-in was accepted") } catch {}
    XCTAssertNil(relay.finished)
  }

  func testIdentityTokensAreChecked() throws {
    func token(_ changes: JSON = [:]) throws -> String {
      let claims: JSON = ["iss": "https://api.planningcenteronline.com", "aud": PlanningCenterSignIn.clientID, "nonce": "n", "sub": "5",
        "exp": Date.now.timeIntervalSince1970 + 60, "name": "Zoë 김", "organization_id": 77, "organization_name": "Example Church"]
      let data = try JSONSerialization.data(withJSONObject: claims.merging(changes) { $1 })
      return "a." + data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") + ".c"
    }
    XCTAssertEqual(PlanningCenterSignIn.read(try token(), nonce: "n"), Person(id: "5", name: "Zoë 김", organizationID: "77", organization: "Example Church"))
    for bad: JSON in [["iss": "https://example.com"], ["aud": "other"], ["nonce": "x"], ["exp": 1], ["organization_id": NSNull()], ["sub": ""]] {
      XCTAssertNil(PlanningCenterSignIn.read(try token(bad), nonce: "n"))
    }
    XCTAssertNil(PlanningCenterSignIn.read("a.b", nonce: "n"))
  }

  func testSpanishResourcesAndDataSubstitution() throws {
    let url = try XCTUnwrap(KioskStrings.bundle.url(forResource: "Kiosk", withExtension: "strings", subdirectory: nil, localization: "es"))
    let spanish = try XCTUnwrap(Bundle(url: url.deletingLastPathComponent()))
    XCTAssertEqual(spanish.localizedString(forKey: "language", value: nil, table: "Kiosk"), "es")
    XCTAssertEqual(spanish.localizedString(forKey: "Load %@", value: nil, table: "Kiosk"), "Cargar %@")
    let name = "Paused %@ 100% 🎵"
    XCTAssertEqual(kioskText("Load %@", name), (KioskStrings.language == "es" ? "Cargar " : "Load ") + name)
    let timer = TimerState(["name": "Overtime", "index": 0, "items": [["title": "Start"]], "cue": ["text": "Next"]])
    XCTAssertEqual(timer.name, "Overtime")
    XCTAssertEqual(timer.title, "Start")
    XCTAssertEqual(timer.cue, "Next")
  }

  func testCallbackLanguageAndText() {
    let page = signInPage(title: "A & B", text: "Vuelve a <Service Timer>.")
    XCTAssertTrue(page.contains("<html lang=\"\(KioskStrings.language)\">"))
    XCTAssertTrue(page.contains("<h1>A &amp; B</h1>"))
    XCTAssertTrue(page.contains("<p>Vuelve a &lt;Service Timer&gt;.</p>"))
  }

  func testTranslatedErrorsPreserveTheProtocol() {
    let body: JSON = ["code": "held", "error": "Emergency hold", "localizedError": "Pausa de emergencia"]
    XCTAssertThrowsError(try checked(body, status: 409)) { thrown in
      let error = thrown as? KioskError
      XCTAssertEqual(error?.status, 409)
      XCTAssertEqual(error?.code, "held")
      XCTAssertEqual(error?.message, "Emergency hold")
      XCTAssertEqual(error?.errorDescription, "Pausa de emergencia")
    }
    XCTAssertThrowsError(try checked(["error": "Unrecognized detail"], status: 502)) { thrown in
      XCTAssertEqual((thrown as? KioskError)?.errorDescription, "Unrecognized detail")
    }
  }

  func testCountdown() {
    XCTAssertEqual(countdown(65_000), "01:05")
    XCTAssertEqual(countdown(3_600_000), "1:00:00")
    XCTAssertEqual(countdown(-30_000), "+00:30")
  }
}

final class ServiceActionTests: XCTestCase {
  func testModePickerDistinguishesRepeatingLocalTimes() throws {
    let timer = TimerState(["times": [
      ["startsAt": "2026-11-01T05:30:00Z"],
      ["id": "first", "startsAt": "2026-11-01T01:30:00-04:00"],
      ["id": "second", "startsAt": "2026-11-01T01:30:00-05:00"],
      ["id": "next", "startsAt": "2026-11-08T01:30:00-05:00"],
    ]])
    let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    XCTAssertEqual(timer.times.map(\.id), ["first", "second", "next"])
    XCTAssertEqual(Set(timer.times.map { $0.label(in: zone) }).count, 3)
  }

  private final class ChangingKiosk: KioskConnection {
    var revision = "first"
    var cancelImport = false
    var commands: [JSON] = []
    func send(_ method: String, _ path: String, _ body: JSON?) async throws -> JSON {
      switch path {
      case "state": return ["services": revision == "first" ? [] : [["id": "saved", "serviceId": "12"]]]
      case "pco/import":
        revision = "second"
        if cancelImport { withUnsafeCurrentTask { $0?.cancel() } }
      case "timer" where method == "GET": return ["revision": revision, "index": 3, "hold": ["at": 10]]
      case "timer", "services/remove", "deselect":
        commands.append(body ?? [:])
        if body?["revision"] as? String != revision { throw KioskError(status: 409, message: "Timer changed") }
      default: break
      }
      return [:]
    }
  }

  @MainActor func testImportDoesNotAdoptAnotherOperatorsRevision() async throws {
    let kiosk = ChangingKiosk()
    let session = KioskSession(connection: kiosk, isLocal: true)
    await session.refresh()
    let before = try XCTUnwrap(session.timer)
    let plan = Plan(id: "12", title: "Sunday", type: "Morning", date: "May 10", saved: false)
    do {
      try await session.use(plan, revision: before.revision)
      XCTFail("Replaced another operator's timer")
    } catch let error as KioskError { XCTAssertEqual(error.status, 409) }
    XCTAssertEqual(kiosk.commands.first?["revision"] as? String, "first")
    XCTAssertEqual(kiosk.commands.first?["id"] as? String, "saved")
    XCTAssertEqual(session.timer?.revision, "second")
  }

  @MainActor func testClosingSetupDuringImportDoesNotLoadThePlan() async {
    let kiosk = ChangingKiosk()
    kiosk.cancelImport = true
    let session = KioskSession(connection: kiosk, isLocal: true)
    let task = Task {
      try await session.use(Plan(id: "12", title: "Sunday", type: "Morning", date: "May 10", saved: false), revision: "first")
    }
    do { try await task.value; XCTFail("The picker closed") }
    catch { XCTAssertTrue(error is CancellationError) }
    XCTAssertTrue(kiosk.commands.isEmpty)
  }

  @MainActor func testRemoveAndClearUseTheConfirmedRevision() async throws {
    let kiosk = ChangingKiosk()
    let session = KioskSession(connection: kiosk, isLocal: true)
    let service = try XCTUnwrap(Service(["id": "saved"]))
    let selection = ServiceSelection(service: service, revision: kiosk.revision)
    kiosk.revision = "second"
    await session.refresh()
    do { try await session.remove(selection); XCTFail("Removed a changed service") }
    catch let error as KioskError { XCTAssertEqual(error.status, 409) }
    try await session.clear(revision: "second")
    XCTAssertEqual(kiosk.commands.compactMap { $0["revision"] as? String }, ["first", "second"])
  }

  @MainActor func testReleaseConfirmationPreservesTheOriginalHeldTimer() async throws {
    let kiosk = ChangingKiosk()
    let session = KioskSession(connection: kiosk, isLocal: true)
    await session.refresh()
    let held = try XCTUnwrap(session.timer)
    kiosk.revision = "second"
    await session.refresh()
    session.command("releaseHold", confirmed: held)
    for _ in 0..<100 where session.errorMessage == nil { try await Task.sleep(for: .milliseconds(5)) }
    XCTAssertEqual(session.errorMessage, "Timer changed")
    XCTAssertEqual(kiosk.commands.count, 1)
    XCTAssertEqual(kiosk.commands.first?["revision"] as? String, "first")
    XCTAssertEqual(session.timer?.revision, "second")
  }
}

private final class FakeKiosk: KioskConnection {
  let id: String
  var finished: JSON?
  init(id: String = "") { self.id = id }
  func send(_ method: String, _ path: String, _ body: JSON?) async throws -> JSON {
    let token = String(repeating: "b", count: 43)
    if path == "pco/oauth/start" {
      return ["url": "https://api.planningcenteronline.com/oauth/authorize?client_id=\(PlanningCenterSignIn.clientID)"
        + "&redirect_uri=http%3A%2F%2F127.0.0.1%3A3001%2Fapi%2Fpco%2Foauth%2Fcallback&response_type=code&scope=openid%20services"
        + "&state=\(token)&nonce=\(token)&code_challenge=\(token)&code_challenge_method=S256"]
    }
    if path == "auth/planning-center/start" {
      return ["binding": "salt", "url": "https://api.planningcenteronline.com/oauth/authorize?client_id=\(PlanningCenterSignIn.clientID)"
        + "&redirect_uri=http%3A%2F%2F127.0.0.1%3A3001%2Fapi%2Fpco%2Foauth%2Fcallback&response_type=code&scope=openid"
        + "&state=\(PlanningCenterSignIn.hash("salt." + id))&nonce=\(token)&code_challenge=\(token)&code_challenge_method=S256"]
    }
    finished = body
    return [:]
  }
}
