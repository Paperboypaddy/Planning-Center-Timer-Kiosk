import AppKit
import Observation
import ServiceManagement
import SwiftUI

@main enum Main {
  static func main() {
    let delegate = KioskApp()
    NSApplication.shared.delegate = delegate
    withExtendedLifetime(delegate) { NSApplication.shared.run() }
  }
}

/// The kiosk host, reached directly by this app's own windows.
final class LocalConnection: KioskConnection {
  private let host: TVHostRuntime
  init(host: TVHostRuntime) { self.host = host }
  func send(_ method: String, _ path: String, _ body: JSON?) async throws -> JSON {
    let reply = await host.local(method, path, body)
    return try checked(reply.body, status: reply.status)
  }
}

@MainActor @Observable final class KioskModel {
  let session = KioskSession(connection: LocalConnection(host: .shared), isLocal: true)
  private(set) var snapshot: DisplaySnapshot?
  private(set) var received = SnapshotTime()
  private(set) var failed = false

  func run() async {
    TVHostRuntime.shared.start()
    while !Task.isCancelled {
      if let next = await TVHostRuntime.shared.display() {
        received = SnapshotTime()
        snapshot = next
      } else { failed = await TVHostRuntime.shared.couldNotStart() }
      try? await Task.sleep(for: .milliseconds(750))
    }
  }
}

