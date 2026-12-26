import Foundation

/// The kiosk, remote and Mac unit tests share the Controls resources. The
/// shared screen can also run in a target without them, using the English keys.
final class KioskStrings {
  static let bundle = Bundle(for: KioskStrings.self)
  static let language = bundle.localizedString(forKey: "language", value: "en", table: "Kiosk") == "es" ? "es" : "en"
}

/// Only interface copy is looked up. Insert names and other data after lookup
/// so a service named "Paused" stays "Paused" in every language.
func kioskText(_ english: String, _ argument: String? = nil) -> String {
  let text = KioskStrings.language == "es"
    ? KioskStrings.bundle.localizedString(forKey: english, value: english, table: "Kiosk")
    : english
  guard let argument else { return text }
  return text.replacingOccurrences(of: "%@", with: argument)
}
