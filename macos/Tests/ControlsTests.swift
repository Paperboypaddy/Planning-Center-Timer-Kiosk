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
      + "&redirect_uri=http%3A%2F%2F127.0.0.1%3A3001%2Fapi%2Fpco%2Foauth%2Fcallback&response_type=code&scope=services"
      + "&state=\(token)&code_challenge=\(token)&code_challenge_method=S256"
    XCTAssertEqual(PlanningCenterSignIn.validate(good)?.state, token)
    for (from, to) in [
      ("api.planningcenteronline.com", "planningcenter.example"), ("https:", "http:"), ("scope=services", "scope=people"),
      ("127.0.0.1", "10.0.0.5"), ("S256", "plain"), ("response_type=code", "response_type=token"), ("state=\(token)", "state=x"),
    ] { XCTAssertNil(PlanningCenterSignIn.validate(good.replacingOccurrences(of: from, with: to)), to) }
    XCTAssertNil(PlanningCenterSignIn.validate(good + "&scope=people"))
  }

  @MainActor func testSignInReturnsTheCodeForItsOwnStateOnly() async throws {
    let kiosk = FakeKiosk()
    let signIn = PlanningCenterSignIn()
    signIn.open = { url in
      let state = PlanningCenterSignIn.validate(url.absoluteString)!.state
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

  func testCountdown() {
    XCTAssertEqual(countdown(65_000), "01:05")
    XCTAssertEqual(countdown(3_600_000), "1:00:00")
    XCTAssertEqual(countdown(-30_000), "+00:30")
  }
}

private final class FakeKiosk: KioskConnection {
  var finished: JSON?
  func send(_ method: String, _ path: String, _ body: JSON?) async throws -> JSON {
    let token = String(repeating: "b", count: 43)
    if path == "pco/oauth/start" {
      return ["url": "https://api.planningcenteronline.com/oauth/authorize?client_id=\(PlanningCenterSignIn.clientID)"
        + "&redirect_uri=http%3A%2F%2F127.0.0.1%3A3001%2Fapi%2Fpco%2Foauth%2Fcallback&response_type=code&scope=services"
        + "&state=\(token)&code_challenge=\(token)&code_challenge_method=S256"]
    }
    finished = body
    return [:]
  }
}
