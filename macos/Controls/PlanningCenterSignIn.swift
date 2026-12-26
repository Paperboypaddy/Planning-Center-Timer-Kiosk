import AppKit
import CryptoKit
import Foundation
import Network

/// Who is signed in to this app. Only for display: each kiosk checks for itself.
struct Person: Codable, Equatable {
  let id: String
  let name: String
  let organizationID: String
  let organization: String
}

/// Signs in to Planning Center with the browser on this Mac. docs/ACCOUNTS.md
/// describes the exchange. A kiosk keeps its own PKCE verifier and tokens; this
/// Mac only passes on the one-time code that the browser brings back.
@MainActor final class PlanningCenterSignIn {
  enum Scope: String { case services = "openid services", identity = "openid" }

  nonisolated static let clientID = "fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079"
  nonisolated static let callback = "http://127.0.0.1:3001/api/pco/oauth/callback"
  nonisolated private static let server = "https://api.planningcenteronline.com/oauth/"

  private var listener: LoopbackListener?
  nonisolated private static var synthetic: Bool {
    #if DEBUG
      ProcessInfo.processInfo.environment["SERVICE_TIMER_QA_SYNTHETIC_PCO"] == "1"
    #else
      false
    #endif
  }
  var open: (URL) -> Bool = { url in
    if synthetic, let state = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "state" })?.value {
      URLSession.shared.dataTask(with: URL(string: callback + "?code=fixture-code&state=" + state)!).resume()
      return true
    }
    return NSWorkspace.shared.open(url)
  }

  /// Connects the kiosk to the church's plans.
  func connect(_ kiosk: KioskConnection) async throws {
    let started = try await kiosk.post("pco/oauth/start")
    try await kiosk.post("pco/oauth/finish", try await authorize(started["url"] as? String, .services))
  }

  /// Signs this person in to a kiosk. `kioskID` is its pinned certificate.
  func signIn(to kiosk: KioskConnection, kioskID: String) async throws {
    let started = try await kiosk.post("auth/planning-center/start")
    // Another device could pass on some other kiosk's sign-in and collect the code.
    guard let url = started["url"] as? String, let binding = started["binding"] as? String,
      Self.validate(url, .identity)?.state == Self.hash("\(binding).\(kioskID)")
    else { throw KioskError(status: 502, message: kioskText("This kiosk could not prove that the sign-in is its own.")) }
    try await kiosk.post("auth/planning-center/finish", try await authorize(url, .identity))
  }

  /// Signs in to the app itself, to show who is using it.
  func person() async throws -> Person {
    let verifier = Self.random(), state = Self.random(), nonce = Self.random()
    var parts = URLComponents(string: Self.server + "authorize")!
    parts.queryItems = [
      "client_id": Self.clientID, "redirect_uri": Self.callback, "response_type": "code", "scope": Scope.identity.rawValue,
      "state": state, "nonce": nonce, "code_challenge": Self.hash(verifier), "code_challenge_method": "S256",
    ].map { URLQueryItem(name: $0.key, value: $0.value) }
    let code = try await authorize(parts.url?.absoluteString, .identity)["code"] as? String ?? ""
    if Self.synthetic { return Person(id: "501", name: "Sam Example", organizationID: "77", organization: "Synthetic church") }
    let reply = try await Self.form("token", ["grant_type": "authorization_code", "redirect_uri": Self.callback, "code": code, "code_verifier": verifier])
    if let token = (reply["refresh_token"] ?? reply["access_token"]) as? String { _ = try? await Self.form("revoke", ["token": token]) }
    guard let person = Self.read(reply["id_token"] as? String ?? "", nonce: nonce) else {
      throw KioskError(status: 502, message: kioskText("Planning Center did not say who signed in. Try again."))
    }
    return person
  }

  func cancel() { listener?.stop(); listener = nil }

  private func authorize(_ text: String?, _ scope: Scope) async throws -> JSON {
    guard let (url, state) = Self.validate(text ?? "", scope) else {
      throw KioskError(status: 502, message: kioskText("The kiosk sent an invalid Planning Center address."))
    }
    cancel()
    let listener = LoopbackListener(state: state)
    self.listener = listener
    defer { listener.stop(); if self.listener === listener { self.listener = nil } }
    try await listener.start()
    guard open(url) else { throw KioskError(status: 0, message: kioskText("Could not open your browser.")) }
    return ["code": try await listener.code(), "state": state]
  }

  /// Accepts only this app's own Planning Center sign-in page.
  nonisolated static func validate(_ text: String, _ scope: Scope) -> (url: URL, state: String)? {
    guard let parts = URLComponents(string: text), parts.scheme == "https", parts.host == "api.planningcenteronline.com",
      parts.port == nil || parts.port == 443, parts.path == "/oauth/authorize", parts.user == nil, parts.password == nil,
      parts.fragment == nil, let items = parts.queryItems, let url = parts.url
    else { return nil }
    let values = Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { _, _ in "" })
    let expected = ["client_id": clientID, "redirect_uri": callback, "response_type": "code", "scope": scope.rawValue, "code_challenge_method": "S256"]
    let random = ["state", "nonce", "code_challenge"]
    guard items.count == expected.count + random.count, values.count == items.count, expected.allSatisfy({ values[$0.key] == $0.value }),
      random.allSatisfy({ values[$0]?.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil }), let state = values["state"]
    else { return nil }
    return (url, state)
  }

  /// The token comes straight from Planning Center over HTTPS, so its signature
  /// needs no separate check.
  nonisolated static func read(_ token: String, nonce: String, now: Date = .now) -> Person? {
    let parts = token.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3 else { return nil }
    var text = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    text += String(repeating: "=", count: (4 - text.count % 4) % 4)
    guard let data = Data(base64Encoded: text), let claims = try? JSONSerialization.jsonObject(with: data) as? JSON,
      claims["iss"] as? String == "https://api.planningcenteronline.com", claims["aud"] as? String == clientID,
      claims["nonce"] as? String == nonce, let expires = claims["exp"] as? Double, expires > now.timeIntervalSince1970 - 600,
      let id = number(claims["sub"]), let organizationID = number(claims["organization_id"])
    else { return nil }
    return Person(id: id, name: claims["name"] as? String ?? kioskText("Planning Center user"), organizationID: organizationID,
      organization: claims["organization_name"] as? String ?? "")
  }
  nonisolated private static func number(_ value: Any?) -> String? {
    let text = (value as? String) ?? (value as? Int).map(String.init) ?? ""
    return text.range(of: "^[0-9]{1,20}$", options: .regularExpression) == nil ? nil : text
  }

  nonisolated static func hash(_ text: String) -> String { encode(Data(SHA256.hash(data: Data(text.utf8)))) }
  nonisolated private static func random() -> String { encode(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }) }
  nonisolated private static func encode(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }

  nonisolated private static func form(_ path: String, _ values: [String: String]) async throws -> JSON {
    var request = URLRequest(url: URL(string: server + path)!, timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.httpBody = Data(values.merging(["client_id": clientID]) { $1 }.map {
      "\($0.key)=" + $0.value.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    }.joined(separator: "&").utf8)
    let session = URLSession(configuration: .ephemeral)
    defer { session.finishTasksAndInvalidate() }
    let (data, response) = try await session.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode ?? 500 < 300 else {
      throw KioskError(status: 502, message: kioskText("Planning Center could not complete sign-in. Try again."))
    }
    return (try? JSONSerialization.jsonObject(with: data) as? JSON) ?? [:]
  }
}