@MainActor final class KioskApp: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
  private let model = KioskModel()
  private let windowed = CommandLine.arguments.contains("--windowed")
  private var kiosk: KioskWindow?
  private var settings: NSWindow?
  private var status: NSStatusItem?
  private var awake: NSObjectProtocol?

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.regular)
    NSApp.mainMenu = mainMenu()
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    item.button?.image = NSImage(systemSymbolName: "timer", accessibilityDescription: "Service Timer")
    item.menu = NSMenu()
    item.menu?.delegate = self
    status = item
    Task { await model.run() }
    NotificationCenter.default.addObserver(self, selector: #selector(screensChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
    showKiosk()
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool { showKiosk(); return false }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
  func applicationWillTerminate(_ notification: Notification) { TVHostRuntime.shared.stop() }

  // MARK: Kiosk screen

  private var screen: NSScreen? {
    let name = UserDefaults.standard.string(forKey: "display")
    return NSScreen.screens.first { $0.localizedName == name } ?? NSScreen.main
  }

  @objc func showKiosk() {
    if kiosk == nil {
      let window = KioskWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 720),
        styleMask: windowed ? [.titled, .closable, .resizable, .miniaturizable] : [.borderless], backing: .buffered, defer: false)
      window.title = "Service Timer"
      window.isReleasedWhenClosed = false
      window.backgroundColor = NSColor(KioskColors.background)
      window.delegate = self
      window.contentView = NSHostingView(rootView: KioskView(model: model, openSettings: { [weak self] in self?.showSettings() },
        close: { [weak self] in self?.hideKiosk() }))
      if windowed { window.center() }
      kiosk = window
    }
    if !windowed, let screen { kiosk?.setFrame(screen.frame, display: true) }
    kiosk?.makeKeyAndOrderFront(nil)
    NSApp.activate()
    updatePresentation()
    stayAwake([.userInitiated, .idleDisplaySleepDisabled])
  }
  @objc func hideKiosk() {
    kiosk?.orderOut(nil)
    updatePresentation()
    // The display may sleep now. Phones, TVs and cues still need this Mac.
    stayAwake(.userInitiated)
  }
  private func stayAwake(_ options: ProcessInfo.ActivityOptions) {
    let previous = awake
    awake = ProcessInfo.processInfo.beginActivity(options: options, reason: kioskText("Showing the service timer"))
    if let previous { ProcessInfo.processInfo.endActivity(previous) }
  }
  @objc private func screensChanged() { if !windowed, kiosk?.isVisible == true, let screen { kiosk?.setFrame(screen.frame, display: true) } }

  /// The Dock and menu bar stay away while the kiosk covers the main display.
  private func updatePresentation() {
    let covers = !windowed && kiosk?.isVisible == true && kiosk?.screen == NSScreen.screens.first && settings?.isVisible != true
    NSApp.presentationOptions = covers ? [.hideDock, .hideMenuBar] : []
  }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if sender === kiosk { hideKiosk(); return false }
    return true
  }
  func windowWillClose(_ notification: Notification) {
    if notification.object as? NSWindow === settings { settings = nil; updatePresentation() }
  }

  // MARK: Settings

  @objc func showSettings() {
    if settings == nil {
      let host = NSHostingController(rootView: ControlView(session: model.session) { DevicePage() })
      host.sceneBridgingOptions = [.title, .toolbars]
      let window = NSWindow(contentViewController: host)
      window.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
      window.setContentSize(NSSize(width: 1040, height: 720))
      window.contentMinSize = NSSize(width: 820, height: 520)
      window.isReleasedWhenClosed = false
      window.delegate = self
      window.center()
      settings = window
    }
    settings?.makeKeyAndOrderFront(nil)
    NSApp.activate()
    updatePresentation()
  }

  // MARK: Menus

  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()
    let visible = kiosk?.isVisible == true
    menu.addItem(item(visible ? kioskText("Hide Kiosk Screen") : kioskText("Show Kiosk Screen"), visible ? #selector(hideKiosk) : #selector(showKiosk)))
    if NSScreen.screens.count > 1 && !windowed {
      let displays = NSMenu()
      for screen in NSScreen.screens {
        let entry = item(screen.localizedName, #selector(chooseDisplay))
        entry.state = screen == self.screen ? .on : .off
        displays.addItem(entry)
      }
      menu.addItem(withTitle: kioskText("Display"), action: nil, keyEquivalent: "").submenu = displays
    }
    menu.addItem(item(kioskText("Settings…"), #selector(showSettings)))
    menu.addItem(.separator())
    menu.addItem(withTitle: kioskText("Quit Service Timer"), action: #selector(NSApplication.terminate), keyEquivalent: "")
  }
  @objc private func chooseDisplay(_ sender: NSMenuItem) {
    UserDefaults.standard.set(sender.title, forKey: "display")
    showKiosk()
  }
  private func item(_ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
    item.target = self
    return item
  }
  private func mainMenu() -> NSMenu {
    let main = NSMenu()
    let app = NSMenu()
    app.addItem(withTitle: kioskText("About Service Timer"), action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    app.addItem(item(kioskText("Settings…"), #selector(showSettings), ","))
    app.addItem(.separator())
    app.addItem(withTitle: kioskText("Hide Service Timer"), action: #selector(NSApplication.hide), keyEquivalent: "h")
    app.addItem(withTitle: kioskText("Quit Service Timer"), action: #selector(NSApplication.terminate), keyEquivalent: "q")
    let edit = NSMenu(title: kioskText("Edit"))
    for (title, action, key) in [(kioskText("Undo"), "undo:", "z"), (kioskText("Cut"), "cut:", "x"), (kioskText("Copy"), "copy:", "c"), (kioskText("Paste"), "paste:", "v"), (kioskText("Select All"), "selectAll:", "a")] {
      edit.addItem(withTitle: title, action: Selector((action)), keyEquivalent: key)
    }
    let window = NSMenu(title: kioskText("Window"))
    window.addItem(item(kioskText("Show Kiosk Screen"), #selector(showKiosk), "1"))
    window.addItem(withTitle: kioskText("Close"), action: #selector(NSWindow.performClose), keyEquivalent: "w")
    for menu in [app, edit, window] { main.addItem(withTitle: menu.title, action: nil, keyEquivalent: "").submenu = menu }
    NSApp.windowsMenu = window
    return main
  }
}

/// Borderless windows refuse the keyboard unless they say otherwise.
final class KioskWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
}

struct KioskView: View {
  let model: KioskModel
  let openSettings: () -> Void
  let close: () -> Void
  @State private var revealed = false
  @State private var hide: Task<Void, Never>?
  @State private var setup = false

  var body: some View {
    let screen = model.snapshot?.content.screen
    ZStack(alignment: .bottomTrailing) {
      KioskScreen(snapshot: model.snapshot, received: model.received,
        startingMessage: model.failed ? kioskText("Could not open the keychain. Unlock it and open Service Timer again.") : kioskText("Starting…"))
      // One column beside the text. Sign In stays last, so it never moves away
      // from the pointer when the other two appear.
      VStack(spacing: 12) {
        if revealed {
          Button(action: openSettings) { Text(kioskText("Settings")).frame(maxWidth: .infinity) }
          Button(action: close) { Text(kioskText("Close Screen")).frame(maxWidth: .infinity) }
        }
        if screen == "setup" || screen == "signin" {
          Button(kioskText("Sign In on This Mac")) { setup = true }.buttonStyle(.borderedProminent).tint(KioskColors.accent).foregroundStyle(KioskColors.onAccent)
        }
      }
      .fixedSize()
      .controlSize(.extraLarge).buttonStyle(.bordered).environment(\.colorScheme, .dark).padding(24)
      .animation(.easeOut(duration: 0.18), value: revealed)
    }
    .ignoresSafeArea()
    .onContinuousHover { if case .active = $0 { reveal() } }
    .onExitCommand { reveal() }
    .sheet(isPresented: $setup) {
      SetupView(session: model.session) { setup = false }.frame(width: 460).padding(28)
        .overlay(alignment: .topTrailing) {
          Button(kioskText("Close"), systemImage: "xmark") { setup = false }.labelStyle(.iconOnly).buttonStyle(.borderless).padding(14).keyboardShortcut(.cancelAction)
        }
        .task { await model.session.refresh() }
        .onDisappear { model.session.cancelSignIn() }
        .errorAlert(Bindable(model.session).errorMessage)
    }
    .onChange(of: screen) { _, screen in if screen == "timer" { setup = false } }
  }
  private func reveal() {
    revealed = true
    hide?.cancel()
    hide = Task {
      try? await Task.sleep(for: .seconds(6))
      if !Task.isCancelled { revealed = false; NSCursor.setHiddenUntilMouseMoves(true) }
    }
  }
}

struct DevicePage: View {
  @State private var openAtLogin = SMAppService.mainApp.status == .enabled
  @State private var message = ""
  var body: some View {
    Form {
      Section {
        Toggle(isOn: Binding(get: { openAtLogin }, set: change)) {
          Text(kioskText("Open at login"))
          Text(message.isEmpty ? kioskText("The kiosk screen appears by itself after this Mac restarts.") : message)
        }
      }
      Section {
        LabeledContent(kioskText("Version"), value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
        Link(kioskText("Check for updates on GitHub"), destination: URL(string: "https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/releases")!)
      }
    }.formStyle(.grouped)
  }
  private func change(_ on: Bool) {
    do {
      if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
      message = ""
    } catch { message = kioskText("macOS did not allow this: %@", error.localizedDescription) }
    openAtLogin = SMAppService.mainApp.status == .enabled
  }
}
