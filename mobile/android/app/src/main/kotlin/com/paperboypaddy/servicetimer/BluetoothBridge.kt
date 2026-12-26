package com.paperboypaddy.servicetimer

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel
import java.util.UUID

private const val PERMISSION_REQUEST = 4902
private val SERVICE: UUID = UUID.fromString("7b1e0001-5c1d-4e0b-9d0e-6b5f2f3a7c10")
private val TO_KIOSK: UUID = UUID.fromString("7b1e0002-5c1d-4e0b-9d0e-6b5f2f3a7c10")
private val TO_PHONE: UUID = UUID.fromString("7b1e0003-5c1d-4e0b-9d0e-6b5f2f3a7c10")
private val NOTIFICATIONS: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

/**
 * Finds a Service Timer kiosk nearby and carries bytes to it. The TLS connection inside
 * decides whether it is the right kiosk. The contract is docs/NETWORK-SETUP.md.
 */
@SuppressLint("MissingPermission") // ready() checks before every use, and guarded() covers a later refusal.
class BluetoothBridge(private val activity: Activity, messenger: BinaryMessenger) {
    private class Problem(val code: String) : Exception()

    private val channel = MethodChannel(messenger, "servicetimer/bluetooth")
    private val events = EventChannel(messenger, "servicetimer/bluetooth-events")
    private val handler = Handler(Looper.getMainLooper())
    private val adapter = activity.getSystemService(BluetoothManager::class.java)?.adapter
    private val names = mutableMapOf<String, String>()
    private var sink: EventChannel.EventSink? = null
    private var scan: ScanCallback? = null
    private var gatt: BluetoothGatt? = null
    private var limit = 20
    private var pendingPermission: MethodChannel.Result? = null
    private val connecting = BluetoothConnect<MethodChannel.Result>()
    private val writing = BluetoothWrites<MethodChannel.Result>(::lost)
    private val timeout = Runnable { lost() }

