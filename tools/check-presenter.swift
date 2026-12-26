// Compile with apple/Host/PresenterOutput.swift. The session uses a synthetic
// URL protocol for every request and never opens a socket.
import Foundation
#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

private final class Fixture: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    let url = request.url!
    precondition(url.host == "192.168.0.2" && url.port == 1025)
    precondition(request.value(forHTTPHeaderField: "Authorization") == nil)
    precondition(request.value(forHTTPHeaderField: "Cookie") == nil)
    let status: Int
    switch (request.httpMethod, url.path) {
    case ("GET", "/v1/macro/intro_1-A/trigger"): status = 204
    case ("GET", "/v1/timer/clock_1/start"), ("GET", "/v1/timer/clock_1/stop"): status = 204
    case ("PUT", "/v1/stage/message"):
      precondition(request.value(forHTTPHeaderField: "Content-Type") == "text/plain; charset=utf-8")
      status = 200
    case ("DELETE", "/v1/stage/message"): status = 202
    case ("GET", "/v1/macro/error/trigger"): status = 503
    case ("GET", "/v1/macro/moved/trigger"): status = 302
    default: preconditionFailure("Unexpected request")
    }
    let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

@main struct PresenterCheck {
  static func main() async throws {
    let macro = "/v1/macro/intro_1-A/trigger"
    let stage = "/v1/stage/message"
    for address in ["127.0.0.1", "10.0.00.1", "10.1", "172.32.0.1", "192.0.2.5", "example.org", "10.0.0.1:80"] {
      precondition(PresenterOutput(address: address, method: "GET", path: macro, body: "", port: 80).request() == nil)
    }
    for (method, path, body, expected) in [
      ("GET", "/v1/timer/clock_1/start", "", true), ("GET", "/v1/timer/clock_1/stop", "", true),
      ("GET", "/v1/timer/clock_1/trigger", "", false), ("GET", "/v1/macro/clock_1/start", "", false),
      ("GET", "/v1/timer/a/b/start", "", false), ("GET", "/v1/timer/clock_1/start", "x", false),
      ("GET", macro, "", true), ("PUT", stage, "Ready 🎤", true), ("DELETE", stage, "", true),
      ("GET", "/v1/macro/error/trigger", "", false), ("GET", "/v1/macro/moved/trigger", "", false),
      ("GET", "/v1/macro/../trigger", "", false), ("GET", macro + "?query", "", false),
      ("PUT", stage, " ", false), ("PUT", stage, String(repeating: "a", count: 181), false),
      ("DELETE", stage, "wrong", false), ("POST", stage, "wrong", false),
    ] {
      let data = try JSONSerialization.data(withJSONObject: [
        "address": "192.168.0.2", "port": 1025, "method": method, "path": path, "body": body,
        "headers": ["Authorization": "test", "Cookie": "test"],
      ])
      let config = URLSessionConfiguration.ephemeral
      config.protocolClasses = [Fixture.self]
      let accepted = await withCheckedContinuation { continuation in
        PresenterOutput.send(String(decoding: data, as: UTF8.self), config: config) { continuation.resume(returning: $0) }
      }
      precondition(accepted == expected, "Unexpected result for \(method) \(path)")
    }
    print("ProPresenter request and response checks passed")
  }
}
