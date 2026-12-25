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
  var body: some View {
    ZStack {
      KioskColors.background.ignoresSafeArea()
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
      Text("In the kiosk's settings, open Phones and displays and add a TV display.").font(
        .system(size: 28)
      ).foregroundStyle(KioskColors.muted)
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
      Text(message).font(.system(size: 25)).foregroundStyle(KioskColors.accent)
    }.frame(maxWidth: 1150).padding(60)
  }
  private var monitor: some View {
    // An external kiosk that stops answering must not leave an old countdown up.
    TimelineView(.periodic(from: .now, by: 1)) { _ in
      let age = ProcessInfo.processInfo.systemUptime - received
      let data = age <= 10 || connection == nil ? snapshot : nil
      VStack(spacing: 12) {
        KioskScreen(snapshot: data, received: received,
          startingMessage: snapshot == nil ? "Starting…" : "Connection lost",
          badge: demoMode ? "Demo · Sample data" : "", showsCode: !demoMode || demoPairing)
        if demoMode {
          demoControls(data)
        } else if connection == nil, data?.content.screen == "setup" {
          Button("Try demo without an account") { startDemo() }
        }
      }
      .padding(.bottom, demoMode || data?.content.screen == "setup" ? 24 : 0)
    }
    .ignoresSafeArea()
    .overlay(alignment: .bottomTrailing) { if !demoMode { settingsButton } }
    .onAppear { settingsFocused = !demoMode }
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
  private var settingsButton: some View {
    Button {
      if settingsRevealed { settings = true }
      settingsRevealed.toggle()
    } label: {
      Text("Settings")
        .font(.system(size: 26, weight: .semibold))
        .padding(.horizontal, 22)
        .padding(.vertical, 14)
        .foregroundStyle(settingsRevealed ? KioskColors.background : .clear)
        .background(settingsRevealed ? KioskColors.text : .clear, in: Capsule())
    }
    .buttonStyle(SettingsControlStyle())
    .modifier(SettingsFocusEffect())
    .focused($settingsFocused)
    .accessibilityLabel(settingsRevealed ? "Open Settings" : "Reveal Settings")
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
        Text(data?.locator == nil
          ? "Connect to the same local network, or control this demo with the remote."
          : "Scan in the phone app and create a temporary demo administrator.")
          .font(.system(size: 23)).foregroundStyle(KioskColors.muted)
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

private struct SettingsControlStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { configuration.label }
}

private struct SettingsFocusEffect: ViewModifier {
  @ViewBuilder func body(content: Content) -> some View {
    if #available(tvOS 17.0, *) { content.focusEffectDisabled() } else { content }
  }
}
