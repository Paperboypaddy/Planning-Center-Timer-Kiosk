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
