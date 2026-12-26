import AppKit
import Network
import Observation

@MainActor @Observable final class RemoteModel {
  struct Found: Identifiable { let name: String; let endpoint: NWEndpoint; var id: String { name } }
  enum Step: Identifiable {
    case match(KioskAddress, symbols: String, request: String)
    /// `planningCenter` is false when only a kiosk account can be used.
    case signIn(KioskAddress, planningCenter: Bool)
    case setUp(KioskAddress, KioskSession, token: String)
    var id: String {
      switch self {
      case .match(_, _, let request): "match " + request
      case .signIn(let kiosk, _): "sign in " + kiosk.id
      case .setUp(let kiosk, _, _): "set up " + kiosk.id
      }
    }
  }

  /// How this person signs in to kiosks. Nil until they choose.
  enum Account: Codable, Equatable { case local, planningCenter(Person) }

  private(set) var account: Account?
  private(set) var ready = false
  private(set) var saved: [KioskAddress] = []
  private(set) var found: [Found] = []
  private(set) var current: KioskAddress?
  private(set) var session: KioskSession?
  private(set) var busy = false
  private(set) var stepMessage: String?
  var step: Step? { didSet { stepMessage = nil } }
  var errorMessage: String?

  private let store = SecretStore(service: "servicetimer.remote")
  private let planningCenter = PlanningCenterSignIn()
  private var browser: NWBrowser?
  private var keys: Any?

