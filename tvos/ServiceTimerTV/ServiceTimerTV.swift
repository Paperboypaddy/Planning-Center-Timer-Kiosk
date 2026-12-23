import CoreImage
import Foundation
import SwiftUI
import UIKit

@main struct ServiceTimerTVApp: App {
  var body: some Scene { WindowGroup { DisplayView() } }
}

@MainActor
final class Discovery: NSObject, ObservableObject, NetServiceBrowserDelegate, NetServiceDelegate {
  @Published var address = ""
  @Published var message = ""
  private let browser = NetServiceBrowser()
  private var services: [NetService] = []
  func start() {
    stop()
    address = ""
    message = "Searching the local network…"
    browser.delegate = self
    browser.searchForServices(ofType: "_servicetimer._tcp.", inDomain: "local.")
  }
  func stop() {
    browser.stop()
    services.forEach { $0.stop() }
    services.removeAll()
  }
  nonisolated func netServiceBrowser(
    _ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool
  ) {
    Task { @MainActor in
      services.append(service)
      service.delegate = self
      service.resolve(withTimeout: 5)
    }
  }
  nonisolated func netServiceDidResolveAddress(_ sender: NetService) {
    Task { @MainActor in
      guard let host = sender.hostName, sender.port > 0 else { return }
      address = "https://\(host):\(sender.port)"
      message = "Found \(sender.name). Verify its fingerprint in the kiosk panel."
      stop()
    }
  }
  nonisolated func netServiceBrowser(
    _ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]
  ) {
    Task { @MainActor in message = "Discovery unavailable. Enter the server address manually." }
  }
}

private struct PollKey: Equatable {
  let connection: DisplayConnection?
  let active: Bool
  let local: Bool
  let demo: Bool
}