/// Waits on this Mac's own address for the browser to return.
private final class LoopbackListener: @unchecked Sendable {
  private let state: String
  private let queue = DispatchQueue(label: "servicetimer.sign-in")
  private var listener: NWListener?
  private var result: Result<String, Error>?
  private var opening: CheckedContinuation<Void, Error>?
  private var waiting: CheckedContinuation<String, Error>?

  init(state: String) { self.state = state }

  /// The port can stay in use for a moment after the sign-in before this one.
  func start() async throws {
    for attempt in 1... {
      do { try await open(); break } catch let error as KioskError {
        if queue.sync(execute: { result != nil }) { throw CancellationError() }
        if attempt == 15 { throw error }
        try await Task.sleep(for: .milliseconds(200))
      }
    }
    queue.asyncAfter(deadline: .now() + 600) { [weak self] in
      self?.finish(.failure(KioskError(status: 0, message: kioskText("Sign-in timed out. Try again."))))
    }
  }

  private func open() async throws {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 3001)
    parameters.allowLocalEndpointReuse = true
    let busy = KioskError(status: 409, message: kioskText("Another sign-in is open on this Mac. Close it and try again."))
    guard let listener = try? NWListener(using: parameters) else { throw busy }
    listener.newConnectionHandler = { [weak self] in self?.accept($0) }
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async { [self, listener] in
        opening = continuation
        self.listener = listener
        listener.stateUpdateHandler = { [weak self, weak listener] state in
          switch state {
          case .ready: self?.opening?.resume(); self?.opening = nil
          case .failed, .waiting, .cancelled:
            listener?.stateUpdateHandler = nil
            listener?.cancel()
            self?.opening?.resume(throwing: busy)
            self?.opening = nil
          default: break
          }
        }
        listener.start(queue: queue)
      }
    }
  }

  func code() async throws -> String {
    try await withCheckedThrowingContinuation { continuation in
      queue.async { [self] in
        if let result { continuation.resume(with: result) } else { waiting = continuation }
      }
    }
  }
  func stop() {
    // Connections that are already open still deliver their page.
    queue.async { [self] in
      finish(.failure(CancellationError()))
      listener?.cancel()
    }
  }
  private func finish(_ value: Result<String, Error>) {
    guard result == nil else { return }
    result = value
    waiting?.resume(with: value)
    waiting = nil
  }

  private func accept(_ connection: NWConnection) {
    connection.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 10) { connection.cancel() }
    connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [self] data, _, _, _ in
      let line = data.flatMap { String(data: $0, encoding: .utf8) }?.components(separatedBy: "\r\n").first?.split(separator: " ") ?? []
      let query = line.count == 3 && line[0] == "GET" ? URLComponents(string: String(line[1])) : nil
      let values = { (name: String) in query?.queryItems?.filter { $0.name == name }.compactMap(\.value) ?? [] }
      let title, text: String
      if result != nil || query?.path != "/api/pco/oauth/callback" || values("state") != [state] {
        (title, text) = (kioskText("This page has expired"), kioskText("Return to Service Timer and start again."))
      } else if values("code").count == 1, let code = values("code").first, !code.isEmpty, code.count <= 2048 {
        finish(.success(code))
        (title, text) = (kioskText("You are signed in"), kioskText("Close this page and return to Service Timer."))
      } else {
        finish(.failure(KioskError(status: 400, message: kioskText("Planning Center sign-in was cancelled."))))
        (title, text) = (kioskText("Sign-in cancelled"), kioskText("Return to Service Timer to try again."))
      }
      let page = signInPage(title: title, text: text)
      let head = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: \(page.utf8.count)\r\nConnection: close\r\n\r\n"
      connection.send(content: Data((head + page).utf8), completion: .contentProcessed { _ in connection.cancel() })
    }
  }
}

/// Callback copy uses the same language as the app that opened the browser.
func signInPage(title: String, text: String) -> String {
  func escaped(_ value: String) -> String {
    value.replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
  }
  return """
    <!doctype html><html lang="\(KioskStrings.language)"><meta charset="utf-8"><title>\(escaped(title)) · Service Timer</title>
    <style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;display:grid;place-content:center;height:90vh;text-align:center}h1{font-size:28px;margin:0}</style>
    <h1>\(escaped(title))</h1><p>\(escaped(text))</p></html>
    """
}
