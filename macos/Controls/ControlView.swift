import SwiftUI

enum ControlPage: String, CaseIterable, Identifiable {
  case timer, services, planningCenter, displays, accounts, device
  var id: Self { self }
  var title: String {
    switch self {
    case .timer: kioskText("Timer")
    case .services: kioskText("Services")
    case .planningCenter: "Planning Center"
    case .displays: kioskText("Phones and displays")
    case .accounts: kioskText("Accounts")
    case .device: kioskText("This Mac")
    }
  }
  var symbol: String {
    switch self {
    case .timer: "timer"
    case .services: "calendar"
    case .planningCenter: "link"
    case .displays: "tv"
    case .accounts: "person.2"
    case .device: "desktopcomputer"
    }
  }
}

/// Every control for one kiosk. `device` adds the kiosk app's own page.
struct ControlView<Device: View>: View {
  @Bindable var session: KioskSession
  @State private var page: ControlPage = .timer
  @ViewBuilder let device: Device

  private var pages: [ControlPage] {
    if session.isAdmin { return ControlPage.allCases.filter { $0 != .device || Device.self != EmptyView.self } }
    return session.canOperate ? [.timer, .services] : [.timer]
  }

  var body: some View {
    NavigationSplitView {
      List(pages, selection: Binding(get: { pages.contains(page) ? page : .timer }, set: { page = $0 ?? .timer })) {
        Label($0.title, systemImage: $0.symbol)
      }
      .navigationSplitViewColumnWidth(min: 190, ideal: 210)
    } detail: {
      Group {
        if session.needsAdministrator {
          SetupView(session: session).frame(maxWidth: 420).padding(32)
        } else {
          switch page {
          case .timer: TimerPage(session: session)
          case .services: ServicesPage(session: session)
          case .planningCenter: PlanningCenterPage(session: session)
          case .displays: DisplaysPage(session: session)
          case .accounts: AccountsPage(session: session)
          case .device: device
          }
        }
      }
      .navigationTitle(session.needsAdministrator ? kioskText("Set up Service Timer") : page.title)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .safeAreaInset(edge: .top) {
      if page == .timer || page == .services, !session.needsAdministrator,
        let timer = session.timer, let control = timer.control, control.enabled || session.isAdmin {
        ControllerBar(session: session, control: control, role: timer.role)
      }
    }
    .safeAreaInset(edge: .bottom) {
      if !session.reachable {
        Label(kioskText("Reconnecting to the kiosk…"), systemImage: "wifi.exclamationmark")
          .padding(.horizontal, 16).padding(.vertical, 8).background(.regularMaterial, in: Capsule()).padding(.bottom, 12)
      }
    }
    .errorAlert($session.errorMessage)
    .task(id: ObjectIdentifier(session)) { await session.run() }
  }
}

extension View {
  func errorAlert(_ message: Binding<String?>) -> some View {
    alert("Service Timer", isPresented: Binding(get: { message.wrappedValue != nil }, set: { if !$0 { message.wrappedValue = nil } })) {
      Button(kioskText("OK")) {}
    } message: { Text(message.wrappedValue ?? "") }
  }
}

private struct ControllerBar: View {
  let session: KioskSession
  let control: TimerControl
  let role: String
  @State private var releasing: TimerControl?

  var body: some View {
    HStack {
      if session.isAdmin {
        Toggle(kioskText("One controller at a time"), isOn: Binding(
          get: { control.enabled },
          set: { session.changeControl($0 ? "enable" : "disable", revision: control.revision) }
        ))
      }
      Spacer()
      Text(control.status).lineLimit(1).foregroundStyle(.secondary)
      if let action = control.handoff(role: role) {
        Button(action == "take" ? kioskText("Take control") : kioskText("Release control")) {
          if action == "release" && !control.mine { releasing = control }
          else { session.changeControl(action, revision: control.revision) }
        }
      }
    }
    .padding(.horizontal).padding(.vertical, 8).background(.bar)
    .confirmationDialog(kioskText("Release another device?"), isPresented: Binding(
      get: { releasing != nil }, set: { if !$0 { releasing = nil } }
    ), presenting: releasing) { previous in
      Button(kioskText("Release control"), role: .destructive) {
        session.changeControl("release", revision: previous.revision)
      }
    } message: { previous in Text(kioskText("%@. The countdown will continue.", previous.status)) }
  }
}

// MARK: - Timer

struct TimerPage: View {
  let session: KioskSession
  @State private var cue = ""
  @State private var replacing: ServiceSelection?
  @State private var releasing: TimerState?
  @State private var showingCues = false