struct DisplayView: View {
  @Environment(\.scenePhase) private var scenePhase
  @State private var connection: DisplayConnection? = {
    #if DEBUG
      if ProcessInfo.processInfo.environment["SERVICE_TIMER_QA_LOCAL_HOST"] == "1" { return nil }
    #endif
    return DisplayConnection.restore()
  }()
  @State private var externalSetup = false
  @State private var demoMode = false
  @State private var demoPairing = false
  @State private var snapshot: DisplaySnapshot?
  @State private var received = ProcessInfo.processInfo.systemUptime
  @State private var address = ""
  @State private var fingerprint = ""
  @State private var code = ""
  @State private var message = ""
  @State private var busy = false
  @State private var settings = false
  @State private var settingsRevealed = false
  @FocusState private var settingsFocused: Bool
  @StateObject private var discovery = Discovery()
  private let mint = Color(red: 0.38, green: 0.91, blue: 0.75)
  private let muted = Color(red: 0.63, green: 0.71, blue: 0.80)
  private let background = Color(red: 0.04, green: 0.063, blue: 0.106)
  var body: some View {
    ZStack {
      background.ignoresSafeArea()
      if !demoMode && connection == nil && externalSetup { setup } else { monitor }
    }
    .preferredColorScheme(.dark)
    #if DEBUG
      .task {
        // Simulator automation only. Enrollment still performs the normal
        // pinned HTTPS exchange and stores the returned scoped credential.
        let env = ProcessInfo.processInfo.environment
        if connection == nil, let endpoint = env["SERVICE_TIMER_QA_ADDRESS"],
          let pin = env["SERVICE_TIMER_QA_FINGERPRINT"],
          let setupCode = env["SERVICE_TIMER_QA_CODE"]
        {
          address = endpoint
          fingerprint = pin
          code = setupCode
          await enroll()
        }
      }
    #endif
    .task(
      id: PollKey(
        connection: connection, active: scenePhase == .active,
        local: demoMode || (!externalSetup && connection == nil), demo: demoMode)
    ) {
      guard scenePhase == .active else {
        TVHostRuntime.shared.stop()
        TVHostRuntime.demonstration.stop()
        return
      }
      if demoMode {
        TVHostRuntime.shared.stop()
        await pollHost(demo: true)
        return
      }
      TVHostRuntime.demonstration.stop()
      if let connection {
        TVHostRuntime.shared.stop()
        await poll(connection)
      } else if !externalSetup {
        await pollHost(demo: false)
      } else {
        TVHostRuntime.shared.stop()
      }
    }
    .onChange(of: scenePhase) { phase in
      if phase != .active {
        UIApplication.shared.isIdleTimerDisabled = false
        discovery.stop()
      }
    }
    .onDisappear {
      UIApplication.shared.isIdleTimerDisabled = false
      discovery.stop()
      TVHostRuntime.shared.stop()
      TVHostRuntime.demonstration.stop()
    }
    .onReceive(discovery.$address) { if !$0.isEmpty && connection == nil { address = $0 } }
    .onReceive(discovery.$message) { if !$0.isEmpty && connection == nil { message = $0 } }
  }
  private var setup: some View {
    VStack(alignment: .leading, spacing: 20) {
      Text("Connect your TV").font(.system(size: 64, weight: .bold))
      Text("In the kiosk control panel, open Native TV displays and generate a setup code.").font(
        .system(size: 28)
      ).foregroundStyle(muted)
      TextField("HTTPS server address", text: $address).textContentType(.URL)
        .autocorrectionDisabled()
      TextField("Server fingerprint (64 characters)", text: $fingerprint).autocorrectionDisabled()
      TextField("One-time setup code", text: $code).autocorrectionDisabled()
      HStack(spacing: 30) {
        Button("Find servers") { discovery.start() }
        Button(busy ? "Connecting…" : "Connect") { Task { await enroll() } }.disabled(busy)
        Button("Use TV as kiosk") {
          externalSetup = false
          snapshot = nil
        }
      }
      Text(message).font(.system(size: 25)).foregroundStyle(mint)
    }.frame(maxWidth: 1150).padding(60)
  }
  private var monitor: some View {
    TimelineView(.periodic(from: .now, by: 0.2)) { _ in
      let age = max(0, ProcessInfo.processInfo.systemUptime - received)
      let fresh = snapshot != nil && (age <= 10 || (connection == nil && !externalSetup))
      let data = fresh ? snapshot : nil
      let loaded = data?.active == true
      let remaining = data?.seconds(age: age) ?? 0
      let held = data?.hold == true
      let warning = loaded && remaining <= (data?.warning ?? 60)
      let timerColor =
        held || remaining < 0 ? Color(red: 1, green: 0.45, blue: 0.47) : warning ? .yellow : mint
      VStack(spacing: 18) {
        if !demoMode && connection == nil && (data == nil || data?.setupRequired == true) {
          Text("Set up Service Timer").font(.system(size: 60, weight: .bold))
          if let locator = data?.locator {
            HostQRView(locator: locator).frame(width: 340, height: 340)
            Text("Scan kiosk QR in the phone app").font(.system(size: 36)).multilineTextAlignment(
              .center)
            Text("App Store · Google Play").font(.system(size: 26)).foregroundStyle(muted)
          } else {
            Text("Connect this Apple TV to Wi-Fi or Ethernet").font(.system(size: 38))
              .foregroundStyle(muted)
          }
          Button("Try demo without an account") { startDemo() }
            .padding(.top, 16)
        } else {
          if demoMode {
            Text("DEMO · SAMPLE DATA").font(.system(size: 24, weight: .bold)).foregroundStyle(mint)
          }
          Text(data?.name ?? "SERVICE TIMER").font(.system(size: 32, weight: .semibold))
            .foregroundStyle(muted).lineLimit(1)
          Text(
            data?.title
              ?? (data != nil
                ? "Ready for service" : snapshot == nil ? "Waiting for service" : "Connection lost")
          ).font(
            .system(size: 64, weight: .semibold)
          ).lineLimit(2).minimumScaleFactor(0.6)
          Spacer(minLength: 2)
          Text(loaded ? data!.countdown(age: age) : "--:--").font(
            .system(size: demoMode ? 172 : 238, weight: .heavy, design: .monospaced)
          ).minimumScaleFactor(0.35).lineLimit(1).foregroundStyle(timerColor).accessibilityLabel(
            "Countdown")
          Spacer(minLength: 2)
          Text(
            held
              ? "EMERGENCY HOLD · STAND BY"
              : loaded
                ? (data?.deadline == nil ? "PAUSED" : remaining < 0 ? "OVERTIME" : data?.mode ?? "")
                : connection == nil && data?.pcoConnected != true
                  ? "Sign in to Planning Center on your phone" : "Select a service on your phone"
          ).font(.system(size: 36, weight: .semibold)).foregroundStyle(held ? timerColor : muted)
          if let cue = data?.cue {
            Text(cue).font(.system(size: 42, weight: .bold)).foregroundStyle(mint).lineLimit(3)
              .minimumScaleFactor(0.5)
          }
          if let next = data?.next {
            Text("Next · \(next)").font(.system(size: 34)).lineLimit(1).minimumScaleFactor(0.6)
          }
          HStack(spacing: 24) {
            if let symbols = data?.symbols {
              Text("Match on phone  \(symbols)").font(.system(size: 36))
            }
            if !demoMode, let locator = data?.locator {
              HostQRView(locator: locator).frame(width: 150, height: 150)
            }
            if let pairing = data?.pairing, let emojis = pairing.emojis,
              (pairing.ttl ?? 0) > age * 1000
            {
              Text("Match on phone  \(emojis)").font(.system(size: 36))
            }
            if let qr = data?.qr, qr.ttl > age * 1000 {
              QRView(rows: qr.rows).frame(width: 150, height: 150).accessibilityLabel(
                "Scan in Service Timer")
            }
            Text(
              fresh
                ? (age > 2.5
                  ? "Reconnecting · \(Int(age))s ago"
                  : data?.pcoConnected == true
                    ? "\(data?.organization ?? "Planning Center") · Connected"
                    : data?.display ?? "Connected")
                : "Reconnecting…"
            ).font(.system(size: 24)).foregroundStyle(muted).lineLimit(1).minimumScaleFactor(0.65)
            Spacer()
          }
          if demoMode {
            demoControls(data)
          }
        }
      }.padding(42)
        .overlay(alignment: .bottomTrailing) {
          if !demoMode {
          Button {
            if settingsRevealed {
              settingsRevealed = false
              settings = true
            } else {
              settingsRevealed = true
            }
          } label: {
            Text("Settings")
              .font(.system(size: 26, weight: .semibold))
              .padding(.horizontal, 22)
              .padding(.vertical, 14)
              .foregroundStyle(settingsRevealed ? Color.black : Color.clear)
              .background(settingsRevealed ? Color.white : Color.clear, in: Capsule())
          }
          .buttonStyle(SettingsControlStyle())
          .modifier(SettingsFocusEffect())
          .focused($settingsFocused)
          .accessibilityLabel(settingsRevealed ? "Open Settings" : "Reveal Settings")
          .padding(.trailing, 42)
          .padding(.bottom, 44)
          }
        }
        .onAppear { settingsFocused = !demoMode }
        .onChange(of: loaded) {
          UIApplication.shared.isIdleTimerDisabled =
            ($0 || connection == nil) && scenePhase == .active
        }
    }
    .task(id: settingsRevealed) {
      if settingsRevealed {
        try? await Task.sleep(for: .seconds(6))
        if !Task.isCancelled { settingsRevealed = false }
      }
    }
    .onChange(of: settings) { open in
      if !open { settingsFocused = true }
    }
    .confirmationDialog("Display settings", isPresented: $settings, titleVisibility: .visible) {
      if snapshot?.active != true {
        Button("Try demo without an account") { startDemo() }
      }
      if connection == nil {
        Button("Connect external kiosk") {
          TVHostRuntime.shared.stop()
          externalSetup = true
          snapshot = nil
        }
      } else {
        Button("Forget display", role: .destructive) {
          DisplayConnection.forget()
          connection = nil
          externalSetup = true
          snapshot = nil
          message = "Display disconnected."
          UIApplication.shared.isIdleTimerDisabled = false
        }
      }
      Button("Return", role: .cancel) {}
    }
  }
  private func startDemo() {
    settings = false
    settingsRevealed = false
    snapshot = nil
    demoPairing = false
    demoMode = true
  }

