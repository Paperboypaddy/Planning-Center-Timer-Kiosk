import Foundation
#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Separate from the authenticated Planning Center session. Only the
/// supported requests can be constructed, even if saved settings are damaged.
struct PresenterOutput: Decodable {
  let address, method, path, body: String
  let port: UInt16

  func request() -> URLRequest? {
    let parts = address.split(separator: ".", omittingEmptySubsequences: false)
    let octets = parts.compactMap { UInt8($0) }
    guard port > 0, parts.count == 4, octets.count == 4,
      octets.map(String.init).joined(separator: ".") == address,
      octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1])) ||
        (octets[0] == 192 && octets[1] == 168) else { return nil }
    switch method {
    case "GET":
      let fields = path.components(separatedBy: "/")
      guard body.isEmpty, fields.count == 5, fields[0].isEmpty, fields[1] == "v1",
        (fields[2] == "macro" && fields[4] == "trigger") ||
          (fields[2] == "timer" && ["start", "stop"].contains(fields[4])),
        (1...80).contains(fields[3].utf8.count),
        fields[3].allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
      else { return nil }
    case "PUT":
      guard path == "/v1/stage/message", !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        body.unicodeScalars.count <= 180, !body.contains("\0") else { return nil }
    case "DELETE":
      guard path == "/v1/stage/message", body.isEmpty else { return nil }
    default: return nil
    }
    guard let url = URL(string: "http://\(address):\(port)\(path)") else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = method
    if method == "PUT" {
      request.setValue("text/plain; charset=utf-8", forHTTPHeaderField: "Content-Type")
      request.httpBody = Data(body.utf8)
    }
    return request
  }

  static func send(_ raw: String, config: URLSessionConfiguration = .ephemeral, completion: @escaping (Bool) -> Void) {
    guard let output = try? JSONDecoder().decode(Self.self, from: Data(raw.utf8)),
      let request = output.request() else { return completion(false) }
    config.timeoutIntervalForRequest = 2
    config.timeoutIntervalForResource = 2
    config.connectionProxyDictionary = [:]
    config.httpShouldSetCookies = false
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    let session = URLSession(configuration: config, delegate: PresenterReply(completion), delegateQueue: nil)
    session.dataTask(with: request).resume()
    session.finishTasksAndInvalidate()
  }
}

/// A session has one task and a serial delegate queue. Ignore response bodies
/// and never follow a redirect, even to another private address.
private final class PresenterReply: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  private var completion: ((Bool) -> Void)?
  init(_ completion: @escaping (Bool) -> Void) { self.completion = completion }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    completionHandler(.cancel)
    completion?((200...299).contains((response as? HTTPURLResponse)?.statusCode ?? 0))
    completion = nil
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    completion?(false)
    completion = nil
  }
}
