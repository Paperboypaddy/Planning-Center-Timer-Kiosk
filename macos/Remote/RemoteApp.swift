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
        } else { KiosksView(model: model) }
      }
      .frame(minWidth: 820, minHeight: 540)
      .errorAlert($model.errorMessage)
      .sheet(item: $model.step) { StepView(model: model, step: $0) }
      .task { await model.start() }
    }
    .defaultSize(width: 1040, height: 720)
    .commands {
      CommandGroup(replacing: .newItem) {}
      CommandMenu("Timer") {
        Button("Start or Pause") { model.session?.toggle() }.keyboardShortcut(.return)
        Button("Next Item") { model.session?.step(1) }.keyboardShortcut(.rightArrow, modifiers: [.command, .control])
        Button("Previous Item") { model.session?.step(-1) }.keyboardShortcut(.leftArrow, modifiers: [.command, .control])
        Divider()
        CompactButton()
      }
    }
    Window("Compact Timer", id: "compact") { CompactTimer(model: model) }
      .windowResizability(.contentSize)
      .defaultPosition(.topTrailing)
  }
}

private struct CompactButton: View {
  @Environment(\.openWindow) private var openWindow
  var body: some View { Button("Compact Timer") { openWindow(id: "compact") }.keyboardShortcut("t") }
}

private struct KioskMenu: View {
  let model: RemoteModel
  var body: some View {
    Menu(model.current?.name ?? "Kiosk", systemImage: "tv") {
      ForEach(model.saved.filter { $0.id != model.current?.id }) { kiosk in
        Button(kiosk.name) { model.leave(); model.open(kiosk) }
      }
      Divider()
      Button("All Kiosks") { model.leave() }
      Button("Sign Out") { model.signOut() }
      Divider()
      CompactButton()
    }.labelStyle(.titleAndIcon)
  }
}

struct KiosksView: View {
  @Bindable var model: RemoteModel
  @State private var pasting = false
  @State private var link = ""
  @State private var forgetting: KioskAddress?

  var body: some View {
    Form {
      if !model.saved.isEmpty {
        Section("Your kiosks") {
          ForEach(model.saved) { kiosk in
            LabeledContent {
              Button("Open") { model.open(kiosk) }.buttonStyle(.borderedProminent)
              Button("Forget", systemImage: "trash") { forgetting = kiosk }.labelStyle(.iconOnly)
            } label: {
              Text(kiosk.name)
              Text(kiosk.url.host ?? "")
            }
          }
        }
      }
      Section {
        ForEach(model.found) { kiosk in
          LabeledContent(kiosk.name) { Button("Connect") { model.pair(kiosk) } }
        }
        if model.found.isEmpty {
          HStack {
            ProgressView().controlSize(.small)
            Text("Looking for kiosks…").foregroundStyle(.secondary)
          }
        }
      } header: { Text("On this network") } footer: {
        Text("Not listed? Check that both devices use the same network, and allow Service Timer Remote under System Settings › Privacy & Security › Local Network.")
      }
      Section {
        LabeledContent {
          Button("Enter Link…") { link = ""; pasting = true }
        } label: {
          Text("Pairing link")
          Text("The link inside a kiosk's code. It starts with servicetimer://pair")
        }
      }
    }
    .formStyle(.grouped)
    .disabled(model.busy)
    .overlay { if model.busy { ProgressView().controlSize(.large) } }
    .navigationTitle("Kiosks")
    .alert("Pairing link", isPresented: $pasting) {
      TextField("servicetimer://pair?…", text: $link)
      Button("Connect") { model.pair(link: link) }
      Button("Cancel", role: .cancel) {}
    }
    .confirmationDialog("Forget this kiosk?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }), presenting: forgetting) { kiosk in
      Button("Forget", role: .destructive) { model.forget(kiosk) }
    } message: { Text("You need to match symbols and sign in again to control \($0.name).") }
  }
}

/// What must happen before a kiosk can be controlled.
struct StepView: View {
  let model: RemoteModel
  let step: RemoteModel.Step
  @State private var username = ""
  @State private var password = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      switch step {
      case .match(let kiosk, let symbols, _):
        Text("Do these symbols match?").font(.title2.bold())
        Text("Compare them with the screen of \(kiosk.name). If they differ, another device may be in between.").foregroundStyle(.secondary)
        Text(symbols).font(.system(size: 40)).frame(maxWidth: .infinity).padding(.vertical, 8)
        HStack {
          Spacer()
          Button("They Differ", role: .cancel) { model.answer(step, matches: false) }.keyboardShortcut(.cancelAction)
          Button("They Match") { model.answer(step, matches: true) }.buttonStyle(.borderedProminent)
        }
      case .signIn(let kiosk):
        Text("Sign in to \(kiosk.name)").font(.title2.bold())
        Text("Use the kiosk account, not your Planning Center account.").foregroundStyle(.secondary)
        TextField("Username", text: $username).textContentType(.username)
        SecureField("Password", text: $password).textContentType(.password)
        if let message = model.stepMessage { Text(message).foregroundStyle(.red) }
        HStack {
          Spacer()
          Button("Cancel", role: .cancel) { model.step = nil }.keyboardShortcut(.cancelAction)
          Button("Sign In") { model.signIn(kiosk, username, password) }
            .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(model.busy || username.isEmpty || password.isEmpty)
        }
      case .setUp(let kiosk, let session, let token):
        SetupView(session: session, setupToken: token) { model.step = nil }
          .errorAlert(Bindable(session).errorMessage)
          .onDisappear { session.cancelSignIn(); model.finishSetup(kiosk, session) }
        Button("Close") { model.step = nil }.keyboardShortcut(.cancelAction)
      }
    }
    .textFieldStyle(.roundedBorder).controlSize(.large).padding(28).frame(width: 460)
    .interactiveDismissDisabled()
  }
}

/// A small window that stays above other apps.
struct CompactTimer: View {
  let model: RemoteModel
  var body: some View {
    Group {
      if let session = model.session, let timer = session.timer, timer.loaded {
        let locked = !session.canOperate || timer.held
        VStack(spacing: 12) {
          TimerFace(timer: timer, size: 52)
          HStack {
            Button("Back", systemImage: "backward.fill") { session.step(-1) }.disabled(locked || timer.index <= 0)
            Button(timer.running ? "Pause" : "Start", systemImage: timer.running ? "pause.fill" : "play.fill") { session.toggle() }
              .buttonStyle(.borderedProminent).disabled(locked)
            Button("Next", systemImage: "forward.fill") { session.step(1) }.disabled(locked || timer.index >= timer.items.count - 1)
          }.labelStyle(.iconOnly).controlSize(.large)
        }
      } else {
        Text(model.session == nil ? "Open a kiosk first" : "No service loaded").foregroundStyle(.secondary)
      }
    }
    .padding(20).frame(width: 300).frame(minHeight: 170)
    .background(WindowReader { $0.level = .floating; $0.collectionBehavior.insert(.canJoinAllSpaces) })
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
