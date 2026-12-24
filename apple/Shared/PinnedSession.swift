import CryptoKit
import Foundation
import Security

/// Trusts exactly one certificate, the one shown on the kiosk, for one host.
final class PinnedSession: NSObject, URLSessionDelegate, URLSessionTaskDelegate,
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
