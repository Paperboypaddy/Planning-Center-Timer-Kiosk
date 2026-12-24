import CryptoKit
import Foundation
import Security

struct DisplayConnection: Codable, Equatable, Sendable {
  let address: URL
  let fingerprint: String
  let token: String?

  init(address: String, fingerprint: String, token: String? = nil) throws {
    guard let url = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
      url.scheme == "https", let host = url.host, !host.isEmpty,
      url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
      url.path.isEmpty || url.path == "/", let endpoint = url.url
    else { throw DisplayError.address }
    let pin = fingerprint.lowercased().filter { !$0.isWhitespace && $0 != ":" && $0 != "-" }
    guard pin.count == 64 && pin.allSatisfy({ "0123456789abcdef".contains($0) }) else {
      throw DisplayError.fingerprint
    }
    self.address = endpoint
    self.fingerprint = pin
    self.token = token
  }

  func request<Response: Decodable>(_ path: String, body: [String: String]? = nil) async throws
    -> Response
  {
    let delegate = PinnedSession(fingerprint: fingerprint, host: address.host ?? "")
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 4
    configuration.timeoutIntervalForResource = 6
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    var request = URLRequest(url: address.appendingPathComponent("api/tv-display/\(path)"))
    request.cachePolicy = .reloadIgnoringLocalCacheData
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw DisplayError.response }
    if http.statusCode == 401 { throw DisplayError.unauthorized }
    guard http.statusCode == 200, data.count < 128_000 else { throw DisplayError.response }
    return try JSONDecoder().decode(Response.self, from: data)
  }

  private static let key = "com.paperboypaddy.servicetimer.tv.display"
  private static var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: key,
      kSecAttrAccount as String: "display",
    ]
  }
  func save() throws {
    let data = try JSONEncoder().encode(self)
    let values = [kSecValueData as String: data]
    let updated = SecItemUpdate(Self.query as CFDictionary, values as CFDictionary)
    if updated == errSecSuccess { return }
    guard updated == errSecItemNotFound else { throw DisplayError.storage }
    var item = Self.query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw DisplayError.storage }
  }
  static func restore() -> Self? {
    var query = Self.query
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data
    else { return nil }
    return try? JSONDecoder().decode(Self.self, from: data)
  }
  static func forget() { SecItemDelete(query as CFDictionary) }
}

private final class PinnedSession: NSObject, URLSessionDelegate, URLSessionTaskDelegate,
  @unchecked Sendable
{
  let fingerprint: String
  let host: String
  init(fingerprint: String, host: String) {
    self.fingerprint = fingerprint
    self.host = host
  }
  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let protection = challenge.protectionSpace
    guard protection.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      protection.host.caseInsensitiveCompare(host) == .orderedSame,
      let trust = protection.serverTrust,
      let certificate = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    let actual = SHA256.hash(data: SecCertificateCopyData(certificate) as Data).map {
      String(format: "%02x", $0)
    }.joined()
    guard actual == fingerprint else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    // The administrator supplies the exact certificate pin. Evaluate the leaf
    // as an explicit trust anchor for the configured host, including validity.
    SecTrustSetPolicies(trust, SecPolicyCreateBasicX509())
    SecTrustSetAnchorCertificates(trust, [certificate] as CFArray)
    SecTrustSetAnchorCertificatesOnly(trust, true)
    guard SecTrustEvaluateWithError(trust, nil) else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

enum DisplayError: LocalizedError {
  case address, fingerprint, unauthorized, response, storage
  var errorDescription: String? {
    switch self {
    case .address: "Enter a valid HTTPS server address."
    case .fingerprint: "Enter the 64-character server fingerprint."
    case .unauthorized: "The setup code or display session was rejected."
    case .response: "The kiosk did not return a valid display response."
    case .storage: "Could not securely save the display pairing."
    }
  }
}

struct Enrollment: Decodable { let token: String }
struct DisplaySnapshot: Decodable {
  struct Pairing: Decodable {
    let emojis: String?
    let ttl: Double?
  }
  struct QR: Decodable {
    let rows: [String]
    let ttl: Double
  }
  let now: Double
  let active: Bool
  let name, title, next, cue, mode, display: String?
  let deadline, remaining, warning: Double?
  let hold: Bool?
  let pairing: Pairing?
  let qr: QR?
  let setupRequired, pcoConnected: Bool?
  let locator, symbols, organization: String?
  func seconds(age: Double) -> Double {
    (deadline.map { $0 - now - age * 1000 } ?? remaining ?? 0) / 1000
  }
  func countdown(age: Double) -> String {
    let raw = Int(ceil(seconds(age: age)))
    let n = abs(raw)
    let prefix = raw < 0 ? "+" : ""
    return prefix
      + (n >= 3600
        ? String(format: "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60)
        : String(format: "%02d:%02d", n / 60, n % 60))
  }
}
