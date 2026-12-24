import CryptoKit
import Foundation
import Security

private enum HostFailure: Error {
  case platform
  case keychain(OSStatus)
  case identity(String)
}

private func sha(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }
private func base64URL(_ data: Data) -> String {
  data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}
private func random(_ count: Int) throws -> Data {
  guard (1...1024).contains(count) else { throw HostFailure.platform }
  var bytes = Data(count: count)
  let result = bytes.withUnsafeMutableBytes {
    SecRandomCopyBytes(kSecRandomDefault, count, $0.baseAddress!)
  }
  guard result == errSecSuccess else { throw HostFailure.platform }
  return bytes
}

private enum KeychainHost {
  static func query(_ name: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "servicetimer.tv.host", kSecAttrAccount as String: name,
    ]
  }
  static func read(_ name: String) throws -> Data? {
    var request = query(name)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = item as? Data else { throw HostFailure.platform }
    return data
  }
  static func save(_ name: String, _ data: Data) throws {
    let status = SecItemUpdate(
      query(name) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecSuccess { return }
    guard status == errSecItemNotFound else { throw HostFailure.keychain(status) }
    var request = query(name)
    request[kSecValueData as String] = data
    request[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    guard SecItemAdd(request as CFDictionary, nil) == errSecSuccess else {
      throw HostFailure.platform
    }
  }
  static func remove(_ name: String) throws {
    let status = SecItemDelete(query(name) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw HostFailure.keychain(status)
    }
  }
}

// The identity is generated locally, and its private key never leaves Keychain.
// This small DER encoder uses standard X.509/RSA OIDs and Security's signer.
private enum CertificateBuilder {
  static func der(_ tag: UInt8, _ bytes: Data) -> Data {
    var length = bytes.count
    var prefix = Data([tag])
    if length < 128 {
      prefix.append(UInt8(length))
    } else {
      var digits = [UInt8]()
      while length > 0 {
        digits.insert(UInt8(length & 255), at: 0)
        length >>= 8
      }
      prefix.append(0x80 | UInt8(digits.count))
      prefix.append(contentsOf: digits)
    }
    return prefix + bytes
  }
  static func sequence(_ parts: Data...) -> Data { der(0x30, parts.reduce(Data(), +)) }
  static func oid(_ bytes: [UInt8]) -> Data { der(0x06, Data(bytes)) }
  static func integer(_ bytes: Data) -> Data {
    der(0x02, (bytes.first ?? 0) >= 128 ? Data([0]) + bytes : bytes)
  }
  static func bits(_ bytes: Data) -> Data { der(0x03, Data([0]) + bytes) }
  static let rsa = sequence(oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 1, 1, 1]), der(0x05, Data()))
  static let signatureAlgorithm = sequence(
    oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 1, 1, 11]), der(0x05, Data()))
  static func time(_ date: Date) -> Data {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    formatter.dateFormat = "yyyyMMddHHmmss'Z'"
    return der(0x18, Data(formatter.string(from: date).utf8))
  }
  static func certificate(_ key: SecKey) throws -> Data {
    guard let pub = SecKeyCopyPublicKey(key),
      let pubBytes = SecKeyCopyExternalRepresentation(pub, nil) as Data?
    else { throw HostFailure.platform }
    let name = sequence(
      der(0x31, sequence(oid([0x55, 0x04, 0x03]), der(0x0c, Data("Service Timer TV".utf8)))))
    let now = Date()
    let validity = sequence(
      time(now.addingTimeInterval(-86400)), time(now.addingTimeInterval(10 * 365 * 86400)))
    let tbs = sequence(
      der(0xa0, integer(Data([2]))), integer(try random(16)), signatureAlgorithm, name, validity,
      name, sequence(rsa, bits(pubBytes)))
    guard
      let signature = SecKeyCreateSignature(
        key, .rsaSignatureMessagePKCS1v15SHA256, tbs as CFData, nil) as Data?
    else { throw HostFailure.platform }
    return sequence(tbs, signatureAlgorithm, bits(signature))
  }
  static func identity(demo: Bool = false) throws -> (SecIdentity, Data) {
    let tag = Data((demo ? "servicetimer.tv.demo.rsa.v1" : "servicetimer.tv.host.rsa.v1").utf8)
    // Keychain can outlive the app container. A fresh install must start
    // with a fresh identity and credentials, like a new physical kiosk.
    let marker = demo ? "serviceTimerDemoInstalled" : "serviceTimerHostInstalled"
    if !UserDefaults.standard.bool(forKey: marker) {
      for name in (demo ? ["demo-certificate"] : ["host.config", "host.oauth", "qa-host.config", "qa-host.oauth", "certificate"]) {
        try KeychainHost.remove(name)
      }
      let query: [String: Any] = [
        kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
        kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
      ]
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else {
        throw HostFailure.keychain(status)
      }
      UserDefaults.standard.set(true, forKey: marker)
    }
    let keyQuery: [String: Any] = [
      kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
      kSecAttrKeyType as String: kSecAttrKeyTypeRSA, kSecReturnRef as String: true,
    ]
    var ref: CFTypeRef?
    let status = SecItemCopyMatching(keyQuery as CFDictionary, &ref)
    let key: SecKey
    if status == errSecSuccess, let ref {
      key = (ref as! SecKey)
    } else {
      guard status == errSecItemNotFound else { throw HostFailure.platform }
      let attributes: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeRSA, kSecAttrKeySizeInBits as String: 2048,
        kSecPrivateKeyAttrs as String: [
          kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag,
          kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ],
      ]
      var error: Unmanaged<CFError>?
      guard let generated = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
        let code = error.map { CFErrorGetCode($0.takeRetainedValue()) } ?? -1
        throw HostFailure.identity("key generation: \(code)")
      }
      key = generated
    }
    let data: Data
    let certificateName = demo ? "demo-certificate" : "certificate"
    if let saved = try KeychainHost.read(certificateName) {
      data = saved
    } else {
      data = try certificate(key)
      try KeychainHost.save(certificateName, data)
    }
    guard let cert = SecCertificateCreateWithData(nil, data as CFData) else { throw HostFailure.identity("certificate parse") }
    guard let identity = SecIdentityCreate(nil, cert, key) else { throw HostFailure.identity("identity creation") }
    return (identity, data)
  }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

