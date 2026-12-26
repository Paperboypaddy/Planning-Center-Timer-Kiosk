import SwiftUI

@main struct RemoteApp: App {
  @State private var model = RemoteModel()

  var body: some Scene {
    Window("Service Timer Remote", id: "main") {
      Group {
        if let session = model.session {
          ControlView(session: session) { EmptyView() }
            .toolbar { ToolbarItem(placement: .navigation) { KioskMenu(model: model) } }
            .navigationSubtitle(model.current?.name ?? "")
            .onChange(of: session.signedOut) { _, out in if out { model.sessionEnded() } }
            .id(ObjectIdentifier(session))
        } else if model.account != nil {
          KiosksView(model: model)
        } else if model.ready { WelcomeView(model: model) } else { Color.clear }
      }
      .frame(minWidth: 820, minHeight: 540)
      .errorAlert($model.errorMessage)
      .sheet(item: $model.step) { StepView(model: model, step: $0) }
      .task { await model.start() }
    }
    .defaultSize(width: 1040, height: 720)
    .commands {
      CommandGroup(replacing: .newItem) {}
      CommandMenu(kioskText("Timer")) {
        Button(kioskText("Start or Pause")) { model.session?.toggle() }.keyboardShortcut(.return)
        Button(kioskText("Next Item")) { model.session?.step(1) }.keyboardShortcut(.rightArrow, modifiers: [.command, .control])
        Button(kioskText("Previous Item")) { model.session?.step(-1) }.keyboardShortcut(.leftArrow, modifiers: [.command, .control])
        Divider()
        CompactButton()
      }
    }
    Window(kioskText("Compact Timer"), id: "compact") { CompactTimer(model: model) }
      .windowResizability(.contentSize)
      .defaultSize(CompactTimer.size)
      .defaultPosition(.topTrailing)
  }
}

private struct CompactButton: View {
  @Environment(\.openWindow) private var openWindow
  var body: some View { Button(kioskText("Compact Timer")) { openWindow(id: "compact") }.keyboardShortcut("t") }
}

private struct KioskMenu: View {
  let model: RemoteModel
  var body: some View {
    Menu(model.current?.name ?? kioskText("Kiosk"), systemImage: "tv") {
      ForEach(model.saved.filter { $0.id != model.current?.id }) { kiosk in
        Button(kiosk.name) { model.leave(); model.open(kiosk) }
      }
      Divider()
      Button(kioskText("All Kiosks")) { model.leave() }
      Button(kioskText("Sign Out")) { model.signOut() }
      Divider()
      CompactButton()
    }.labelStyle(.titleAndIcon)
  }
}

/// The first question: whose account opens kiosks.
struct WelcomeView: View {
  let model: RemoteModel

  var body: some View {
    VStack(spacing: 14) {
      Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 96, height: 96).accessibilityHidden(true)
      Text(kioskText("Control your service timer")).font(.largeTitle.bold())
      Text(kioskText("Sign in with Planning Center to use every kiosk in your church. Without it, you need the username and password of each kiosk."))
        .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 420).padding(.bottom, 10)
      Button { model.signInToApp() } label: { Text(kioskText("Sign In with Planning Center")).frame(width: 260) }
        .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(model.busy)
      if model.busy {
        Text(kioskText("Continue in your browser.")).foregroundStyle(.secondary)
        Button(kioskText("Cancel")) { model.cancelBrowser() }.keyboardShortcut(.cancelAction)
      } else {
        Button { model.continueLocalOnly() } label: { Text(kioskText("Continue Local Only")).frame(width: 260) }
      }
    }
    .controlSize(.large).padding(40).frame(maxWidth: .infinity, maxHeight: .infinity)
    .navigationTitle("Service Timer Remote")
  }
}

struct KiosksView: View {
  @Bindable var model: RemoteModel
  @State private var pasting = false
  @State private var link = ""
  @State private var forgetting: KioskAddress?
  private var person: Person? { if case .planningCenter(let person) = model.account { person } else { nil } }

