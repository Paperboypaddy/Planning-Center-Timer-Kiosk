import Foundation
import JavaScriptCore
import Network
import OSLog
import Security

/// The bundled host runs on a serial queue for its complete lifetime. The
/// display calls it directly, while controllers use an authenticated TLS API.
final class TVHostRuntime: @unchecked Sendable {
  static let shared = TVHostRuntime()
  static let demonstration = TVHostRuntime(demo: true)
  private let demo: Bool
  private init(demo: Bool = false) { self.demo = demo }
  private let queue = DispatchQueue(label: "servicetimer.tv.host")
  private let network = DispatchQueue(label: "servicetimer.tv.listener")
  private var listener: NWListener?
  private var engine: JSContext?
  private var refreshTimer: DispatchSourceTimer?
  private var port: UInt16 = 0
  private let logger = Logger(subsystem: "com.paperboypaddy.servicetimer.tv", category: "Host")

  func start() {
    queue.async { [self] in
      guard engine == nil else { return }
      do {
        let platform = try TVHostPlatform(demo: demo)
        guard let context = JSContext(),
          let url = Bundle.main.url(forResource: "service-timer-host", withExtension: "js"),
          let source = try? String(contentsOf: url, encoding: .utf8)
        else {
          logger.error("Host bundle or TLS identity unavailable")
          return
        }
        let bridge = JSValue(newObjectIn: context)!
        let call: @convention(block) (String, String) -> String = { method, raw in
          platform.call(method, raw)
        }
        bridge.setObject(call, forKeyedSubscript: "call" as NSString)
        context.setObject(bridge, forKeyedSubscript: "TVNative" as NSString)
        context.setObject(demo, forKeyedSubscript: "TVNativeDemo" as NSString)
        context.evaluateScript(source)
        guard context.exception == nil,
          context.objectForKeyedSubscript("serviceTimerDispatch")?.isObject == true
        else {
          logger.error("Host runtime initialization failed")
          return
        }
        if demo {
          engine = context
          _ = context.objectForKeyedSubscript("serviceTimerDemoAction")?.call(withArguments: ["load"])
        }
        guard let identity = platform.identity, let localIdentity = sec_identity_create(identity) else {
          if !demo { logger.error("TLS identity unavailable") }
          return
        }
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, localIdentity)
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
        let parameters = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
        let server = try NWListener(using: parameters, on: .any)
        server.service = .init(name: demo ? "Service Timer Demo TV" : "Service Timer Apple TV", type: "_servicetimer._tcp")
        server.stateUpdateHandler = { [weak self, weak server] state in
          if case .ready = state, let port = server?.port?.rawValue {
            self?.queue.async { [weak self] in
              self?.port = port
              self?.logger.info("Local TLS listener ready on port \(port)")
            }
          }
          if case .failed = state { self?.logger.error("Local TLS listener failed") }
        }
        server.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        engine = context
        listener = server
        server.start(queue: network)
        let refresh = DispatchSource.makeTimerSource(queue: queue)
        refresh.schedule(deadline: .now() + 180, repeating: 180)
        refresh.setEventHandler { [weak self] in
          _ = self?.engine?.objectForKeyedSubscript("serviceTimerRefresh")?.call(withArguments: [])
        }
        refreshTimer = refresh
        refresh.resume()
      } catch {
        logger.error("Host platform initialization failed: \(String(describing: error), privacy: .public)")
        if !demo { engine = nil }
        listener = nil
      }
    }
  }

  func stop() {
    queue.async { [self] in
      refreshTimer?.cancel()
      refreshTimer = nil
      listener?.cancel()
      listener = nil
      engine = nil
      port = 0
    }
  }

  private func addresses() -> [String] {
    guard port != 0 else { return [] }
    var result = [String]()
    var head: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&head) == 0 else { return [] }
    defer { freeifaddrs(head) }
    var entry = head
    while let current = entry {
      let item = current.pointee
      if let addr = item.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET),
        (item.ifa_flags & UInt32(IFF_LOOPBACK)) == 0, (item.ifa_flags & UInt32(IFF_UP)) != 0
      {
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(
          addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST
        ) == 0 {
          let address = String(cString: host)
          if !address.hasPrefix("169.254.") { result.append("https://\(address):\(port)") }
        }
      }
      entry = item.ifa_next
    }
    return result
  }

  func display() async -> DisplaySnapshot? {
    await withCheckedContinuation { continuation in
      queue.async { [self] in
        guard let data = try? JSONSerialization.data(withJSONObject: addresses()),
          let raw = String(data: data, encoding: .utf8),
          let result = engine?.objectForKeyedSubscript("serviceTimerDisplay")?.call(withArguments: [
            raw
          ])?.toString(),
          let decoded = try? JSONDecoder().decode(DisplaySnapshot.self, from: Data(result.utf8))
        else {
          continuation.resume(returning: nil)
          return
        }
        continuation.resume(returning: decoded)
      }
    }
  }

  func demoAction(_ action: String) {
    guard demo else { return }
    queue.async { [self] in
      _ = engine?.objectForKeyedSubscript("serviceTimerDemoAction")?.call(withArguments: [action])
    }
  }

  private func accept(_ connection: NWConnection) {
    let peer: String
    if case .hostPort(let host, _) = connection.endpoint {
      peer = String(describing: host)
    } else {
      peer = "unknown"
    }
    connection.start(queue: network)
    // A bounded timeout also covers handshake and incomplete requests.
    network.asyncAfter(deadline: .now() + 50) { connection.cancel() }
    receive(connection, peer: peer, data: Data())
  }

  private func receive(_ connection: NWConnection, peer: String, data: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) {
      [weak self] chunk, _, complete, error in
      guard let self, error == nil else {
        connection.cancel()
        return
      }
      let bytes = data + (chunk ?? Data())
      guard bytes.count <= 80_000 else {
        self.send(connection, status: 413, body: ["error": "Request too large."])
        return
      }
      if let headerEnd = bytes.range(of: Data([13, 10, 13, 10])) {
        guard headerEnd.lowerBound <= 16_384,
          let header = String(data: bytes[..<headerEnd.lowerBound], encoding: .utf8)
        else {
          self.send(connection, status: 400, body: ["error": "Invalid request."])
          return
        }
        let lines = header.components(separatedBy: "\r\n")
        let first = lines.first?.split(separator: " ") ?? []
        guard first.count == 3, ["GET", "POST", "DELETE"].contains(String(first[0])),
          first[2] == "HTTP/1.1",
          let target = URLComponents(string: String(first[1])), target.host == nil,
          target.path.hasPrefix("/api/")
        else {
          self.send(connection, status: 400, body: ["error": "Invalid request."])
          return
        }
        var headers = [String: String]()
        for line in lines.dropFirst() {
          guard let colon = line.firstIndex(of: ":"), !line.isEmpty else {
            self.send(connection, status: 400, body: ["error": "Invalid request headers."])
            return
          }
          let name = line[..<colon].lowercased()
          let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
          guard headers[name] == nil, !name.isEmpty else {
            self.send(connection, status: 400, body: ["error": "Invalid request headers."])
            return
          }
          headers[name] = value
        }
        let method = String(first[0])
        guard headers["transfer-encoding"] == nil,
          let length = Int(headers["content-length"] ?? (method == "POST" ? "-1" : "0")),
          (0...65_536).contains(length)
        else {
          self.send(connection, status: 400, body: ["error": "Invalid request body."])
          return
        }
        let start = headerEnd.upperBound
        if bytes.count >= start + length {
          let body: Any
          if length == 0 {
            body = NSNull()
          } else {
            guard
              let parsed = try? JSONSerialization.jsonObject(with: bytes[start..<start + length]),
              parsed is [String: Any]
            else {
              self.send(connection, status: 400, body: ["error": "Invalid JSON."])
              return
            }
            body = parsed
          }
          let query = Dictionary(
            target.queryItems?.map { ($0.name, $0.value ?? "") } ?? [],
            uniquingKeysWith: { first, _ in first })
          self.dispatch(
            connection,
            request: [
              "method": method, "path": target.path, "headers": headers, "body": body, "peer": peer,
              "query": query,
            ])
          return
        }
      } else if bytes.count > 16_384 {
        self.send(connection, status: 400, body: ["error": "Invalid request headers."])
        return
      }
      if complete { connection.cancel() } else { self.receive(connection, peer: peer, data: bytes) }
    }
  }

  private func dispatch(_ connection: NWConnection, request: [String: Any]) {
    queue.async { [self] in
      guard let data = try? JSONSerialization.data(withJSONObject: request),
        let raw = String(data: data, encoding: .utf8),
        let promise = engine?.objectForKeyedSubscript("serviceTimerDispatch")?.call(withArguments: [
          raw
        ])
      else {
        send(connection, status: 503, body: ["error": "TV host is starting."])
        return
      }
      let success: @convention(block) (String) -> Void = { result in
        guard
          let parsed = try? JSONSerialization.jsonObject(with: Data(result.utf8)) as? [String: Any],
          let status = parsed["status"] as? Int, let body = parsed["body"] as? [String: Any]
        else {
          self.send(connection, status: 502, body: ["error": "Invalid host response."])
          return
        }
        self.send(
          connection, status: status, body: body,
          headers: parsed["headers"] as? [String: String] ?? [:])
      }
      let failure: @convention(block) (JSValue) -> Void = { _ in
        self.send(connection, status: 502, body: ["error": "Could not complete TV request."])
      }
      promise.invokeMethod("then", withArguments: [success, failure])
    }
  }

  private func send(
    _ connection: NWConnection, status: Int, body: [String: Any], headers: [String: String] = [:]
  ) {
    guard let data = try? JSONSerialization.data(withJSONObject: body) else {
      connection.cancel()
      return
    }
    var head =
      "HTTP/1.1 \(status) \(status < 400 ? "OK" : "Error")\r\nContent-Type: application/json\r\nContent-Length: \(data.count)\r\nConnection: close\r\n"
    for (name, value) in headers
    where !name.contains("\r") && !name.contains("\n") && !value.contains("\r")
      && !value.contains("\n")
    {
      head += "\(name): \(value)\r\n"
    }
    connection.send(
      content: Data((head + "\r\n").utf8) + data,
      completion: .contentProcessed { _ in connection.cancel() })
  }
}
