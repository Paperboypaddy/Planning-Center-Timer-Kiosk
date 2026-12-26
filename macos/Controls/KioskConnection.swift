import CryptoKit
import Foundation
import Network

typealias JSON = [String: Any]

struct KioskError: LocalizedError {
  let status: Int
  let message: String
  var code: String?
  var localizedMessage: String?
  var errorDescription: String? { localizedMessage ?? message }
}

/// How the control pages reach a kiosk. The kiosk app's own settings window
/// calls its host directly, and the remote uses pinned HTTPS.
protocol KioskConnection: AnyObject {
  func send(_ method: String, _ path: String, _ body: JSON?) async throws -> JSON
}
extension KioskConnection {
  func get(_ path: String) async throws -> JSON { try await send("GET", path, nil) }
  @discardableResult func post(_ path: String, _ body: JSON = [:]) async throws -> JSON { try await send("POST", path, body) }
}

func checked(_ body: JSON, status: Int) throws -> JSON {
  guard status >= 400 else { return body }
  // Keep the wire message and code intact. The host supplies localizedError
  // for display. Some listener errors occur before a request reaches the host.
  let message = body["error"] as? String ?? kioskText("The kiosk could not complete this request.")
  var localized = body["localizedError"] as? String
  if localized?.isEmpty != false {
    switch message {
    case "The kiosk is starting. Try again in a moment.": localized = kioskText("The kiosk is starting. Try again in a moment.")
    case "Invalid host response.": localized = kioskText("Invalid host response.")
    case "Could not complete the kiosk request.": localized = kioskText("Could not complete the kiosk request.")
    case "Request too large.": localized = kioskText("Request too large.")
    case "Invalid request.": localized = kioskText("Invalid request.")
    case "Invalid request headers.": localized = kioskText("Invalid request headers.")
    case "Invalid request body.": localized = kioskText("Invalid request body.")
    case "Invalid JSON.": localized = kioskText("Invalid JSON.")
    default: localized = nil
    }
  }
  throw KioskError(status: status, message: message, code: body["code"] as? String, localizedMessage: localized)
}

/// A kiosk on the network, identified by its certificate.
struct KioskAddress: Codable, Hashable, Identifiable {
  /// Base64 SHA-256 of the certificate, as in the pairing code.
  let id: String
  var name: String
  var url: URL
  var cookie: String?

  var fingerprint: String? {
    guard let data = Data(base64Encoded: id), data.count == 32 else { return nil }
    return data.map { String(format: "%02x", $0) }.joined()
  }
}

/// An address someone typed: https only, no path, user or query.
func kioskURL(_ text: String) -> URL? {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  guard var parts = URLComponents(string: trimmed.contains("://") ? trimmed : "https://" + trimmed),
    parts.scheme == "https", let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
    parts.query == nil, parts.fragment == nil, parts.path.isEmpty || parts.path == "/", (1...65535).contains(parts.port ?? 443)
  else { return nil }
  parts.path = ""
  return parts.url
}

/// The contents of a kiosk's code: servicetimer://pair?address=…&id=…&setupToken=…
struct PairingLink: Equatable {
  let addresses: [URL]
  let id: String
  let setupToken: String?

  init?(_ text: String) {
    guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
      parts.scheme == "servicetimer", parts.host == "pair", parts.path.isEmpty, parts.user == nil, let items = parts.queryItems,
      items.allSatisfy({ ["address", "id", "setupToken"].contains($0.name) })
    else { return nil }
    let values = { (name: String) in items.filter { $0.name == name }.compactMap(\.value) }
    let addresses = values("address").compactMap(kioskURL)
    guard (1...5).contains(addresses.count), addresses.count == values("address").count, values("id").count == 1,
      Data(base64Encoded: values("id")[0])?.count == 32, values("setupToken").count <= 1
    else { return nil }
    if let token = values("setupToken").first, token.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) == nil { return nil }
    self.addresses = addresses
    id = values("id")[0]
    setupToken = values("setupToken").first
  }
}

final class NetworkConnection: KioskConnection {
  let kiosk: KioskAddress
  private(set) var cookie: String?
  private let session: URLSession