  var body: some View {
    Form {
      if !model.saved.isEmpty {
        Section(kioskText("Your kiosks")) {
          ForEach(model.saved) { kiosk in
            LabeledContent {
              Button(kioskText("Open")) { model.open(kiosk) }.buttonStyle(.borderedProminent)
              Button(kioskText("Forget"), systemImage: "trash") { forgetting = kiosk }.labelStyle(.iconOnly)
            } label: {
              Text(kiosk.name)
              Text(kiosk.url.host ?? "")
            }
          }
        }
      }
      Section {
        ForEach(model.found) { kiosk in
          LabeledContent(kiosk.name) { Button(kioskText("Connect")) { model.pair(kiosk) } }
        }
        if model.found.isEmpty {
          HStack {
            ProgressView().controlSize(.small)
            Text(kioskText("Looking for kiosks…")).foregroundStyle(.secondary)
          }
        }
      } header: { Text(kioskText("On this network")) } footer: {
        Text(kioskText("Not listed? Check that both devices use the same network, and allow Service Timer Remote under System Settings › Privacy & Security › Local Network."))
      }
      Section {
        LabeledContent {
          Button(kioskText("Enter Link…")) { link = ""; pasting = true }
        } label: {
          Text(kioskText("Pairing link"))
          Text(kioskText("The link inside a kiosk's code. It starts with servicetimer://pair"))
        }
      }
      Section(kioskText("Your account")) {
        LabeledContent {
          Button(person == nil ? kioskText("Change…") : kioskText("Sign Out")) { model.changeAccount() }
        } label: {
          Text(person?.name ?? kioskText("Local only"))
          Text(person?.organization ?? kioskText("Each kiosk asks for its own username and password."))
        }
      }
    }
    .formStyle(.grouped)
    .disabled(model.busy)
    .overlay { if model.busy { ProgressView().controlSize(.large) } }
    .navigationTitle(kioskText("Kiosks"))
    .alert(kioskText("Pairing link"), isPresented: $pasting) {
      TextField("servicetimer://pair?…", text: $link)
      Button(kioskText("Connect")) { model.pair(link: link) }
      Button(kioskText("Cancel"), role: .cancel) {}
    }
    .confirmationDialog(kioskText("Forget this kiosk?"), isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }), presenting: forgetting) { kiosk in
      Button(kioskText("Forget"), role: .destructive) { model.forget(kiosk) }
    } message: { Text(kioskText("You need to sign in again to control %@.", $0.name)) }
  }
}

