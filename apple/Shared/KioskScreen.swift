import CoreImage.CIFilterBuiltins
import SwiftUI

/// The kiosk screen on Apple TV and Mac. Wording comes from the shared host and
/// sizes match linux/src/ui/screen.rs and the Android TV layout.
struct KioskScreen: View {
  let snapshot: DisplaySnapshot?
  let received: SnapshotTime
  var startingMessage = kioskText("Starting…")
  var badge = ""
  var showsCode = true

  var body: some View {
    GeometryReader { proxy in
      TimelineView(.periodic(from: .now, by: 0.1)) { _ in
        content(unit: min(proxy.size.height, proxy.size.width * 0.5625) / 100)
          .frame(width: proxy.size.width, height: proxy.size.height)
      }
    }
    .background(KioskColors.background)
    .environment(\.colorScheme, .dark)
  }

  @ViewBuilder private func content(unit u: Double) -> some View {
    let age = received.age()
    let view = snapshot?.content ?? DisplaySnapshot.View(screen: "starting", title: startingMessage)
    let timing = view.screen == "timer"
    let remaining = snapshot?.remaining(age: age) ?? 0
    let over = timing && remaining < 0
    let danger = over || snapshot?.hold == true
    let warning = timing && remaining <= (snapshot?.warning ?? 60) * 1000
    let clock = timing ? countdown(remaining) : "--:--"
    let freshRows = (snapshot?.qr?.ttl ?? 0) > age * 1000
    let showCode = showsCode && (snapshot?.locator != nil || freshRows)

    VStack(spacing: 1.7 * u) {
      Text([badge, view.eyebrow].filter { !$0.isEmpty }.joined(separator: " · "))
        .font(.system(size: 3 * u, weight: .semibold)).foregroundStyle(KioskColors.muted).lineLimit(1)
      Text(view.title).font(.system(size: 6 * u, weight: .semibold)).lineLimit(2).minimumScaleFactor(0.6)
        .accessibilityAddTraits(.isHeader)
      Group {
        if showCode, view.qr == "large" {
          code.aspectRatio(1, contentMode: .fit).frame(maxWidth: 44 * u, maxHeight: 44 * u)
        } else if timing || view.screen == "ready" {
          Text(clock)
            .font(.system(size: (clock.count > 6 ? 21 : 26) * u, weight: .heavy).monospacedDigit())
            .lineLimit(1).minimumScaleFactor(0.4)
            .foregroundStyle(!timing ? KioskColors.muted : danger ? KioskColors.danger : warning ? KioskColors.warning : KioskColors.accent)
            .accessibilityLabel(timing ? (over ? kioskText("Overtime") : kioskText("Countdown")) : kioskText("No countdown"))
            .accessibilityValue(timing ? spokenDuration(remaining) : "")
            .accessibilityAddTraits(.updatesFrequently)
        }
      }.frame(maxWidth: .infinity, maxHeight: .infinity)
      line(over && !view.overtime.isEmpty ? view.overtime : view.message, 3.3 * u, .semibold, danger ? KioskColors.danger : KioskColors.muted, 2)
      line(view.cue, 4.2 * u, .bold, KioskColors.accent, 3)
      line(view.next, 3.2 * u, .medium, KioskColors.text, 1)
      HStack(spacing: 2.4 * u) {
        if let symbols = pairing(age: age) {
          Text(kioskText("Match on phone")).font(.system(size: 3 * u))
          Text(symbols).font(.system(size: 5 * u)).accessibilityLabel(kioskText("Pairing symbols %@", symbols))
        }
        // Older external kiosks send rows without a QR size.
        if showCode, view.qr != "large", view.qr == "small" || freshRows {
          code.frame(width: 14 * u, height: 14 * u)
        }
        // No width limit here: it would push the code away from the centre.
        let status = snapshot != nil && age > 2.5 ? kioskText("Reconnecting · %@s ago", String(Int(age))) : view.detail
        if !status.isEmpty { Text(status).font(.system(size: 2.3 * u, weight: .medium)).foregroundStyle(KioskColors.muted).lineLimit(1) }
      }.frame(minHeight: 5 * u)
    }
    .foregroundStyle(KioskColors.text)
    .multilineTextAlignment(.center)
    .padding(.horizontal, 5 * u).padding(.vertical, 4.5 * u)
  }

  @ViewBuilder private func line(_ text: String, _ size: Double, _ weight: Font.Weight, _ color: Color, _ lines: Int) -> some View {
    if !text.isEmpty {
      Text(text).font(.system(size: size, weight: weight)).foregroundStyle(color).lineLimit(lines).minimumScaleFactor(0.6)
        .frame(maxWidth: size * 32)
    }
  }

  private func pairing(age: Double) -> String? {
    if let symbols = snapshot?.symbols, (snapshot?.symbolsTtl ?? 0) > age * 1000 { return symbols }
    if let pairing = snapshot?.pairing, (pairing.ttl ?? 0) > age * 1000 { return pairing.emojis }
    return nil
  }

  @ViewBuilder private var code: some View {
    if let locator = snapshot?.locator { QRCode(text: locator) } else if let rows = snapshot?.qr?.rows { QRCode(rows: rows) }
  }
}

/// Drawn from text, or from the rows an external kiosk sends to its TVs.
struct QRCode: View {
  private let image: CGImage?

  // The screen redraws ten times a second with the same code.
  @MainActor private static var last: (text: String, image: CGImage?)?

  @MainActor init(text: String) {
    if Self.last?.text != text {
      let filter = CIFilter.qrCodeGenerator()
      filter.message = Data(text.utf8)
      Self.last = (text, filter.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) })
    }
    image = Self.last?.image
  }
  init(rows: [String]) {
    let size = rows.count
    guard (21...177).contains(size), rows.allSatisfy({ $0.utf8.count == size }) else { image = nil; return }
    let pixels = rows.flatMap { $0.utf8.map { $0 == 49 ? UInt8(0) : 255 } }
    image = CGDataProvider(data: Data(pixels) as CFData).flatMap {
      CGImage(width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: size, space: CGColorSpaceCreateDeviceGray(),
        bitmapInfo: [], provider: $0, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
  }

  var body: some View {
    GeometryReader { proxy in
      let side = min(proxy.size.width, proxy.size.height)
      if let image {
        Image(decorative: image, scale: 1).resizable().interpolation(.none).padding(side * 0.07)
          .frame(width: side, height: side)
          .background(.white, in: RoundedRectangle(cornerRadius: side * 0.04))
          .accessibilityElement().accessibilityLabel(kioskText("Code to scan in Service Timer"))
      }
    }
  }
}