  var body: some View {
    if let timer = session.timer, timer.loaded {
      HSplitView {
        ScrollView { controls(timer).padding(24) }.frame(minWidth: 380, maxWidth: .infinity)
        order(timer).frame(minWidth: 240, idealWidth: 300, maxWidth: 420)
      }
      .toolbar { serviceMenu }
      .sheet(isPresented: $showingCues) { PresenterSheet(session: session) }
      .modifier(ReplaceService(session: session, service: $replacing))
      .confirmationDialog(kioskText("Release the emergency hold?"), isPresented: Binding(get: { releasing != nil }, set: { if !$0 { releasing = nil } }), presenting: releasing) { held in
        Button(kioskText("Release Hold")) { session.command("releaseHold", confirmed: held) }
      } message: { _ in Text(kioskText("The timer stays paused.")) }
    } else {
      ContentUnavailableView {
        Label(kioskText("No service loaded"), systemImage: "timer")
      } description: {
        Text(session.services.isEmpty ? kioskText("Add a service from Planning Center first.") : kioskText("Choose a saved service to show it on every screen."))
      } actions: {
        if session.canControl, let revision = session.timer?.revision {
          ForEach(session.services.suffix(5)) { service in
            Button(service.name) { session.attempt { try await session.load(ServiceSelection(service: service, revision: revision)) } }
          }
        }
      }
    }
  }

  private var serviceMenu: some View {
    Menu(kioskText("Service"), systemImage: "calendar") {
      ForEach(session.services) { service in
        Button(service.name) {
          if let timer = session.timer { replacing = ServiceSelection(service: service, revision: timer.revision) }
        }
      }
    }.disabled(!session.canControl || session.timer?.held == true)
  }