  private func exitDemo() {
    TVHostRuntime.demonstration.stop()
    snapshot = nil
    demoPairing = false
    demoMode = false
  }

  private func demoControls(_ data: DisplaySnapshot?) -> some View {
    VStack(spacing: 12) {
      if demoPairing {
        if let locator = data?.locator {
          HStack(spacing: 24) {
            HostQRView(locator: locator).frame(width: 170, height: 170)
            Text("Scan in the phone app. Create a temporary demo administrator.")
              .font(.system(size: 23)).foregroundStyle(muted).frame(maxWidth: 560)
          }
        } else {
          Text("Connect to the same local network or control this demo with the remote.")
            .font(.system(size: 23)).foregroundStyle(muted)
        }
      }
      HStack(spacing: 18) {
        Button(data?.deadline == nil ? "Play" : "Pause") { TVHostRuntime.demonstration.demoAction("toggle") }
          .disabled(data?.active != true || data?.hold == true)
        Button("Next") { TVHostRuntime.demonstration.demoAction("next") }
          .disabled(data?.active != true || data?.hold == true)
        Button(data?.hold == true ? "Release hold" : "Hold") { TVHostRuntime.demonstration.demoAction("hold") }
          .disabled(data?.active != true)
        Button(data?.cue == nil ? "Stage cue" : "Clear cue") { TVHostRuntime.demonstration.demoAction("cue") }
          .disabled(data?.active != true)
      }
      HStack(spacing: 18) {
        Button("Timing mode") { TVHostRuntime.demonstration.demoAction("timing") }
          .disabled(data?.active != true || data?.hold == true)
        Button("Reset") { TVHostRuntime.demonstration.demoAction("reset") }
          .disabled(data?.active != true || data?.hold == true)
        Button(demoPairing ? "Hide QR" : "Pair demo phone") {
          demoPairing.toggle()
          if demoPairing { TVHostRuntime.demonstration.demoAction("pair") }
        }
        Button("Exit demo") { exitDemo() }
      }
    }.font(.system(size: 23, weight: .semibold))
  }

