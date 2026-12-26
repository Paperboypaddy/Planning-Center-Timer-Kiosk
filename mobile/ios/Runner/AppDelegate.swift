import Flutter
import UIKit
import Security
import Darwin
import WidgetKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private let bridge = DeviceBridge()
  private let production = ProductionBridge()
  private let bluetooth = BluetoothBridge()

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    bridge.register(engineBridge.applicationRegistrar.messenger())
    production.register(engineBridge.applicationRegistrar.messenger())
    bluetooth.register(engineBridge.applicationRegistrar.messenger())
  }
}

private final class DeviceBridge: NSObject, FlutterStreamHandler, NetServiceBrowserDelegate, NetServiceDelegate {
  private var sink: FlutterEventSink?
  private var browser: NetServiceBrowser?
  private var services: Set<NetService> = []
  private let service = "com.paperboypaddy.servicetimer.sessions"
  private let account = "kiosks-v1"
  private let backupAccount = "kiosks-unreadable-backup-v1"
  private let personAccount = "person-v1"

  func register(_ messenger: FlutterBinaryMessenger) {
    FlutterEventChannel(name: "servicetimer/discovery", binaryMessenger: messenger).setStreamHandler(self)
    FlutterMethodChannel(name: "servicetimer/operator", binaryMessenger: messenger).setMethodCallHandler { call, result in
      switch call.method {
      case "loadPreferences": result(UserDefaults.standard.string(forKey: "operatorPreferences"))
      case "savePreferences":
        guard let value = call.arguments as? String else { result(FlutterError(code: "operator", message: "Invalid preferences", details: nil)); return }
        UserDefaults.standard.set(value, forKey: "operatorPreferences"); result(nil)
      case "writeWidget":
        guard let defaults = UserDefaults(suiteName: "group.com.paperboypaddy.servicetimer") else {
          result(FlutterError(code: "widget", message: "Widget storage unavailable", details: nil)); return
        }
        if let value = call.arguments as? String { defaults.set(value, forKey: "ServiceTimerWidgetSnapshot") }
        else { defaults.removeObject(forKey: "ServiceTimerWidgetSnapshot") }
        WidgetCenter.shared.reloadTimelines(ofKind: "ServiceTimerWidget")
        result(nil)
      default: result(FlutterMethodNotImplemented)
      }
    }
    FlutterMethodChannel(name: "servicetimer/device", binaryMessenger: messenger).setMethodCallHandler { [weak self] call, result in
      guard let self else { result(FlutterError(code: "device", message: "Device unavailable", details: nil)); return }
      switch call.method {
      case "startDiscovery": self.startDiscovery(); result(nil)
      case "stopDiscovery": self.stopDiscovery(); result(nil)
      case "keepAwake": UIApplication.shared.isIdleTimerDisabled = call.arguments as? Bool ?? false; result(nil)
      case "load": self.load(self.account, result)
      case "loadAccount": self.load(self.personAccount, result)
      case "save", "saveAccount":
        guard let value = call.arguments as? String else { result(FlutterError(code: "device", message: "Invalid storage value", details: nil)); return }
        self.save(value, to: call.method == "save" ? self.account : self.personAccount, result)
      case "recover":
        guard let value = call.arguments as? String else { result(FlutterError(code: "device", message: "Invalid storage value", details: nil)); return }
        self.recover(value, result)
      default: result(FlutterMethodNotImplemented)
      }
    }
  }

  private func itemQuery(_ name: String) -> [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name] }
  private func initializeStorage(_ result: FlutterResult) -> Bool {
    let marker = "service_timer_install_initialized"
    if UserDefaults.standard.bool(forKey: marker) { return true }
    // The Keychain can outlive an uninstall. A fresh install starts unpaired.
    for name in [account, backupAccount, personAccount] {
      let status = SecItemDelete(itemQuery(name) as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else {
        result(FlutterError(code: "storage", message: "Keychain initialization failed", details: status)); return false
      }
    }
    UserDefaults.standard.set(true, forKey: marker)
    return true
  }
  private func load(_ name: String, _ result: FlutterResult) {
    guard initializeStorage(result) else { return }
    var request = itemQuery(name)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &item)
    if status == errSecItemNotFound { result(nil); return }
    if status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) { result(value); return }
    result(FlutterError(code: "storage", message: "Keychain read failed", details: status))
  }
  private func writeData(_ data: Data, to name: String) -> OSStatus {
    let item = itemQuery(name)
    var status = SecItemUpdate(item as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecItemNotFound {
      var request = item
      request[kSecValueData as String] = data
      request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      status = SecItemAdd(request as CFDictionary, nil)
    }
    return status
  }
  private func save(_ value: String, to name: String, _ result: FlutterResult) {
    guard initializeStorage(result) else { return }
    let status = writeData(Data(value.utf8), to: name)
    if status == errSecSuccess { result(nil) }
    else { result(FlutterError(code: "storage", message: "Keychain write failed", details: status)) }
  }
  private func recover(_ value: String, _ result: FlutterResult) {
    guard initializeStorage(result) else { return }
    var request = itemQuery(account)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &item)
    if status == errSecSuccess, let data = item as? Data {
      let backup = writeData(data, to: backupAccount)
      guard backup == errSecSuccess else { result(FlutterError(code: "storage", message: "Keychain backup failed", details: backup)); return }
    } else if status != errSecItemNotFound {
      result(FlutterError(code: "storage", message: "Keychain read failed", details: status)); return
    }
    save(value, to: account, result)
  }

  func onListen(withArguments arguments: Any?, eventSink events: @escaping FlutterEventSink) -> FlutterError? { sink = events; return nil }
  func onCancel(withArguments arguments: Any?) -> FlutterError? { stopDiscovery(); sink = nil; return nil }
  private func startDiscovery() {
    stopDiscovery()
    let browser = NetServiceBrowser()
    browser.delegate = self
    self.browser = browser
    browser.searchForServices(ofType: "_servicetimer._tcp.", inDomain: "local.")
  }
  private func stopDiscovery() {
    browser?.stop(); browser?.delegate = nil; browser = nil
    for service in services { service.stop(); service.delegate = nil }
    services.removeAll()
  }
  func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
    guard browser === self.browser else { return }
    guard services.count < 64 else { return }
    services.insert(service); service.delegate = self; service.resolve(withTimeout: 5)
  }
  func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
    service.stop(); service.delegate = nil; services.remove(service)
  }
  func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
    sink?(["error": "Bonjour discovery unavailable"])
  }
  func netServiceDidResolveAddress(_ service: NetService) {
    guard services.contains(service), service.port > 0 else { return }
    let hosts = (service.addresses ?? []).compactMap { address -> String? in
      address.withUnsafeBytes { bytes -> String? in
        guard let base = bytes.baseAddress, bytes.count >= MemoryLayout<sockaddr>.size else { return nil }
        var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        let status = getnameinfo(base.assumingMemoryBound(to: sockaddr.self), socklen_t(bytes.count), &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST)
        return status == 0 ? String(cString: name) : nil
      }
    }.sorted { !$0.contains(":") && $1.contains(":") }
    for host in hosts.prefix(4) {
      let endpoint = host.contains(":") ? "[\(host.replacingOccurrences(of: "%", with: "%25"))]" : host
      sink?(["name": service.name, "address": "https://\(endpoint):\(service.port)"])
    }
  }
  func netService(_ service: NetService, didNotResolve errorDict: [String: NSNumber]) {
    service.stop(); service.delegate = nil; services.remove(service)
  }
}