final class TVHostPlatform {
  let identity: SecIdentity?
  let certificate: Data
  private let folder: URL
  private let qaPco: Bool
  private let demo: Bool
  init(demo: Bool = false) throws {
    self.demo = demo
    #if DEBUG
      qaPco = ProcessInfo.processInfo.environment["SERVICE_TIMER_QA_SYNTHETIC_PCO"] == "1"
    #else
      qaPco = false
    #endif
    if demo {
      // The standalone demo remains usable if local-network identity setup fails.
      // A missing identity disables networking; it never falls back to HTTP.
      let result = try? CertificateBuilder.identity(demo: true)
      identity = result?.0
      certificate = result?.1 ?? Data()
    } else {
      (identity, certificate) = try CertificateBuilder.identity()
    }
    folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(demo ? "ServiceTimerDemo" : qaPco ? "ServiceTimerHostQA" : "ServiceTimerHost")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  }
  private func file(_ name: String) throws -> URL {
    guard !demo, ["host.timer.json", "host.timer.json.tmp"].contains(name) else {
      throw HostFailure.platform
    }
    return folder.appendingPathComponent(name)
  }
  private func http(_ args: [String: Any]) throws -> [String: Any] {
    guard !demo else { throw HostFailure.platform }
    guard let raw = args["url"] as? String, let url = URL(string: raw), url.scheme == "https",
      url.host == "api.planningcenteronline.com", url.port == nil || url.port == 443,
      url.user == nil, url.password == nil, url.fragment == nil,
      let method = args["method"] as? String, ["GET", "POST"].contains(method)
    else { throw HostFailure.platform }
    var request = URLRequest(url: url)
    request.httpMethod = method
    for (key, value) in args["headers"] as? [String: String] ?? [:] {
      request.setValue(value, forHTTPHeaderField: key)
    }
    if method == "POST", let body = args["body"] as? String { request.httpBody = Data(body.utf8) }
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 20
    config.timeoutIntervalForResource = 25
    let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    let semaphore = DispatchSemaphore(value: 0)
    final class ResultBox: @unchecked Sendable { var result: [String: Any]? }
    let box = ResultBox()
    let task = session.dataTask(with: request) { data, response, error in
      defer { semaphore.signal() }
      guard error == nil, let response = response as? HTTPURLResponse, let data,
        data.count <= 4_000_000,
        let text = String(data: data, encoding: .utf8)
      else { return }
      box.result = [
        "status": response.statusCode, "body": text,
        "headers": ["retry-after": response.value(forHTTPHeaderField: "Retry-After") ?? ""],
      ]
    }
    task.resume()
    defer { session.invalidateAndCancel() }
    guard semaphore.wait(timeout: .now() + 30) == .success, let result = box.result else {
      task.cancel()
      throw HostFailure.platform
    }
    return result
  }
  func call(_ method: String, _ raw: String) -> String {
    do {
      guard let args = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]
      else { throw HostFailure.platform }
      func string(_ key: String) throws -> String {
        guard let value = args[key] as? String else { throw HostFailure.platform }
        return value
      }
      func secretName() throws -> String {
        guard !demo else { throw HostFailure.platform }
        let name = try string("name")
        guard ["host.config", "host.oauth"].contains(name) else { throw HostFailure.platform }
        return qaPco ? "qa-" + name : name
      }
      var value: Any = NSNull()
      switch method {
      case "qaPco": value = qaPco
      case "read":
        if let data = try KeychainHost.read(secretName()) {
          value = try JSONSerialization.jsonObject(with: data)
        }
      case "save":
        let name = try secretName()
        try KeychainHost.save(
          name, JSONSerialization.data(withJSONObject: args["value"] ?? NSNull()))
      case "remove": try KeychainHost.remove(secretName())
      case "exists": value = FileManager.default.fileExists(atPath: try file(string("name")).path)
      case "readText": value = try String(contentsOf: file(string("name")), encoding: .utf8)
      case "writeText":
        try Data(string("text").utf8).write(to: file(string("name")), options: .atomic)
      case "rename":
        let source = try file(string("from"))
        let destination = try file(string("to"))
        try Data(contentsOf: source).write(to: destination, options: .atomic)
        try FileManager.default.removeItem(at: source)
      case "randomBytes": value = Array(try random(args["count"] as? Int ?? 0)).map(Int.init)
      case "randomToken": value = base64URL(try random(32))
      case "challenge": value = base64URL(sha(Data(try string("text").utf8)))
      case "sha256Hex":
        value = sha(Data(try string("text").utf8)).map { String(format: "%02x", $0) }.joined()
      case "equal":
        let a = Array(try string("a").utf8)
        let b = Array(try string("b").utf8)
        value = a.count == b.count && zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
      case "uuid": value = UUID().uuidString.lowercased()
      case "fingerprint": value = sha(certificate).base64EncodedString()
      case "symbols":
        guard let nonce = Data(base64Encoded: try string("nonce")) else {
          throw HostFailure.platform
        }
        var pool = Array("🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕")
        value = sha(certificate + nonce).prefix(5).map {
          String(pool.remove(at: Int($0) % pool.count))
        }.joined(separator: " ")
      case "http": value = try http(args)
      default: throw HostFailure.platform
      }
      return String(
        data: try JSONSerialization.data(withJSONObject: ["ok": true, "value": value]),
        encoding: .utf8) ?? "{\"ok\":false}"
    } catch { return "{\"ok\":false}" }
  }
}