  @MainActor private func enroll() async {
    guard !busy else { return }
    busy = true
    message = "Verifying server and enrolling TV…"
    defer { busy = false }
    do {
      let candidate = try DisplayConnection(address: address, fingerprint: fingerprint)
      let enrollment: Enrollment = try await candidate.request("enroll", body: ["code": code])
      let saved = try DisplayConnection(
        address: address, fingerprint: fingerprint, token: enrollment.token)
      try saved.save()
      discovery.stop()
      snapshot = nil
      connection = saved
      code = ""
    } catch {
      message =
        (error as? DisplayError)?.errorDescription
        ?? "Connection failed. Check address, fingerprint and Wi-Fi."
    }
  }
  @MainActor private func pollHost(demo: Bool) async {
    let host = demo ? TVHostRuntime.demonstration : TVHostRuntime.shared
    host.start()
    UIApplication.shared.isIdleTimerDisabled = true
    while !Task.isCancelled && demoMode == demo && (demo || (connection == nil && !externalSetup)) {
      if let result = await host.display() {
        guard !Task.isCancelled, demoMode == demo, demo || (connection == nil && !externalSetup) else { return }
        received = ProcessInfo.processInfo.systemUptime
        snapshot = result
      }
      try? await Task.sleep(for: .milliseconds(750))
    }
  }
  @MainActor private func poll(_ current: DisplayConnection) async {
    while !Task.isCancelled && connection == current {
      do {
        let sent = ProcessInfo.processInfo.systemUptime
        let result: DisplaySnapshot = try await current.request("snapshot")
        guard !Task.isCancelled, connection == current else { return }
        received = (sent + ProcessInfo.processInfo.systemUptime) / 2
        snapshot = result
        UIApplication.shared.isIdleTimerDisabled = result.active
      } catch DisplayError.unauthorized {
        guard !Task.isCancelled, connection == current else { return }
        DisplayConnection.forget()
        snapshot = nil
        connection = nil
        message = "Display access expired or was revoked."
        UIApplication.shared.isIdleTimerDisabled = false
        return
      } catch { /* The last snapshot is visibly marked stale, then hidden. */  }
      try? await Task.sleep(for: .milliseconds(750))
    }
  }
}

struct QRView: View {
  let rows: [String]
  var body: some View {
    Canvas { context, size in
      guard (21...177).contains(rows.count), rows.allSatisfy({ $0.count == rows.count }) else {
        return
      }
      let cell = min(size.width, size.height) / Double(rows.count + 8)
      context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.white))
      for (y, row) in rows.enumerated() {
        for (x, value) in row.enumerated() where value == "1" {
          context.fill(
            Path(
              CGRect(x: Double(x + 4) * cell, y: Double(y + 4) * cell, width: cell, height: cell)),
            with: .color(.black))
        }
      }
    }
  }
}

private struct HostQRView: View {
  let locator: String
  var body: some View {
    if let filter = CIFilter(name: "CIQRCodeGenerator") {
      let _ = filter.setValue(Data(locator.utf8), forKey: "inputMessage")
      if let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
        let image = CIContext().createCGImage(output, from: output.extent)
      {
        Image(decorative: image, scale: 1).resizable().interpolation(.none).scaledToFit()
          .padding(12).background(Color.white).accessibilityLabel("Scan in Service Timer")
      }
    }
  }
}

private struct SettingsControlStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { configuration.label }
}

private struct SettingsFocusEffect: ViewModifier {
  @ViewBuilder func body(content: Content) -> some View {
    if #available(tvOS 17.0, *) { content.focusEffectDisabled() } else { content }
  }
}
