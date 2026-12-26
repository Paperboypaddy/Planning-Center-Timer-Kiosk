import CryptoKit
import XCTest

/// Drives both apps end to end with synthetic Planning Center data and keeps a
/// picture of each screen. The debug builds use folders instead of the keychain.
final class AppsUITests: XCTestCase {
  // Each first-run scenario needs its own data, even in a shared test process.
  private let folder = URL(fileURLWithPath: "/tmp/service-timer-qa-\(UUID().uuidString)")
  private let username = "Sunday Team"
  private let password = UUID().uuidString

  override func setUp() { continueAfterFailure = false }
  override func tearDown() { try? FileManager.default.removeItem(at: folder) }

  private func launch(_ name: String, _ arguments: [String] = [], data: String? = nil, language: String = "en") -> XCUIApplication {
    let products = Bundle(for: Self.self).bundleURL.pathComponents.prefix { !$0.hasSuffix("-Runner.app") }
    let app = XCUIApplication(url: URL(fileURLWithPath: NSString.path(withComponents: Array(products))).appendingPathComponent(name + ".app"))
    app.launchArguments = [
      "-AppleLanguages", "(\(language))", "-AppleLocale", language == "es" ? "es_ES" : "en_US",
    ] + arguments
    app.launchEnvironment = [
      "SERVICE_TIMER_QA_DATA": folder.appendingPathComponent(data ?? name).path, "SERVICE_TIMER_QA_SYNTHETIC_PCO": "1",
    ]
    app.launch()
    return app
  }
  private func picture(_ name: String, _ app: XCUIApplication) {
    let attachment = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
  private func fill(_ field: XCUIElement, _ text: String) { field.click(); field.typeText(text) }

  func testSpanishKioskAndRemote() {
    let kiosk = launch("Service Timer", ["--windowed"], language: "es")
    defer { kiosk.terminate() }
    let signIn = kiosk.buttons["Iniciar sesión en esta Mac"].firstMatch
    XCTAssert(signIn.waitForExistence(timeout: 30))
    // SwiftUI exposes a heading as a label or a value depending on its role.
    func heading(_ text: String) -> XCUIElement {
      kiosk.windows.descendants(matching: .any)
        .matching(NSPredicate(format: "label == %@ OR value == %@", text, text)).firstMatch
    }
    XCTAssert(heading("Configurar Service Timer").waitForExistence(timeout: 10))
    signIn.click()
    XCTAssert(heading("Crear la cuenta de administrador").waitForExistence(timeout: 10))
    let remote = launch("Service Timer Remote", language: "es")
    defer { remote.terminate() }
    let local = remote.buttons["Continuar solo en modo local"].firstMatch
    XCTAssert(local.waitForExistence(timeout: 20))
    local.click()
    XCTAssert(remote.buttons["Introducir enlace…"].firstMatch.waitForExistence(timeout: 10))
  }

  func testKioskAndRemote() throws {
    let kiosk = launch("Service Timer", ["--windowed"])
    defer { kiosk.terminate() }
    let signIn = kiosk.buttons["Sign In on This Mac"]
    XCTAssert(signIn.waitForExistence(timeout: 30))
    picture("kiosk-1-setup", kiosk)

    signIn.click()
    fill(kiosk.textFields.firstMatch, username)
    fill(kiosk.secureTextFields.element(boundBy: 0), password)
    fill(kiosk.secureTextFields.element(boundBy: 1), password)
    picture("kiosk-2-administrator", kiosk)
    kiosk.buttons["Continue"].click()

    let connect = kiosk.buttons["Sign In with Planning Center"]
    XCTAssert(connect.waitForExistence(timeout: 20))
    picture("kiosk-3-planning-center", kiosk)
    connect.click()
    let plan = kiosk.buttons.containing(NSPredicate(format: "label CONTAINS 'Sunday service'")).firstMatch
    XCTAssert(plan.waitForExistence(timeout: 20))
    picture("kiosk-4-choose-service", kiosk)
    plan.click()
    XCTAssert(plan.waitForNonExistence(timeout: 20))
    Thread.sleep(forTimeInterval: 1.5)
    picture("kiosk-5-timer", kiosk)

    kiosk.typeKey(",", modifierFlags: .command)
    let settings = kiosk.windows["Timer"]
    XCTAssert(settings.waitForExistence(timeout: 10))
    picture("settings-timer", kiosk)
    for page in ["Services", "Planning Center", "Phones and displays", "Accounts", "This Mac"] {
      kiosk.staticTexts[page].firstMatch.click()
      Thread.sleep(forTimeInterval: 1)
      picture("settings-" + page.lowercased().replacingOccurrences(of: " ", with: "-"), kiosk)
    }

    // The network never lets a stranger in, not even from this Mac.
    let certificate = try Data(contentsOf: folder.appendingPathComponent("Service Timer/certificate"))
    let id = Data(SHA256.hash(data: certificate)).base64EncodedString().addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    let link = "servicetimer://pair?address=https%3A%2F%2F127.0.0.1%3A8443&id=\(id)"

    // With a Planning Center account, the kiosk asks for nothing else.
    let member = launch("Service Timer Remote", data: "member")
    XCTAssert(member.buttons["Sign In with Planning Center"].waitForExistence(timeout: 20))
    picture("remote-0-welcome", member)
    member.buttons["Sign In with Planning Center"].click()
    XCTAssert(member.staticTexts["Synthetic church"].waitForExistence(timeout: 20))
    picture("remote-0-signed-in", member)
    member.buttons["Enter Link…"].click()
    fill(member.textFields.firstMatch, link)
    // Not its copy in the Touch Bar, nor a kiosk in the list behind.
    member.sheets.buttons["Connect"].firstMatch.click()
    XCTAssert(member.buttons["Start"].waitForExistence(timeout: 20))
    member.terminate()

    // The kiosk now lists that person, so that an administrator can choose their access.
    kiosk.activate()
    kiosk.staticTexts["Accounts"].firstMatch.click()
    let person = kiosk.staticTexts["Sam Example"].firstMatch
    XCTAssert(person.waitForExistence(timeout: 10))
    picture("settings-accounts-person", kiosk)

    // Local only: the kiosk's own username and password.
    let remote = launch("Service Timer Remote", ["-AppleInterfaceStyle", "Dark"])
    defer { remote.terminate() }
    XCTAssert(remote.buttons["Continue Local Only"].waitForExistence(timeout: 20))
    picture("remote-0-welcome-dark", remote)
    remote.buttons["Continue Local Only"].click()
    XCTAssert(remote.buttons["Enter Link…"].waitForExistence(timeout: 20))
    picture("remote-1-kiosks", remote)
    remote.buttons["Enter Link…"].click()
    fill(remote.textFields.firstMatch, link)
    remote.sheets.buttons["Connect"].firstMatch.click()
    XCTAssert(remote.secureTextFields.firstMatch.waitForExistence(timeout: 20))
    fill(remote.textFields.firstMatch, username)
    fill(remote.secureTextFields.firstMatch, password)
    picture("remote-2-sign-in", remote)
    remote.sheets.buttons["Sign In"].firstMatch.click()

    let start = remote.buttons["Start"]
    XCTAssert(start.waitForExistence(timeout: 20))
    start.click()
    XCTAssert(remote.buttons["Pause"].waitForExistence(timeout: 10))
    picture("remote-3-timer", remote)
    remote.windows.buttons["Next"].firstMatch.click()
    Thread.sleep(forTimeInterval: 2)
    remote.typeKey("t", modifierFlags: .command)
    let small = remote.windows["Compact Timer"]
    XCTAssert(small.waitForExistence(timeout: 10))
    // It stays open while its contents change.
    small.buttons["Back"].click()
    Thread.sleep(forTimeInterval: 2)
    XCTAssert(small.exists)
    let compact = XCTAttachment(screenshot: small.screenshot())
    compact.name = "remote-4-compact"
    compact.lifetime = .keepAlways
    add(compact)
    let whole = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    whole.name = "whole-desktop"
    whole.lifetime = .keepAlways
    add(whole)
  }
}