  @ViewBuilder private func controls(_ timer: TimerState) -> some View {
    let locked = !session.canControl || timer.held
    VStack(spacing: 24) {
      TimerFace(timer: timer, size: 88)
      HStack(spacing: 12) {
        Button(kioskText("Back"), systemImage: "backward.fill") { session.step(-1) }.disabled(locked || timer.index <= 0)
        Button(timer.running ? kioskText("Pause") : kioskText("Start"), systemImage: timer.running ? "pause.fill" : "play.fill") { session.toggle() }
          .buttonStyle(.borderedProminent).disabled(locked)
        Button(kioskText("Next"), systemImage: "forward.fill") { session.step(1) }.disabled(locked || timer.index >= timer.items.count - 1)
      }.controlSize(.extraLarge).lineLimit(1).minimumScaleFactor(0.8)
      HStack {
        Button(timer.held ? kioskText("Release Hold…") : kioskText("Emergency Hold"), systemImage: "hand.raised.fill", role: .destructive) {
          if timer.held { releasing = timer } else { session.command("hold") }
        }.tint(.red).disabled(!session.canOperate || (timer.held && !session.canControl))
        Button(kioskText("Undo"), systemImage: "arrow.uturn.backward") { session.command("undo") }.disabled(!timer.canUndo || !session.canControl)
      }

      Form {
        if let cues = timer.automation {
          HStack {
            Toggle(kioskText("Automatic cues"), isOn: Binding(get: { cues.enabled }, set: { session.setCues($0, revision: cues.revision) }))
              .disabled(!session.canOperate || (!cues.enabled && (!cues.configured || !session.canControl)))
            Button(kioskText("ProPresenter…")) { showingCues = true }
          }
          if let next = cues.next { LabeledContent(kioskText("Next cue"), value: next) }
          if let issue = cues.issue { Label(issue, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
        }
        LabeledContent(kioskText("Adjust this item")) {
          HStack {
            Button("−1 min") { session.command("adjust", ["seconds": -60]) }
              .accessibilityLabel(kioskText("Subtract one minute"))
            Button("+1 min") { session.command("adjust", ["seconds": 60]) }
              .accessibilityLabel(kioskText("Add one minute"))
            Button(kioskText("Reset")) { session.command("reset") }.disabled(timer.index < 0)
          }
        }.disabled(locked || timer.anchored)
        LabeledContent(kioskText("Stage cue")) {
          HStack {
            TextField(kioskText("Stage cue"), text: $cue, prompt: Text(kioskText("Message for the screens"))).labelsHidden().onSubmit(sendCue)
            Button(kioskText("Send"), action: sendCue).disabled(cue.trimmingCharacters(in: .whitespaces).isEmpty)
            Button(kioskText("Clear")) { session.command("clearCue") }.disabled(timer.cue == nil)
          }
        }.disabled(!session.canControl)
        Picker(kioskText("Countdown"), selection: mode(timer)) {
          Text(kioskText("Full item length")).tag("full")
          if timer.canSchedule {
            ForEach(timer.times) { time in
              let when = time.label()
              Text(kioskText("End items on time · %@", when)).tag("end|" + time.id)
              Text(kioskText("Follow the clock · %@", when)).tag("follow|" + time.id)
            }
          }
        }.disabled(locked)
        Picker(kioskText("Warning color"), selection: Binding(get: { timer.warning }, set: { session.command("settings", ["seconds": $0, "showNext": timer.showNext]) })) {
          ForEach(Array(Set([0, 30, 60, 120, 300, timer.warning])).sorted(), id: \.self) { seconds in
            Text(warningLabel(seconds)).tag(seconds)
          }
        }.disabled(!session.canControl)
        Toggle(kioskText("Show the next item"), isOn: Binding(get: { timer.showNext }, set: { session.command("settings", ["seconds": timer.warning, "showNext": $0]) }))
          .disabled(!session.canControl)
        if let variance = timer.variance, let finish = timer.finish {
          let time = Date(timeIntervalSince1970: finish / 1000).formatted(date: .omitted, time: .shortened)
          let difference = countdown(abs(variance))
          let detail = variance > 0 ? kioskText("%@ behind", difference) : kioskText("%@ ahead", difference)
          LabeledContent(kioskText("Finishes about"), value: time + " · " + detail)
        }
        if let last = timer.lastAction { LabeledContent(kioskText("Last change"), value: last) }
      }.formStyle(.grouped).scrollDisabled(true).padding(.horizontal, -20)
    }.frame(maxWidth: 620).frame(maxWidth: .infinity)
  }
  private func warningLabel(_ seconds: Int) -> String {
    switch seconds {
    case 0: kioskText("Off")
    case 1: kioskText("1 second left")
    case 2..<60: kioskText("%@ seconds left", String(seconds))
    default: kioskText("%@ left", countdown(Double(seconds) * 1000))
    }
  }

  private func sendCue() {
    let sent = cue
    session.command("cue", ["text": sent]) { if cue == sent { cue = "" } }
  }

  private func mode(_ timer: TimerState) -> Binding<String> {
    Binding {
      timer.schedule.map { "follow|" + $0 } ?? (timer.anchored ? "end|" + (timer.planTimeID ?? "") : "full")
    } set: { value in
      let parts = value.split(separator: "|").map(String.init)
      switch parts[0] {
      case "end": session.command("timingMode", ["mode": "schedule", "timeId": parts[1]])
      case "follow": session.command("schedule", ["timeId": parts[1]])
      default: session.command("timingMode", ["mode": "duration"])
      }
    }
  }

  private func order(_ timer: TimerState) -> some View {
    ScrollViewReader { scroll in
      List(timer.items) { item in
        Button { session.command("jump", ["index": item.id]) } label: {
          HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
              Text(item.title).fontWeight(item.id == timer.index ? .semibold : .regular)
              if let start = item.start { Text(start, style: .time).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
            Text(item.seconds > 0 ? countdown(Double(item.seconds) * 1000) : "–").monospacedDigit().foregroundStyle(.secondary)
          }.contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!session.canControl || timer.held)
        .listRowBackground(item.id == timer.index ? RoundedRectangle(cornerRadius: 6).fill(.tint.opacity(0.18)).padding(.horizontal, 6) : nil)
        .accessibilityAddTraits(item.id == timer.index ? .isSelected : [])
      }
      .onChange(of: timer.index) { _, index in withAnimation { scroll.scrollTo(index, anchor: .center) } }
    }
  }
}

/// The current item and countdown, colored like the kiosk screen.
struct TimerFace: View {
  let timer: TimerState
  let size: Double
  var body: some View {
    VStack(spacing: size * 0.06) {
      Text(timer.name).foregroundStyle(.secondary).lineLimit(1)
      Text(timer.title).font(.system(size: max(13, size * 0.3), weight: .semibold)).multilineTextAlignment(.center).lineLimit(2)
      TimelineView(.periodic(from: .now, by: 0.1)) { _ in
        VStack(spacing: 4) {
          Text(countdown(timer.remaining))
            .font(.system(size: size, weight: .bold, design: .rounded)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.5)
            .foregroundStyle(timer.held || timer.remaining < 0 ? .red : timer.remaining <= Double(timer.warning) * 1000 ? .orange : .primary)
          Text(timer.status.isEmpty ? " " : timer.status).foregroundStyle(timer.held ? .red : .secondary)
        }
      }
      if let cue = timer.cue { Text(cue).font(.headline).foregroundStyle(.tint) }
    }
  }
}

private struct ReplaceService: ViewModifier {
  let session: KioskSession
  @Binding var service: ServiceSelection?
  func body(content: Content) -> some View {
    content.confirmationDialog(kioskText("Replace the current timer?"), isPresented: Binding(get: { service != nil }, set: { if !$0 { service = nil } }), presenting: service) { service in
      Button(kioskText("Load %@", service.service.name)) { session.attempt { try await session.load(service) } }
    } message: { _ in Text(kioskText("The service loads fresh from Planning Center.")) }
  }
}

// MARK: - Services

struct ServicesPage: View {
  let session: KioskSession
  @State private var adding = false
  @State private var removing: ServiceSelection?
  @State private var replacing: ServiceSelection?

  var body: some View {
    List {
      ForEach(session.services) { service in
        LabeledContent {
          Button(kioskText("Load")) {
            guard let timer = session.timer else { return }
            let selection = ServiceSelection(service: service, revision: timer.revision)
            if timer.loaded { replacing = selection } else { session.attempt { try await session.load(selection) } }
          }.disabled(!session.canControl || session.timer?.held == true)
          if session.isAdmin, let timer = session.timer {
            Button(kioskText("Remove"), systemImage: "trash", role: .destructive) {
              removing = ServiceSelection(service: service, revision: timer.revision)
            }.labelStyle(.iconOnly)
              .disabled(timer.serviceID == service.id && !session.canControl)
          }
        } label: {
          Text(service.name)
          if session.timer?.serviceID == service.id && session.timer?.loaded == true { Text(kioskText("On the screens now")) }
        }.padding(.vertical, 4)
      }
    }
    .overlay {
      if session.services.isEmpty {
        ContentUnavailableView(kioskText("No services yet"), systemImage: "calendar", description: Text(kioskText("Add an upcoming plan from Planning Center.")))
      }
    }
    .toolbar {
      Button(kioskText("Clear Screens"), systemImage: "xmark.rectangle") {
        if let revision = session.timer?.revision { session.attempt { try await session.clear(revision: revision) } }
      }
        .disabled(session.timer?.loaded != true || session.timer?.held == true || !session.canControl)
      Button(kioskText("Add from Planning Center"), systemImage: "plus") { adding = true }.disabled(!session.canControl || session.planningCenter?.connected != true)
    }
    .sheet(isPresented: $adding) { PlanPicker(session: session).frame(width: 460, height: 480) }
    .modifier(ReplaceService(session: session, service: $replacing))
    .confirmationDialog(kioskText("Remove this service?"), isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { service in
      Button(kioskText("Remove"), role: .destructive) {
        session.attempt { try await session.remove(service) }
      }
    } message: { Text(kioskText("%@ stays in Planning Center.", $0.service.name)) }
  }
}

/// Choosing a plan saves it and puts it on every screen.
struct PlanPicker: View {
  private struct Choice {
    let plan: Plan
    let revision: String
  }
  let session: KioskSession
  @Environment(\.dismiss) private var dismiss
  @State private var plans: [Plan]?
  @State private var replacing: Choice?
  @State private var loading: Task<Void, Never>?
  @State private var busy = false
  @State private var message = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(kioskText("Choose a service")).font(.title2.bold()).padding([.horizontal, .top], 20).padding(.bottom, 8)
      List(plans ?? []) { plan in
        Button {
          guard let timer = session.timer else { return }
          let choice = Choice(plan: plan, revision: timer.revision)
          if timer.loaded { replacing = choice } else { choose(choice) }
        } label: {
          LabeledContent {
            Text(plan.date)
          } label: {
            Text(plan.type)
            Text([plan.title, plan.saved ? kioskText("Saved") : ""].filter { !$0.isEmpty }.joined(separator: " · "))
          }.padding(.vertical, 4).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(busy || !session.canControl || session.timer?.held == true)
      }
      .overlay {
        if let plans { if plans.isEmpty { ContentUnavailableView(kioskText("No upcoming plans"), systemImage: "calendar") } } else if message.isEmpty { ProgressView() }
      }
      HStack {
        Text(message).foregroundStyle(.red)
        Spacer()
        Button(kioskText("Cancel"), role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
      }.padding(16)
    }
    .interactiveDismissDisabled(busy)
    .onDisappear { loading?.cancel() }
    .confirmationDialog(kioskText("Replace the current timer?"), isPresented: Binding(get: { replacing != nil }, set: { if !$0 { replacing = nil } }), presenting: replacing) { choice in
      Button(kioskText("Load %@", choice.plan.type + " · " + choice.plan.date)) { choose(choice) }
    } message: { _ in Text(kioskText("The service loads fresh from Planning Center.")) }
    .task {
      do { plans = try await session.plans() } catch { message = error.localizedDescription }
    }
  }
  private func choose(_ choice: Choice) {
    guard !busy else { return }
    busy = true
    loading = Task {
      defer { busy = false; loading = nil }
      do {
        try await session.use(choice.plan, revision: choice.revision)
        if !Task.isCancelled { dismiss() }
      } catch is CancellationError {
      } catch { message = error.localizedDescription }
    }
  }
}

// MARK: - Planning Center

struct PlanningCenterPage: View {
  let session: KioskSession
  @State private var disconnecting = false
  var body: some View {
    Form {
      if let status = session.planningCenter, status.connected {
        LabeledContent {
          Button(kioskText("Disconnect…")) { disconnecting = true }
        } label: {
          Text(status.organization ?? "Planning Center")
          Text(kioskText("Connected. The kiosk renews this sign-in by itself."))
        }
      } else {
        Section {
          LabeledContent {
            PlanningCenterButton(session: session)
          } label: {
            Text(kioskText("On this Mac"))
            Text(kioskText("Opens Planning Center in your browser. The kiosk never sees your password."))
          }
          LabeledContent {
            Button(kioskText("Show Code on Screens")) { session.attempt { try await session.connection.post("pairing/showqr") } }
          } label: {
            Text(kioskText("On your phone"))
            Text(kioskText("Open Service Timer on your phone and scan the code on the kiosk screen."))
          }
        }
      }
    }
    .formStyle(.grouped)
    .confirmationDialog(kioskText("Disconnect Planning Center?"), isPresented: $disconnecting) {
      Button(kioskText("Disconnect"), role: .destructive) { session.attempt { try await session.disconnectPlanningCenter() } }
    } message: { Text(kioskText("Saved services stay, but no new plans load until someone signs in again.")) }
  }
}

struct PlanningCenterButton: View {
  let session: KioskSession
  var body: some View {
    if session.signingIn {
      HStack {
        ProgressView().controlSize(.small)
        Text(kioskText("Finish in your browser"))
        Button(kioskText("Cancel")) { session.cancelSignIn() }
      }
    } else {
      Button(kioskText("Sign In with Planning Center")) { session.attempt { try await session.connectPlanningCenter() } }.buttonStyle(.borderedProminent)
    }
  }
}

/// First run on this computer, in the same order as the phone app.
struct SetupView: View {
  let session: KioskSession
  /// A one-time code, when setting up a kiosk over the network.
  var setupToken: String?
  var finished: () -> Void = {}
  @State private var username = ""
  @State private var password = ""
  @State private var confirm = ""
  @State private var message = ""
  @State private var busy = false

  var body: some View {
    if session.needsAdministrator || session.planningCenter == nil {
      VStack(alignment: .leading, spacing: 14) {
        Text(kioskText("Create the administrator")).font(.title2.bold())
        Text(kioskText("This account controls the kiosk from phones and other computers. It is separate from Planning Center.")).foregroundStyle(.secondary)
        TextField(kioskText("Username"), text: $username).textContentType(.username)
        SecureField(kioskText("Password (at least 8 characters)"), text: $password).textContentType(.newPassword)
        SecureField(kioskText("Confirm password"), text: $confirm).textContentType(.newPassword).onSubmit(create)
        if !message.isEmpty { Text(message).foregroundStyle(.red) }
        Button(kioskText("Continue"), action: create).buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
          .disabled(busy || username.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty)
      }.textFieldStyle(.roundedBorder).controlSize(.large)
    } else if session.planningCenter?.connected != true {
      VStack(alignment: .leading, spacing: 14) {
        Text(kioskText("Connect Planning Center")).font(.title2.bold())
        Text(kioskText("Sign in with your own Planning Center account in your browser. The kiosk only reads services.")).foregroundStyle(.secondary)
        HStack {
          PlanningCenterButton(session: session)
          Button(kioskText("Not Now"), action: finished)
        }
      }.controlSize(.large)
    } else {
      PlanPicker(session: session).frame(minHeight: 380)
    }
  }
  private func create() {
    guard !busy else { return }
    guard password == confirm else { message = kioskText("The passwords do not match."); return }
    busy = true
    Task {
      defer { busy = false }
      do {
        try await session.createAdministrator(username, password, setupToken: setupToken)
        password = ""
        confirm = ""
        message = ""
      } catch { message = error.localizedDescription }
    }
  }
}

// MARK: - Displays

struct DisplaysPage: View {
  struct Display: Identifiable { let id, name: String; let connected: Bool }
  let session: KioskSession
  @State private var displays: [Display] = []
  @State private var naming = false
  @State private var name = ""
  @State private var enrollment: (address: String, fingerprint: String, code: String)?

  var body: some View {
    Form {
      Section(kioskText("Phones")) {
        LabeledContent {
          Button(kioskText("Show Code on Screens")) { session.attempt { try await session.connection.post("pairing/showqr") } }
        } label: {
          Text(kioskText("Pair a phone"))
          Text(kioskText("Scan the code in the Service Timer app. It shows for one minute."))
        }
      }
      Section {
        ForEach(displays) { display in
          LabeledContent {
            Button(kioskText("Remove")) { session.attempt { try await session.connection.post("displays/revoke", ["id": display.id]); await refresh() } }
          } label: {
            Text(display.name)
            Text(display.connected ? kioskText("Online") : kioskText("Offline"))
          }
        }
        if let enrollment {
          VStack(alignment: .leading, spacing: 6) {
            Text(kioskText("On the TV open Settings, choose Connect external kiosk and enter:"))
            Grid(alignment: .leadingFirstTextBaseline, verticalSpacing: 6) {
              GridRow { Text(kioskText("Address")).foregroundStyle(.secondary); Text(enrollment.address) }
              GridRow { Text(kioskText("Fingerprint")).foregroundStyle(.secondary); Text(enrollment.fingerprint) }
              GridRow { Text(kioskText("Setup code")).foregroundStyle(.secondary); Text(enrollment.code) }
            }.monospaced().textSelection(.enabled)
          }
        }
        LabeledContent(kioskText("Follow this kiosk from another TV")) { Button(kioskText("Add…")) { name = ""; naming = true } }
      } header: { Text(kioskText("TV displays")) }
    }
    .formStyle(.grouped)
    .alert(kioskText("Add a TV display"), isPresented: $naming) {
      TextField(kioskText("Main auditorium"), text: $name)
      Button(kioskText("Create Code"), action: enroll)
      Button(kioskText("Cancel"), role: .cancel) {}
    }
    .task { while !Task.isCancelled { await refresh(); try? await Task.sleep(for: .seconds(5)) } }
  }
  private func refresh() async {
    guard let list = try? await session.connection.get("displays")["displays"] as? [JSON] else { return }
    displays = list.map { Display(id: $0["id"] as? String ?? "", name: $0["name"] as? String ?? "", connected: $0["connected"] as? Bool ?? false) }
  }
  private func enroll() {
    session.attempt {
      let result = try await session.connection.post("displays/enroll", ["name": name])
      enrollment = (result["address"] as? String ?? kioskText("Connect the kiosk to the network"), result["fingerprint"] as? String ?? "", result["code"] as? String ?? "")
      try await Task.sleep(for: .milliseconds(result["ttl"] as? Int ?? 300_000))
      enrollment = nil
    }
  }
}

// MARK: - Accounts

struct AccountsPage: View {
  struct Account: Identifiable, Hashable { var username, role: String; let primary: Bool; var id: String { username } }
  struct Person: Identifiable { let id, name, role: String; let isSelf: Bool }
  static let roles = [("admin", kioskText("Administrator")), ("operator", kioskText("Operator")), ("viewer", kioskText("Viewer"))]
  static let access = roles + [("none", kioskText("No access"))]
  let session: KioskSession
  /// Nil while the kiosk belongs to no church, and on kiosks before this existed.
  @State private var people: [Person]?
  @State private var newPeople = "operator"
  @State private var accounts: [Account] = []
  @State private var editing: Account?
  @State private var removing: Account?

  var body: some View {
    Form {
      Section {
        ForEach(accounts) { account in
          LabeledContent {
            if !account.primary {
              Button(kioskText("Edit…")) { editing = account }
              Button(kioskText("Remove")) { removing = account }
            }
          } label: {
            Text(account.username)
            let role = Self.roles.first { $0.0 == account.role }?.1 ?? account.role
            Text(account.primary ? kioskText("%@ · primary", role) : role)
          }
        }
        Button(kioskText("Add an Account…")) { editing = Account(username: "", role: "operator", primary: false) }
      } footer: { Text(kioskText("Administrators change settings, operators run the timer, and viewers only watch.")) }
      if let people {
        Section {
          Picker(kioskText("New people"), selection: choice(newPeople) { ["role": $0] }) {
            ForEach(Self.access.dropFirst(), id: \.0) { Text($0.1).tag($0.0) }
          }
          ForEach(people) { person in
            Picker(selection: choice(person.role) { ["id": person.id, "role": $0] }) {
              ForEach(Self.access, id: \.0) { Text($0.1).tag($0.0) }
            } label: {
              Text(person.name)
              if person.isSelf { Text(kioskText("You")) }
            }.disabled(person.isSelf)
          }
        } header: { Text(kioskText("Planning Center people")) } footer: {
          Text(kioskText("Anyone in the kiosk's church can sign in with Planning Center. They appear here after the first time. A change applies at once."))
        }
      }
    }
    .formStyle(.grouped)
    .sheet(item: $editing) { AccountEditor(session: session, account: $0) { await refresh() } }
    .confirmationDialog(kioskText("Remove this account?"), isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { account in
      Button(kioskText("Remove"), role: .destructive) {
        session.attempt { try await session.connection.post("operators/remove", ["username": account.username]); await refresh() }
      }
    } message: { Text(kioskText("%@ is signed out everywhere.", $0.username)) }
    .task { await refresh() }
  }
  private func refresh() async {
    guard let answer = try? await session.connection.get("operators"), let list = answer["accounts"] as? [JSON] else { return }
    show(answer)
    accounts = list.map { Account(username: $0["username"] as? String ?? "", role: $0["role"] as? String ?? "", primary: $0["primary"] as? Bool ?? false) }
  }
  private func show(_ answer: JSON) {
    newPeople = answer["newPeople"] as? String ?? "operator"
    people = (answer["people"] as? [JSON])?.map {
      Person(id: $0["id"] as? String ?? "", name: $0["name"] as? String ?? "", role: $0["role"] as? String ?? "", isSelf: $0["self"] as? Bool ?? false)
    }
  }
  /// Shows what the kiosk has, and sends a new choice to it.
  private func choice(_ role: String, _ body: @escaping (String) -> JSON) -> Binding<String> {
    Binding(get: { role }, set: { value in
      let body = body(value)
      session.attempt { show(try await session.connection.post(body["id"] == nil ? "operators/new-people" : "operators/people", body)) }
    })
  }
}

private struct AccountEditor: View {
  let session: KioskSession
  @State var account: AccountsPage.Account
  let saved: () async -> Void
  @State private var password = ""
  @State private var message = ""
  @Environment(\.dismiss) private var dismiss
  private let isNew: Bool

  init(session: KioskSession, account: AccountsPage.Account, saved: @escaping () async -> Void) {
    self.session = session
    _account = State(initialValue: account)
    self.saved = saved
    isNew = account.username.isEmpty
  }
  var body: some View {
    Form {
      if isNew { TextField(kioskText("Username"), text: $account.username) } else { LabeledContent(kioskText("Username"), value: account.username) }
      Picker(kioskText("Role"), selection: $account.role) { ForEach(AccountsPage.roles, id: \.0) { Text($0.1).tag($0.0) } }
      SecureField(isNew ? kioskText("Password") : kioskText("New password"), text: $password, prompt: Text(isNew ? kioskText("At least 8 characters") : kioskText("Leave empty to keep")))
        .textContentType(.newPassword)
      if !message.isEmpty { Text(message).foregroundStyle(.red) }
    }
    .formStyle(.grouped).frame(width: 420)
    .toolbar {
      ToolbarItem(placement: .cancellationAction) { Button(kioskText("Cancel")) { dismiss() } }
      ToolbarItem(placement: .confirmationAction) { Button(kioskText("Save"), action: save).disabled(account.username.isEmpty || isNew && password.isEmpty) }
    }
  }
  private func save() {
    Task {
      var body: JSON = ["username": account.username, "role": account.role]
      if !password.isEmpty { body["password"] = password }
      do { try await session.connection.post("operators", body); await saved(); dismiss() } catch { message = error.localizedDescription }
    }
  }
}