    // From Android 12 the search never tells where the phone is. Before that Android itself asks for the location.
    private val permissions = if (Build.VERSION.SDK_INT >= 31) arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        else arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
    private fun allowed() = permissions.all { activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    init {
        events.setStreamHandler(object : EventChannel.StreamHandler {
            override fun onListen(arguments: Any?, events: EventChannel.EventSink) { sink = events }
            override fun onCancel(arguments: Any?) { sink = null }
        })
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "startScan" -> if (adapter == null || allowed()) guarded(result) { startScan(); result.success(null) } else askFirst(result)
                "stopScan" -> { stopScan(); result.success(null) }
                "connect" -> guarded(result) { connect(call.arguments as String, result) }
                "write" -> guarded(result) { write(call.arguments as ByteArray, result) }
                "disconnect" -> { drop(); result.success(null) }
                else -> result.notImplemented()
            }
        }
    }

    private fun guarded(result: MethodChannel.Result, action: () -> Unit) {
        try { action() }
        catch (problem: Problem) { result.error(problem.code, null, null) }
        catch (_: SecurityException) { result.error("denied", null, null) }
        catch (_: Exception) { result.error("lost", null, null) }
    }

    private fun ready() {
        if (adapter == null || !activity.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) throw Problem("unsupported")
        if (!allowed()) throw Problem("denied")
        if (!adapter.isEnabled) throw Problem("off")
    }

    private fun askFirst(result: MethodChannel.Result) {
        if (pendingPermission != null) { result.error("denied", null, null); return }
        pendingPermission = result
        activity.requestPermissions(permissions, PERMISSION_REQUEST)
    }
    fun permissionResult(requestCode: Int) {
        if (requestCode != PERMISSION_REQUEST) return
        val result = pendingPermission ?: return
        pendingPermission = null
        guarded(result) { startScan(); result.success(null) }
    }

    private fun startScan() {
        ready()
        if (Build.VERSION.SDK_INT in 28..30 && !activity.getSystemService(LocationManager::class.java).isLocationEnabled) throw Problem("location")
        stopScan()
        names.clear()
        val callback = object : ScanCallback() {
            override fun onScanResult(type: Int, found: ScanResult) {
                val name = found.scanRecord?.deviceName ?: return
                handler.post {
                    if (scan === this && names.put(found.device.address, name) != name) {
                        sink?.success(mapOf("found" to found.device.address, "name" to name))
                    }
                }
            }
        }
        val scanner = adapter?.bluetoothLeScanner ?: throw Problem("off")
        scan = callback
        scanner.startScan(listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE)).build()),
            ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), callback)
    }
    private fun stopScan() {
        val callback = scan ?: return
        scan = null
        try { adapter?.bluetoothLeScanner?.stopScan(callback) } catch (_: Exception) {}
    }

    private fun connect(address: String, result: MethodChannel.Result) {
        ready()
        drop()
        gatt = connecting.start(result) {
            adapter!!.getRemoteDevice(address).connectGatt(activity, false, callback, BluetoothDevice.TRANSPORT_LE)
        }
        handler.postDelayed(timeout, 15000)
    }

    /** Android calls this from other threads. Everything moves to the main thread, in order. */
    private val callback = object : BluetoothGattCallback() {
        private fun on(source: BluetoothGatt, action: () -> Unit) {
            handler.post { if (gatt === source) try { action() } catch (_: Exception) { lost() } }
        }
        override fun onConnectionStateChange(source: BluetoothGatt, status: Int, state: Int) = on(source) {
            if (status != BluetoothGatt.GATT_SUCCESS || state != BluetoothProfile.STATE_CONNECTED) lost()
            else {
                source.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                if (!source.requestMtu(517)) lost()
            }
        }
        override fun onMtuChanged(source: BluetoothGatt, mtu: Int, status: Int) = on(source) {
            limit = if (status == BluetoothGatt.GATT_SUCCESS) minOf(mtu - 3, 512) else 20
            if (connecting.isPending() && !source.discoverServices()) lost()
        }
        override fun onServicesDiscovered(source: BluetoothGatt, status: Int) = on(source) {
            if (status != BluetoothGatt.GATT_SUCCESS) return@on lost()
            val output = source.getService(SERVICE)?.getCharacteristic(TO_PHONE)
            val switch = output?.getDescriptor(NOTIFICATIONS)
            if (switch == null || !source.setCharacteristicNotification(output, true) || !enable(source, switch)) lost()
        }
        override fun onDescriptorWrite(source: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) = on(source) {
            if (status != BluetoothGatt.GATT_SUCCESS) lost()
            else {
                handler.removeCallbacks(timeout)
                connecting.takeResult()?.success(limit)
            }
        }
        override fun onCharacteristicWrite(source: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) = on(source) {
            writing.complete(status == BluetoothGatt.GATT_SUCCESS) { it.success(null) }
        }
        override fun onCharacteristicChanged(source: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) = on(source) {
            sink?.success(mapOf("data" to value))
        }
        @Deprecated("Android 12 and older call this one")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(source: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT < 33) onCharacteristicChanged(source, characteristic, characteristic.value.copyOf())
        }
    }

    @Suppress("DEPRECATION")
    private fun enable(gatt: BluetoothGatt, switch: BluetoothGattDescriptor): Boolean {
        val value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
        if (Build.VERSION.SDK_INT >= 33) return gatt.writeDescriptor(switch, value) == BluetoothStatusCodes.SUCCESS
        switch.value = value
        return gatt.writeDescriptor(switch)
    }

    @Suppress("DEPRECATION")
    private fun write(value: ByteArray, result: MethodChannel.Result) {
        writing.start(result) {
            val current = gatt ?: return@start false
            val input = current.getService(SERVICE)?.getCharacteristic(TO_KIOSK) ?: return@start false
            val type = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
            if (Build.VERSION.SDK_INT >= 33) current.writeCharacteristic(input, value, type) == BluetoothStatusCodes.SUCCESS
            else {
                input.writeType = type
                input.value = value
                current.writeCharacteristic(input)
            }
        }
    }

    private fun lost() {
        drop()
        sink?.success(mapOf("lost" to true))
    }

    /** Ends the connection and answers whoever still waits for it. */
    private fun drop() {
        handler.removeCallbacks(timeout)
        val old = gatt
        val waiting = listOfNotNull(connecting.takeResult(), writing.take())
        gatt = null
        try { old?.disconnect() } catch (_: Exception) {}
        try { old?.close() } catch (_: Exception) {}
        waiting.forEach { it.error("lost", null, null) }
    }

    fun dispose() {
        channel.setMethodCallHandler(null)
        events.setStreamHandler(null)
        stopScan()
        drop()
        pendingPermission?.error("denied", null, null); pendingPermission = null
        sink = null
    }
}
