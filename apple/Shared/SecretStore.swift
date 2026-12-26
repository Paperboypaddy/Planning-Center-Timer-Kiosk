import Foundation
import Security

struct SecretStoreError: Error { let status: OSStatus }

/// Small secrets in the keychain of this device.
struct SecretStore {
  let service: String

  /// Debug builds on a Mac can keep test data in a folder instead, so that
  /// they never touch the keychain of the person developing the app.
  static let testFolder: URL? = {
    #if DEBUG && os(macOS)
      guard let path = ProcessInfo.processInfo.environment["SERVICE_TIMER_QA_DATA"] else { return nil }
      let folder = URL(fileURLWithPath: path)
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      return folder
    #else
      return nil
    #endif
  }()

  private func query(_ name: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name]
  }
  func read(_ name: String) throws -> Data? {
    if let folder = Self.testFolder { return try? Data(contentsOf: folder.appendingPathComponent(name)) }
    var request = query(name)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = item as? Data else { throw SecretStoreError(status: status) }
    return data
  }
  func save(_ name: String, _ data: Data) throws {
    if let folder = Self.testFolder { return try data.write(to: folder.appendingPathComponent(name), options: .atomic) }
    let status = SecItemUpdate(query(name) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecSuccess { return }
    guard status == errSecItemNotFound else { throw SecretStoreError(status: status) }
    var request = query(name)
    request[kSecValueData as String] = data
    request[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let added = SecItemAdd(request as CFDictionary, nil)
    guard added == errSecSuccess else { throw SecretStoreError(status: added) }
  }
  func remove(_ name: String) throws {
    if let folder = Self.testFolder { try? FileManager.default.removeItem(at: folder.appendingPathComponent(name)); return }
    let status = SecItemDelete(query(name) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw SecretStoreError(status: status) }
  }
}
