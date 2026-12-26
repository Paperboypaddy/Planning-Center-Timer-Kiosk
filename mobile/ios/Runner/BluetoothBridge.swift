import CoreBluetooth
import Flutter
import Foundation

/// Finds a Service Timer kiosk nearby and carries bytes to it. The TLS connection inside
/// decides whether it is the right kiosk. The contract is docs/NETWORK-SETUP.md.
final class BluetoothBridge: NSObject, FlutterStreamHandler, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let service = CBUUID(string: "7b1e0001-5c1d-4e0b-9d0e-6b5f2f3a7c10")
    private let toKiosk = CBUUID(string: "7b1e0002-5c1d-4e0b-9d0e-6b5f2f3a7c10")
    private let toPhone = CBUUID(string: "7b1e0003-5c1d-4e0b-9d0e-6b5f2f3a7c10")
    private var sink: FlutterEventSink?
    private var central: CBCentralManager?
    private var found: [String:(peripheral: CBPeripheral, name: String)] = [:]
    private var kiosk: CBPeripheral?
    private var input: CBCharacteristic?
    private var waitingForRadio: [(FlutterError?) -> Void] = []
    private var connecting: FlutterResult?
    private var writing: FlutterResult?
    private var timeout: DispatchWorkItem?

    func register(_ messenger: FlutterBinaryMessenger) {
        FlutterEventChannel(name: "servicetimer/bluetooth-events", binaryMessenger: messenger).setStreamHandler(self)
        FlutterMethodChannel(name: "servicetimer/bluetooth", binaryMessenger: messenger).setMethodCallHandler { [weak self] call, result in
            guard let self else { result(FlutterError(code: "lost", message: nil, details: nil)); return }
            switch call.method {
            case "startScan":
                self.radio { error in
                    guard error == nil else { result(error); return }
                    self.found = [:]
                    // The name arrives in a second packet, so repeated reports are needed.
                    self.central?.scanForPeripherals(withServices: [self.service], options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
                    result(nil)
                }
            case "stopScan":
                if self.central?.state == .poweredOn { self.central?.stopScan() }
                result(nil)
            case "connect":
                guard let id = call.arguments as? String else { result(self.error("lost")); return }
                self.radio { error in
                    if let error { result(error) } else { self.connect(id, result) }
                }
            case "write":
                guard let value = call.arguments as? FlutterStandardTypedData, let kiosk = self.kiosk, let input = self.input, self.writing == nil else {
                    result(self.error("lost")); return
                }
                self.writing = result
                kiosk.writeValue(value.data, for: input, type: .withResponse)
            case "disconnect": self.drop(); result(nil)
            default: result(FlutterMethodNotImplemented)
            }
        }
    }

    func onListen(withArguments arguments: Any?, eventSink events: @escaping FlutterEventSink) -> FlutterError? { sink = events; return nil }
    func onCancel(withArguments arguments: Any?) -> FlutterError? { sink = nil; return nil }

    private func error(_ code: String) -> FlutterError { FlutterError(code: code, message: nil, details: nil) }

    /// The first use creates the manager, which makes iOS ask for permission.
    private func radio(_ ready: @escaping (FlutterError?) -> Void) {
        waitingForRadio.append(ready)
        if let central { centralManagerDidUpdateState(central) }
        else { central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false]) }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let problem: FlutterError?
        switch central.state {
        case .poweredOn: problem = nil
        case .poweredOff: problem = error("off")
        case .unauthorized: problem = error("denied")
        case .unsupported: problem = error("unsupported")
        default: return
        }
        if problem != nil, kiosk != nil { lost() }
        let ready = waitingForRadio
        waitingForRadio = []
        ready.forEach { $0(problem) }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String:Any], rssi: NSNumber) {
        guard let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name else { return }
        let id = peripheral.identifier.uuidString
        guard found[id]?.name != name else { return }
        found[id] = (peripheral, name)
        sink?(["found": id, "name": name])
    }

    private func connect(_ id: String, _ result: @escaping FlutterResult) {
        drop()
        guard let central, let uuid = UUID(uuidString: id),
              let peripheral = found[id]?.peripheral ?? central.retrievePeripherals(withIdentifiers: [uuid]).first else {
            result(error("lost")); return
        }
        kiosk = peripheral
        connecting = result
        peripheral.delegate = self
        // iOS itself never gives up.
        let timeout = DispatchWorkItem { [weak self] in self?.lost() }
        self.timeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timeout)
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        if peripheral == kiosk { peripheral.discoverServices([service]) }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard peripheral == kiosk else { return }
        guard error == nil, let match = peripheral.services?.first(where: { $0.uuid == service }) else { lost(); return }
        peripheral.discoverCharacteristics([toKiosk, toPhone], for: match)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard peripheral == kiosk else { return }
        guard error == nil, let output = service.characteristics?.first(where: { $0.uuid == toPhone }),
              let input = service.characteristics?.first(where: { $0.uuid == toKiosk }) else { lost(); return }
        self.input = input
        peripheral.setNotifyValue(true, for: output)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral == kiosk else { return }
        guard error == nil, characteristic.isNotifying else { lost(); return }
        guard let connecting else { return }
        self.connecting = nil
        timeout?.cancel()
        // For writes with a response iOS reports 512 and splits them. This is the size of one packet.
        connecting(min(peripheral.maximumWriteValueLength(for: .withoutResponse), 512))
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral == kiosk, let writing else { return }
        // A missing frame breaks the byte stream. drop() also answers the pending write.
        guard error == nil else { lost(); return }
        self.writing = nil
        writing(nil)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral == kiosk else { return }
        guard error == nil, let value = characteristic.value else { lost(); return }
        sink?(["data": FlutterStandardTypedData(bytes: value)])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        if peripheral == kiosk { lost() }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        if peripheral == kiosk { lost() }
    }

    private func lost() {
        drop()
        sink?(["lost": true])
    }

    /// Ends the connection and answers whoever still waits for it.
    private func drop() {
        timeout?.cancel()
        let peripheral = kiosk, waiting = [connecting, writing]
        kiosk = nil; input = nil; connecting = nil; writing = nil
        if let peripheral, central?.state == .poweredOn { central?.cancelPeripheralConnection(peripheral) }
        waiting.forEach { $0?(error("lost")) }
    }
}
