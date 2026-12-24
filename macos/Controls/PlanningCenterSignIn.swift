import AppKit
import Foundation
import Network

/// Signs a kiosk in to Planning Center with the browser on this Mac. The kiosk
/// keeps the PKCE verifier and the tokens. This Mac only passes on the one-time
/// code that the browser brings back.
@MainActor final class PlanningCenterSignIn {
  nonisolated static let clientID = "fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079"
  nonisolated static let callback = "http://127.0.0.1:3001/api/pco/oauth/callback"

  private var listener: LoopbackListener?
  var open: (URL) -> Bool = { url in
    #if DEBUG
      if ProcessInfo.processInfo.environment["SERVICE_TIMER_QA_SYNTHETIC_PCO"] == "1", let state = validate(url.absoluteString)?.state {
        URLSession.shared.dataTask(with: URL(string: callback + "?code=fixture-code&state=" + state)!).resume()
        return true
      }
    #endif
    return NSWorkspace.shared.open(url)
  }

  func connect(_ kiosk: KioskConnection) async throws {
    let started = try await kiosk.post("pco/oauth/start")
    guard let text = started["url"] as? String, let (url, state) = Self.validate(text) else {
      throw KioskError(status: 502, message: "The kiosk sent an invalid Planning Center address.")
    }
    cancel()
    let listener = LoopbackListener(state: state)
    self.listener = listener
    defer { listener.stop(); if self.listener === listener { self.listener = nil } }
    try await listener.start()
    guard open(url) else { throw KioskError(status: 0, message: "Could not open your browser.") }
    let code = try await listener.code()
    try await kiosk.post("pco/oauth/finish", ["code": code, "state": state])
  }
  func cancel() { listener?.stop(); listener = nil }

  /// Accepts only this app's own Planning Center sign-in page.
  nonisolated static func validate(_ text: String) -> (url: URL, state: String)? {
    guard let parts = URLComponents(string: text), parts.scheme == "https", parts.host == "api.planningcenteronline.com",
      parts.port == nil || parts.port == 443, parts.path == "/oauth/authorize", parts.user == nil, parts.password == nil,
      parts.fragment == nil, let items = parts.queryItems, let url = parts.url
    else { return nil }
    let values = Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { _, _ in "" })
    let expected = ["client_id": clientID, "redirect_uri": callback, "response_type": "code", "scope": "services", "code_challenge_method": "S256"]
    let token = "^[A-Za-z0-9_-]{43}$"
    guard items.count == expected.count + 2, values.count == items.count, expected.allSatisfy({ values[$0.key] == $0.value }),
      let state = values["state"], state.range(of: token, options: .regularExpression) != nil,
      values["code_challenge"]?.range(of: token, options: .regularExpression) != nil
    else { return nil }
    return (url, state)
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

  func start() async throws {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 3001)
    parameters.allowLocalEndpointReuse = true
    let busy = KioskError(status: 409, message: "Another sign-in is open on this Mac. Close it and try again.")
    guard let listener = try? NWListener(using: parameters) else { throw busy }
    self.listener = listener
    listener.newConnectionHandler = { [weak self] in self?.accept($0) }
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async { [self] in opening = continuation }
      listener.stateUpdateHandler = { [weak self] state in
        switch state {
        case .ready: self?.opening?.resume(); self?.opening = nil
        case .failed, .waiting, .cancelled: self?.opening?.resume(throwing: busy); self?.opening = nil
        default: break
        }
      }
      listener.start(queue: queue)
    }
    queue.asyncAfter(deadline: .now() + 600) { [weak self] in
      self?.finish(.failure(KioskError(status: 0, message: "Sign-in timed out. Try again.")))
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
    // Let the last page reach the browser first.
    queue.async { [self] in
      finish(.failure(CancellationError()))
      queue.asyncAfter(deadline: .now() + 1) { [listener] in listener?.cancel() }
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
        (title, text) = ("This page has expired", "Return to Service Timer and start again.")
      } else if values("code").count == 1, let code = values("code").first, !code.isEmpty, code.count <= 2048 {
        finish(.success(code))
        (title, text) = ("You are signed in", "Close this page and return to Service Timer.")
      } else {
        finish(.failure(KioskError(status: 400, message: "Planning Center sign-in was cancelled.")))
        (title, text) = ("Sign-in cancelled", "Return to Service Timer to try again.")
      }
      let page = """
        <!doctype html><html lang="en"><meta charset="utf-8"><title>Service Timer</title>
        <style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;display:grid;place-content:center;height:90vh;text-align:center}h1{font-size:28px;margin:0}</style>
        <h1>\(title)</h1><p>\(text)</p></html>
        """
      let head = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: \(page.utf8.count)\r\nConnection: close\r\n\r\n"
      connection.send(content: Data((head + page).utf8), completion: .contentProcessed { _ in connection.cancel() })
    }
  }
}
