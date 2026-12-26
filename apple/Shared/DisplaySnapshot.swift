import Foundation

/// Everything one kiosk screen shows, as decided by server/display-view.js.
struct DisplaySnapshot: Decodable {
  struct View: Decodable, Equatable {
    var screen = "ready"
    var eyebrow = "Service Timer"
    var title = ""
    var message = ""
    var detail = ""
    var cue = ""
    var next = ""
    var overtime = ""
    var qr: String?
  }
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
  let symbolsTtl: Double?
  private let view: View?

  /// Kiosks older than the shared view send only the timer fields.
  var content: View {
    if let view { return view }
    guard active else { return View(title: kioskText("Ready for service"), message: kioskText("Choose a service on your phone"), detail: display ?? "") }
    let modeLabel: String
    switch mode {
    case "Automatic schedule": modeLabel = kioskText("Automatic schedule")
    case "End item on time": modeLabel = kioskText("End item on time")
    case "Full item length": modeLabel = kioskText("Full item length")
    default: modeLabel = mode ?? ""
    }
    return View(screen: "timer", eyebrow: name ?? "Service Timer", title: title ?? "",
      message: hold == true ? kioskText("Emergency hold · Stand by") : deadline == nil ? kioskText("Paused") : modeLabel,
      detail: display ?? "", cue: cue ?? "", next: next.map { kioskText("Next · %@", $0) } ?? "",
      overtime: hold == true || deadline == nil ? "" : kioskText("Overtime"))
  }

  func remaining(age: Double) -> Double {
    deadline.map { $0 - now - age * 1000 } ?? remaining ?? 0
  }
}

/// VoiceOver should read a duration, not a time of day.
func spokenDuration(_ milliseconds: Double) -> String {
  Duration.seconds(abs((milliseconds / 1000).rounded(.up)))
    .formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
}

/// 01:05, 1:00:00, or +00:30 once time has run out.
func countdown(_ milliseconds: Double) -> String {
  let seconds = Int((milliseconds / 1000).rounded(.up))
  let n = abs(seconds)
  let text = n >= 3600
    ? String(format: "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60)
    : String(format: "%02d:%02d", n / 60, n % 60)
  return (seconds < 0 ? "+" : "") + text
}
