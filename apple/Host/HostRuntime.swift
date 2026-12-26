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
  init(demo: Bool = false) { self.demo = demo }
  private let queue = DispatchQueue(label: "servicetimer.tv.host")
  private let network = DispatchQueue(label: "servicetimer.tv.listener")
  private var listener: NWListener?
  private var engine: JSContext?
  private var cueTimer: DispatchSourceTimer?
  private var refreshTimer: DispatchSourceTimer?
  private var port: UInt16 = 0
  private var failed = false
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
        if !demo {
          let send: @convention(block) (String, JSValue) -> Void = { [weak self] raw, reply in
            PresenterOutput.send(raw) { self?.answer(reply, $0) }
          }
          bridge.setObject(send, forKeyedSubscript: "sendCue" as NSString)
          let http: @convention(block) (String, JSValue) -> Void = { [weak self] raw, reply in
            platform.http(raw) { self?.answer(reply, $0) }
          }
          bridge.setObject(http, forKeyedSubscript: "sendHttp" as NSString)
        }
        context.setObject(bridge, forKeyedSubscript: "TVNative" as NSString)
        context.setObject(demo, forKeyedSubscript: "TVNativeDemo" as NSString)
        #if os(macOS)
          context.setObject(!demo, forKeyedSubscript: "TVNativeDesktop" as NSString)
          context.setObject(KioskStrings.language, forKeyedSubscript: "TVNativeLanguage" as NSString)
        #endif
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
        engine = context
        #if os(macOS)
          // A steady port keeps saved phones working without discovery.
          try listen(localIdentity, on: 8443)
        #else
          try listen(localIdentity, on: .any)
        #endif
        if !demo {
          let clock = DispatchSource.makeTimerSource(queue: queue)
          clock.schedule(deadline: .now(), repeating: .milliseconds(250))
          clock.setEventHandler { [weak self] in
            _ = self?.engine?.objectForKeyedSubscript("serviceTimerCueTick")?.call(withArguments: [])
          }
          cueTimer = clock
          clock.resume()
        }
        let refresh = DispatchSource.makeTimerSource(queue: queue)
        refresh.schedule(deadline: .now() + 180, repeating: 180)
        refresh.setEventHandler { [weak self] in
          _ = self?.engine?.objectForKeyedSubscript("serviceTimerRefresh")?.call(withArguments: [])
        }
        refreshTimer = refresh
        refresh.resume()
      } catch {
        failed = true
        logger.error("Host platform initialization failed: \(String(describing: error), privacy: .public)")
        if !demo { engine = nil }
        listener = nil
      }
    }
  }

  /// Returns the result of a request that did not hold up the host.
  private func answer(_ reply: JSValue, _ value: Any) {
    queue.async { [weak self] in
      // A TV may have switched to following another kiosk while the request
      // was in flight. Never resume a retired runtime.
      guard let engine = self?.engine, engine === reply.context else { return }
      _ = reply.call(withArguments: [value])
    }
  }

  private func listen(_ identity: sec_identity_t, on wanted: NWEndpoint.Port) throws {
    let tls = NWProtocolTLS.Options()
    sec_protocol_options_set_local_identity(tls.securityProtocolOptions, identity)
    sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
    let parameters = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
    let server: NWListener
    if SecretStore.testFolder == nil {
      server = try NWListener(using: parameters, on: wanted)
      server.service = .init(name: serviceName, type: "_servicetimer._tcp")
    } else {
      // Tests stay on this Mac, so macOS does not ask about the network.
      parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: wanted)
      server = try NWListener(using: parameters)
    }
    server.stateUpdateHandler = { [weak self, weak server] state in
      switch state {
      case .ready:
        guard let port = server?.port?.rawValue else { return }
        self?.queue.async { [weak self] in
          self?.port = port
          self?.logger.info("Local TLS listener ready on port \(port)")
        }
      case .failed:
        server?.cancel()
        self?.queue.async { [weak self] in
          guard let self, self.listener === server else { return }
          if wanted == .any { self.logger.error("Local TLS listener failed") } else { try? self.listen(identity, on: .any) }
        }
      default: break
      }
    }
    server.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
    listener = server
    server.start(queue: network)
  }

  private var serviceName: String {
    if demo { return "Service Timer Demo TV" }
    #if os(macOS)
      return "Service Timer · " + (Host.current().localizedName ?? "Mac")
    #else
      return "Service Timer Apple TV"
    #endif
  }

  func stop() {
    queue.async { [self] in
      cueTimer?.cancel()
      cueTimer = nil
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
    var result = [(interface: String, address: String)]()
    var head: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&head) == 0 else { return [] }
    defer { freeifaddrs(head) }
    var entry = head
    while let current = entry {
      let item = current.pointee
      if let addr = item.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET),
        (item.ifa_flags & UInt32(IFF_LOOPBACK)) == 0, (item.ifa_flags & UInt32(IFF_UP)) != 0,
        (item.ifa_flags & UInt32(IFF_POINTOPOINT)) == 0
      {
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(
          addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST
        ) == 0 {
          let address = String(cString: host)
          if !address.hasPrefix("169.254.") { result.append((String(cString: item.ifa_name), "https://\(address):\(port)")) }
        }
      }
      entry = item.ifa_next
    }
    // Wi-Fi and Ethernet first. Virtual machines add bridges a phone cannot reach.
    let physical = result.filter { $0.interface.hasPrefix("en") }
    return (physical.isEmpty ? result : physical).map(\.address)
  }

  func couldNotStart() async -> Bool {
    await withCheckedContinuation { continuation in queue.async { continuation.resume(returning: self.failed) } }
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

  /// Who has a connection now. Used only on `network`.
  private var open = [ObjectIdentifier: String]()

  private func accept(_ connection: NWConnection) {
    let peer: String
    if case .hostPort(let host, _) = connection.endpoint {
      peer = String(describing: host)
    } else {
      peer = "unknown"
    }
    // One device must not be able to use every connection.
    guard open.count < 64, open.values.filter({ $0 == peer }).count < 16 else { return connection.cancel() }
    let id = ObjectIdentifier(connection)
    open[id] = peer
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      switch state {
      case .failed: connection?.cancel()
      case .cancelled: self?.open[id] = nil
      default: break
      }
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
    call("serviceTimerDispatch", request) { [self] result in
      send(connection, status: result.status, body: result.body, headers: result.headers)
    }
  }

  struct Reply {
    let status: Int
    let body: [String: Any]
    var headers = [String: String]()
  }

  #if os(macOS)
    /// For this app's own windows. Network requests never reach this.
    func local(_ method: String, _ path: String, _ body: [String: Any]?) async -> Reply {
      await withCheckedContinuation { continuation in
        call("serviceTimerDispatchLocal", ["method": method, "path": "/api/" + path, "body": body ?? NSNull()]) {
          continuation.resume(returning: $0)
        }
      }
    }
  #endif

  private func call(_ function: String, _ request: [String: Any], reply: @escaping (Reply) -> Void) {
    queue.async { [self] in
      guard let data = try? JSONSerialization.data(withJSONObject: request),
        let raw = String(data: data, encoding: .utf8),
        let promise = engine?.objectForKeyedSubscript(function)?.call(withArguments: [raw]), promise.isObject
      else { return reply(Reply(status: 503, body: ["error": "The kiosk is starting. Try again in a moment."])) }
      let success: @convention(block) (String) -> Void = { result in
        guard let parsed = try? JSONSerialization.jsonObject(with: Data(result.utf8)) as? [String: Any],
          let status = parsed["status"] as? Int, let body = parsed["body"] as? [String: Any]
        else { return reply(Reply(status: 502, body: ["error": "Invalid host response."])) }
        reply(Reply(status: status, body: body, headers: parsed["headers"] as? [String: String] ?? [:]))
      }
      let failure: @convention(block) (JSValue) -> Void = { _ in
        reply(Reply(status: 502, body: ["error": "Could not complete the kiosk request."]))
      }
      promise.invokeMethod("then", withArguments: [JSValue(object: success, in: engine)!, JSValue(object: failure, in: engine)!])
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