/// What must happen before a kiosk can be controlled.
struct StepView: View {
  let model: RemoteModel
  let step: RemoteModel.Step
  @State private var username = ""
  @State private var password = ""
  @State private var usesKioskAccount = false

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      switch step {
      case .match(let kiosk, let symbols, _):
        Text(kioskText("Do these symbols match?")).font(.title2.bold())
        Text(kioskText("Compare them with the screen of %@. If they differ, another device may be in between.", kiosk.name)).foregroundStyle(.secondary)
        Text(symbols).font(.system(size: 40)).frame(maxWidth: .infinity).padding(.vertical, 8)
        HStack {
          Spacer()
          Button(kioskText("They Differ"), role: .cancel) { model.answer(step, matches: false) }.keyboardShortcut(.cancelAction)
          Button(kioskText("They Match")) { model.answer(step, matches: true) }.buttonStyle(.borderedProminent)
        }
      case .signIn(let kiosk, let planningCenter) where planningCenter && !usesKioskAccount:
        Text(kioskText("Sign in to %@", kiosk.name)).font(.title2.bold())
        Text(model.busy ? kioskText("Continue in your browser.") : kioskText("Use your Planning Center account. It must belong to this kiosk's church.")).foregroundStyle(.secondary)
        if let message = model.stepMessage { Text(message).foregroundStyle(.red) }
        HStack {
          Button(kioskText("Use a Kiosk Account")) { model.cancelBrowser(); usesKioskAccount = true }
          Spacer()
          Button(kioskText("Cancel"), role: .cancel) { model.cancelBrowser(); model.step = nil }.keyboardShortcut(.cancelAction)
          Button(kioskText("Sign In")) { model.signInWithPlanningCenter(kiosk) }
            .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(model.busy)
        }
      case .signIn(let kiosk, _):
        Text(kioskText("Sign in to %@", kiosk.name)).font(.title2.bold())
        Text(kioskText("Use a kiosk account, not your Planning Center account.")).foregroundStyle(.secondary)
        TextField(kioskText("Username"), text: $username).textContentType(.username)
        SecureField(kioskText("Password"), text: $password).textContentType(.password)
        if let message = model.stepMessage { Text(message).foregroundStyle(.red) }
        HStack {
          Spacer()
          Button(kioskText("Cancel"), role: .cancel) { model.step = nil }.keyboardShortcut(.cancelAction)
          Button(kioskText("Sign In")) { model.signIn(kiosk, username, password) }
            .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(model.busy || username.isEmpty || password.isEmpty)
        }
      case .setUp(let kiosk, let session, let token):
        SetupView(session: session, setupToken: token) { model.step = nil }
          .errorAlert(Bindable(session).errorMessage)
          .onDisappear { session.cancelSignIn(); model.finishSetup(kiosk, session) }
        Button(kioskText("Close")) { model.step = nil }.keyboardShortcut(.cancelAction)
      }
    }
    .textFieldStyle(.roundedBorder).controlSize(.large).padding(28).frame(width: 460)
    .interactiveDismissDisabled()
  }
}

/// A small window that stays above other apps.
struct CompactTimer: View {
  /// The window opens at this size and keeps it. On macOS 26 the app crashed
  /// when the window resized itself to its contents while it opened.
  static let size = CGSize(width: 300, height: 260)
  let model: RemoteModel
  var body: some View {
    Group {
      if let session = model.session, !session.reachable {
        Label(kioskText("Reconnecting to the kiosk…"), systemImage: "wifi.exclamationmark")
      } else if let session = model.session, let timer = session.timer, timer.loaded {
        let locked = !session.canControl || timer.held
        VStack(spacing: 12) {
          TimerFace(timer: timer, size: 52)
          HStack {
            Button(kioskText("Back"), systemImage: "backward.fill") { session.step(-1) }.disabled(locked || timer.index <= 0)
            Button(timer.running ? kioskText("Pause") : kioskText("Start"), systemImage: timer.running ? "pause.fill" : "play.fill") { session.toggle() }
              .buttonStyle(.borderedProminent).disabled(locked)
            Button(kioskText("Next"), systemImage: "forward.fill") { session.step(1) }.disabled(locked || timer.index >= timer.items.count - 1)
            if session.canOperate, let cues = timer.automation, cues.enabled {
              Button(kioskText("Turn cues off"), systemImage: "bolt.slash", role: .destructive) {
                session.setCues(false, revision: cues.revision)
              }.help(kioskText("Turn automatic cues off"))
            }
          }.labelStyle(.iconOnly).controlSize(.large)
        }
      } else {
        Text(model.session == nil ? kioskText("Open a kiosk first") : kioskText("No service loaded")).foregroundStyle(.secondary)
      }
    }
    // Long titles and cues shrink to fit.
    .minimumScaleFactor(0.5).padding(20).frame(width: Self.size.width, height: Self.size.height)
    .background(WindowReader { $0.level = .floating; $0.collectionBehavior.insert(.canJoinAllSpaces) })
    .task(id: model.session.map { ObjectIdentifier($0) }) {
      guard let session = model.session else { return }
      await session.run()
      if session.signedOut && model.session === session { model.sessionEnded() }
    }
  }
}

private struct WindowReader: NSViewRepresentable {
  let configure: (NSWindow) -> Void
  func makeNSView(context: Context) -> NSView {
    let view = NSView()
    DispatchQueue.main.async { if let window = view.window { configure(window) } }
    return view
  }
  func updateNSView(_ view: NSView, context: Context) {}
}
