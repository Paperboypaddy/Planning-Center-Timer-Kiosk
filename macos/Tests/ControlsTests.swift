import Network
import XCTest

final class ControlsTests: XCTestCase {
  func testSymbolsMatchTheKioskServer() {
    // node -e "require('./server/pairing').symbols({raw:Buffer.from('certificate')}, Buffer.alloc(32, 7))"
    XCTAssertEqual(pairingSymbols(certificate: Data("certificate".utf8), nonce: Data(repeating: 7, count: 32)), "🦊 🎩 🍇 🍉 🍩")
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

  func testCountdown() {
    XCTAssertEqual(countdown(65_000), "01:05")
    XCTAssertEqual(countdown(3_600_000), "1:00:00")
    XCTAssertEqual(countdown(-30_000), "+00:30")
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