  init(_ kiosk: KioskAddress) throws {
    guard let fingerprint = kiosk.fingerprint, let host = kiosk.url.host, kiosk.url.scheme == "https" else {
      throw KioskError(status: 0, message: kioskText("This kiosk's address is not valid."))
    }
    self.kiosk = kiosk
    cookie = kiosk.cookie
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.connectionProxyDictionary = [:]
    session = URLSession(configuration: configuration, delegate: PinnedSession(fingerprint: fingerprint, host: host), delegateQueue: nil)
  }
  deinit { session.invalidateAndCancel() }

  func makeRequest(_ method: String, _ path: String, _ body: JSON?) throws -> URLRequest {
    var request = URLRequest(url: kiosk.url.appendingPathComponent("api/" + path), cachePolicy: .reloadIgnoringLocalCacheData)
    request.httpMethod = method
    request.setValue(KioskStrings.language, forHTTPHeaderField: "Accept-Language")
    // The kiosk may be waiting for Planning Center.
    request.timeoutInterval = method == "POST" || path.hasPrefix("pco/") ? 35 : 6
    // Showing the QR code is a signed-in operator action.
    if let cookie, !["pairing/start", "pairing/reveal", "pairing/finish"].contains(path) {
      request.setValue(cookie, forHTTPHeaderField: "Cookie")
    }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    return request
  }

  func send(_ method: String, _ path: String, _ body: JSON?) async throws -> JSON {
    let request = try makeRequest(method, path, body)
    let (data, response): (Data, URLResponse)
    do { (data, response) = try await session.data(for: request) }
    catch let error as URLError where error.code != .cancelled {
      throw KioskError(status: 0, message: kioskText("The kiosk is not answering. Check that both devices are on the same network."))
    }
    guard let response = response as? HTTPURLResponse, !(300..<400).contains(response.statusCode),
      let json = try? JSONSerialization.jsonObject(with: data) as? JSON
    else { throw KioskError(status: 502, message: kioskText("The kiosk sent an unexpected answer.")) }
    if let header = response.value(forHTTPHeaderField: "Set-Cookie"), let pair = header.split(separator: ";").first, pair.hasPrefix("kiosk_session=") {
      cookie = pair == "kiosk_session=" ? nil : String(pair)
    }
    return try checked(json, status: response.statusCode)
  }
}

/// Completes a TLS handshake without sending anything. That proves the device
/// holds the key of the certificate it shows. Nothing is trusted yet.
func inspect(_ endpoint: NWEndpoint) async throws -> (certificate: Data, address: URL) {
  final class Box: @unchecked Sendable { var certificate: Data?; var done = false }
  let box = Box()
  let queue = DispatchQueue(label: "servicetimer.inspect")
  let tls = NWProtocolTLS.Options()
  sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, trust, complete in
    let chain = SecTrustCopyCertificateChain(sec_trust_copy_ref(trust).takeRetainedValue()) as? [SecCertificate]
    box.certificate = chain?.first.map { SecCertificateCopyData($0) as Data }
    complete(box.certificate != nil)
  }, queue)
  let parameters = NWParameters(tls: tls)
  (parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options)?.version = .v4
  let connection = NWConnection(to: endpoint, using: parameters)
  let failure = KioskError(status: 0, message: kioskText("The kiosk is not answering. Check that both devices are on the same network."))
  return try await withCheckedThrowingContinuation { continuation in
    @Sendable func finish(_ result: Result<(certificate: Data, address: URL), Error>) {
      guard !box.done else { return }
      box.done = true
      connection.cancel()
      continuation.resume(with: result)
    }
    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        guard case .hostPort(let host, let port) = connection.currentPath?.remoteEndpoint, let certificate = box.certificate,
          let url = kioskURL("\(String(describing: host).split(separator: "%")[0]):\(port)")
        else { return finish(.failure(failure)) }
        finish(.success((certificate, url)))
      case .failed, .waiting: finish(.failure(failure))
      default: break
      }
    }
    connection.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 6) { finish(.failure(failure)) }
  }
}

func certificateID(_ certificate: Data) -> String { Data(SHA256.hash(data: certificate)).base64EncodedString() }