  func start() async {
    guard browser == nil, keys == nil else { return }
    keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in self?.handle(event) == true ? nil : event }
    do {
      if let data = try store.read("kiosks") { saved = try JSONDecoder().decode([KioskAddress].self, from: data) }
      if let data = try store.read("account") { account = try JSONDecoder().decode(Account.self, from: data) }
    } catch { errorMessage = kioskText("Saved kiosks could not be read from the keychain.") }
    ready = true
    if SecretStore.testFolder == nil { browse() }
    // Opens the last kiosk while its session lasts, but never a browser.
    if account != nil, let last = saved.first, last.cookie != nil { open(last, byHand: false) }
  }

  private func browse() {
    let browser = NWBrowser(for: .bonjour(type: "_servicetimer._tcp", domain: nil), using: .tcp)
    browser.browseResultsChangedHandler = { [weak self] results, _ in
      let found = results.compactMap { result -> Found? in
        guard case .service(let name, _, _, _) = result.endpoint else { return nil }
        return Found(name: name, endpoint: result.endpoint)
      }.sorted { $0.name < $1.name }
      Task { @MainActor in self?.found = found }
    }
    browser.start(queue: .main)
    self.browser = browser
  }

  /// Space and the arrow keys run the timer, but never while someone types.
  private func handle(_ event: NSEvent) -> Bool {
    guard let session, step == nil, event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty,
      let window = event.window, !window.isSheet, window.attachedSheet == nil, !(window.firstResponder is NSText)
    else { return false }
    switch event.keyCode {
    case 49 where !NSApp.isFullKeyboardAccessEnabled: if !event.isARepeat { session.toggle() }
    case 123: if !event.isARepeat { session.step(-1) }
    case 124: if !event.isARepeat { session.step(1) }
    default: return false
    }
    return true
  }

  private func work(_ body: @escaping () async throws -> Void) {
    guard !busy else { return }
    busy = true
    Task {
      defer { busy = false }
      do { try await body() } catch is CancellationError {} catch {
        if step == nil { errorMessage = error.localizedDescription } else { stepMessage = error.localizedDescription }
      }
    }
  }

  private func remember(_ kiosk: KioskAddress) {
    saved.removeAll { $0.id == kiosk.id }
    saved.insert(kiosk, at: 0)
    save()
  }
  private func save() {
    do { try store.save("kiosks", JSONEncoder().encode(saved)) }
    catch { errorMessage = kioskText("The keychain did not save this kiosk. You will need to pair it again next time.") }
  }

  // MARK: This person

  func signInToApp() {
    work { [self] in try choose(.planningCenter(await planningCenter.person())) }
  }
  func continueLocalOnly() {
    do { try choose(.local) } catch { errorMessage = kioskText("The keychain did not save your choice.") }
  }
  private func choose(_ account: Account) throws {
    try store.save("account", JSONEncoder().encode(account))
    self.account = account
  }
  /// Back to the first question. Kiosks stay in the list but need a new sign-in.
  func changeAccount() {
    leave()
    account = nil
    for index in saved.indices { saved[index].cookie = nil }
    save()
    do { try store.remove("account") } catch { errorMessage = kioskText("The keychain did not remove your sign-in.") }
  }
  func cancelBrowser() { planningCenter.cancel() }

  // MARK: Pairing

  func pair(_ item: Found) {
    work { [self] in
      let (certificate, url) = try await inspect(item.endpoint)
      let id = certificateID(certificate)
      if var known = saved.first(where: { $0.id == id }) {
        known.url = url
        return try await connect(known)
      }
      let kiosk = KioskAddress(id: id, name: item.name, url: url)
      let connection = try NetworkConnection(kiosk)
      if try await connection.get("auth/status")["setupRequired"] as? Bool == true {
        throw KioskError(status: 409, message: kioskText("This kiosk is new. Set it up on its own screen, with your phone, or with its pairing link."))
      }
      let own = pairingCommitment()
      let pairing = try await connection.post("pairing/start", ["commit": own.commit])
      guard let request = pairing["id"] as? String, let theirs = pairing["nonce"] as? String else {
        throw KioskError(status: 502, message: kioskText("The kiosk sent an unexpected answer."))
      }
      // Sent only now that the kiosk has committed to its own number.
      try await connection.post("pairing/reveal", ["id": request, "nonce": own.nonce])
      let nonce = pairingSeed(kiosk: theirs, phone: own.nonce)
      step = .match(kiosk, symbols: pairingSymbols(certificate: certificate, nonce: nonce), request: request)
    }
  }
  func answer(_ step: Step, matches: Bool) {
    guard case .match(let kiosk, _, let request) = step else { return }
    self.step = nil
    work { [self] in
      try await NetworkConnection(kiosk).post("pairing/finish", ["id": request, "confirm": matches])
      if matches { try await connect(kiosk) }
    }
  }
  func pair(link text: String) {
    guard let link = PairingLink(text) else { errorMessage = kioskText("That is not a Service Timer pairing link."); return }
    work { [self] in
      var failure: Error = KioskError(status: 0, message: kioskText("The kiosk is not answering."))
      for url in link.addresses {
        // The link names the certificate, so a wrong device cannot answer.
        let known = saved.first { $0.id == link.id }
        let kiosk = KioskAddress(id: link.id, name: known?.name ?? url.host ?? kioskText("Kiosk"), url: url, cookie: known?.cookie)
        do {
          let connection = try NetworkConnection(kiosk)
          let status = try await connection.get("auth/status")
          guard status["setupRequired"] as? Bool == true else { return try await connect(kiosk) }
          guard let token = link.setupToken else { throw KioskError(status: 409, message: kioskText("This kiosk needs a new code from its screen.")) }
          step = .setUp(kiosk, KioskSession(connection: connection, isLocal: false), token: token)
          return
        } catch { failure = error }
      }
      throw failure
    }
  }
  func finishSetup(_ kiosk: KioskAddress, _ session: KioskSession) {
    guard let connection = session.connection as? NetworkConnection, let cookie = connection.cookie else { return }
    var kiosk = kiosk
    kiosk.cookie = cookie
    remember(kiosk)
    current = kiosk
    self.session = session
  }

  // MARK: Sessions

  func open(_ kiosk: KioskAddress, byHand: Bool = true) {
    work { [self] in
      guard let host = kiosk.url.host, let port = NWEndpoint.Port(rawValue: UInt16(kiosk.url.port ?? 443)) else { return }
      var kiosk = kiosk
      // The kiosk may have a new address, so look for its certificate.
      for endpoint in [NWEndpoint.hostPort(host: .init(host), port: port)] + found.map(\.endpoint) {
        guard let (certificate, url) = try? await inspect(endpoint), certificateID(certificate) == kiosk.id else { continue }
        kiosk.url = url
        return try await connect(kiosk, byHand: byHand)
      }
      throw KioskError(status: 0, message: kioskText("%@ is not answering. Check that it is on and uses the same network.", kiosk.name))
    }
  }
  private func connect(_ kiosk: KioskAddress, byHand: Bool = true) async throws {
    let connection = try NetworkConnection(kiosk)
    let status = try await connection.get("auth/status")
    if status["setupRequired"] as? Bool == true {
      throw KioskError(status: 409, message: kioskText("%@ was reset. Set it up again with the code on its screen.", kiosk.name))
    }
    remember(kiosk)
    guard status["authenticated"] as? Bool == true else {
      var offered = false
      if case .planningCenter = account { offered = status["planningCenter"] as? Bool == true }
      step = .signIn(kiosk, planningCenter: offered)
      if offered, byHand { try await useBrowser(kiosk) }
      return
    }
    current = kiosk
    session = KioskSession(connection: connection, isLocal: false)
  }
  func signInWithPlanningCenter(_ kiosk: KioskAddress) { work { [self] in try await useBrowser(kiosk) } }
  private func useBrowser(_ kiosk: KioskAddress) async throws {
    let connection = try NetworkConnection(kiosk)
    do { try await planningCenter.signIn(to: connection, kioskID: kiosk.id) }
    catch let error as KioskError where error.code == "not_connected" {
      step = .signIn(kiosk, planningCenter: false)
      throw error
    }
    entered(kiosk, connection)
  }
  private func entered(_ kiosk: KioskAddress, _ connection: NetworkConnection) {
    var kiosk = kiosk
    kiosk.cookie = connection.cookie
    step = nil
    remember(kiosk)
    current = kiosk
    session = KioskSession(connection: connection, isLocal: false)
    NSApp.activate()
  }
  func signIn(_ kiosk: KioskAddress, _ username: String, _ password: String) {
    work { [self] in
      let connection = try NetworkConnection(kiosk)
      try await connection.post("auth/login", ["username": username.trimmingCharacters(in: .whitespaces), "password": password])
      entered(kiosk, connection)
    }
  }
  func leave() { session = nil; current = nil }
  func sessionEnded() {
    guard var kiosk = current else { return }
    leave()
    kiosk.cookie = nil
    remember(kiosk)
    let ended = kiosk
    work { [self] in try await connect(ended, byHand: false) }
  }
  func signOut() {
    guard var kiosk = current, let connection = session?.connection else { return }
    leave()
    kiosk.cookie = nil
    remember(kiosk)
    Task { _ = try? await connection.post("auth/logout") }
  }
  func forget(_ kiosk: KioskAddress) { saved.removeAll { $0.id == kiosk.id }; save() }
}
