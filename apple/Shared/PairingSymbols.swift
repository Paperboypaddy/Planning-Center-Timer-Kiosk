import CryptoKit
import Foundation

/// The five symbols a kiosk and a controller both show while pairing. They are
/// derived from the kiosk's certificate, so a device in between shows others.
func pairingSymbols(certificate: Data, nonce: Data) -> String {
  var pool = Array("🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕")
  return SHA256.hash(data: certificate + nonce).prefix(5).map {
    String(pool.remove(at: Int($0) % pool.count))
  }.joined(separator: " ")
}

/// The controller's half of a pairing: a random number and the hash sent first.
func pairingCommitment() -> (nonce: String, commit: String) {
  let nonce = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }.base64EncodedString()
  let commit = Data(SHA256.hash(data: Data(nonce.utf8))).base64EncodedString()
    .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
  return (nonce, commit)
}

/// Joins the kiosk's number and the controller's into the seed of the symbols.
func pairingSeed(kiosk: String, phone: String) -> Data {
  Data(SHA256.hash(data: Data("\(kiosk).\(phone)".utf8)))
}
