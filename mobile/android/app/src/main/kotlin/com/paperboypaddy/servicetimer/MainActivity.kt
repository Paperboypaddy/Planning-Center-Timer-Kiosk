package com.paperboypaddy.servicetimer

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.WindowManager
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.util.ArrayDeque
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class MainActivity : FlutterFragmentActivity() {
    private var production: ProductionBridge? = null
    private var bluetooth: BluetoothBridge? = null
    private val handler = Handler(Looper.getMainLooper())
    private var events: EventChannel.EventSink? = null
    private var discovery: NsdManager.DiscoveryListener? = null
    private var pending = ArrayDeque<NsdServiceInfo>()
    private var resolution: NsdManager.ResolveListener? = null
    private var resolutionTimeout: Runnable? = null
    private var generation = 0
    private val nsd by lazy { getSystemService(Context.NSD_SERVICE) as NsdManager }
    private val preferences by lazy { getSharedPreferences("secure_kiosks", Context.MODE_PRIVATE) }
    private val alias = "service_timer_sessions_v1"
    private val accountAlias = "service_timer_account_v1"

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        production?.dispose()
        production = ProductionBridge(this, messenger)
        bluetooth?.dispose()
        bluetooth = BluetoothBridge(this, messenger)
        EventChannel(messenger, "servicetimer/discovery").setStreamHandler(object : EventChannel.StreamHandler {
            override fun onListen(arguments: Any?, sink: EventChannel.EventSink) { events = sink }
            override fun onCancel(arguments: Any?) { events = null; stopDiscovery() }
        })
        MethodChannel(messenger, "servicetimer/operator").setMethodCallHandler { call, result ->
            try {
                val settings = getSharedPreferences("operator_settings", Context.MODE_PRIVATE)
                when (call.method) {
                    "loadPreferences" -> result.success(settings.getString("preferences", null))
                    "savePreferences" -> {
                        val previousLocale = operatorLocale()
                        check(settings.edit().putString("preferences", call.arguments as String).commit())
                        if (previousLocale != operatorLocale()) {
                            runCatching { production?.refreshLanguage() }
                        }
                        result.success(null)
                    }
                    "writeWidget" -> {
                        TimerWidgetProvider.writeSnapshot(this, call.arguments as? String)
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            } catch (error: Exception) { result.error("operator", operatorContext().getString(R.string.settings_failed), null) }
        }
        MethodChannel(messenger, "servicetimer/device").setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "startDiscovery" -> { startDiscovery(); result.success(null) }
                    "stopDiscovery" -> { stopDiscovery(); result.success(null) }
                    "keepAwake" -> {
                        if (call.arguments == true) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        result.success(null)
                    }
                    "load" -> result.success(load())
                    "save" -> { save(call.arguments as String); result.success(null) }
                    "loadAccount" -> result.success(preferences.getString("account", null)?.let { decrypt(it, accountAlias) })
                    "saveAccount" -> {
                        check(preferences.edit().putString("account", encrypt(call.arguments as String, accountAlias)).commit()) { operatorContext().getString(R.string.write_failed) }
                        result.success(null)
                    }
                    "recover" -> { recover(call.arguments as String); result.success(null) }
                    else -> result.notImplemented()
                }
            } catch (error: Exception) { result.error("device", error.message, null) }
        }
    }

    private fun activeAlias(): String = preferences.getString("keyAlias", alias) ?: alias

    private fun key(keyAlias: String, create: Boolean = true): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(keyAlias, null) as? SecretKey)?.let { return it }
        check(create) { operatorContext().getString(R.string.key_unavailable) }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return generator.generateKey()
    }

    private fun encrypt(value: String, keyAlias: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(keyAlias))
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }

    private fun decrypt(value: String, keyAlias: String): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(keyAlias, false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return cipher.doFinal(bytes.copyOfRange(12, bytes.size)).toString(Charsets.UTF_8)
    }

    private fun save(value: String) {
        val keyAlias = activeAlias()
        val encoded = encrypt(value, keyAlias)
        check(preferences.edit().putString("data", encoded).putString("keyAlias", keyAlias).commit()) { operatorContext().getString(R.string.write_failed) }
    }

    private fun recover(value: String) {
        val oldAlias = activeAlias()
        val previous = preferences.getString("data", null)
        val newAlias = "$alias-recovery-${UUID.randomUUID()}"
        val encoded = encrypt(value, newAlias)
        val editor = preferences.edit().putString("data", encoded).putString("keyAlias", newAlias)
        if (previous != null) {
            // Keep a ciphertext-only backup and the associated Keystore alias.
            editor.putString("unreadable_backup", previous).putString("unreadable_backup_alias", oldAlias)
        }
        check(editor.commit()) { operatorContext().getString(R.string.recovery_failed) }
        val legacy = getSharedPreferences("session", Context.MODE_PRIVATE)
        if (legacy.all.isNotEmpty()) check(legacy.edit().clear().commit()) { operatorContext().getString(R.string.cleanup_failed) }
    }

    private fun load(): String? {
        val legacy = getSharedPreferences("session", Context.MODE_PRIVATE)
        val decrypted = preferences.getString("data", null)?.let { decrypt(it, activeAlias()) }
        val oldPreferences = legacy.all
        if (oldPreferences.isEmpty()) return decrypted
        // The Java preview keys pairings by the same SHA-256 certificate ID.
        // Preserve an existing encrypted entry when the ID already exists.
        val records = JSONArray(decrypted ?: "[]")
        val known = (0 until records.length()).map { records.getJSONObject(it).getString("id") }.toMutableSet()
        for ((pref, value) in oldPreferences) {
            if (!pref.startsWith("paired:") || value !is String) continue
            val id = pref.substring(7)
            if (!known.add(id)) continue
            val address = legacy.getString("url:$id", null) ?: continue
            val cookie = legacy.getString(id, null)
            records.put(JSONObject().put("id", id).put("name", value).put("address", address)
                .put("cookie", cookie ?: JSONObject.NULL))
        }
        val migrated = records.toString()
        save(migrated)
        // Remove plaintext legacy sessions only after the merged encrypted store was saved.
        check(legacy.edit().clear().commit()) { operatorContext().getString(R.string.cleanup_failed) }
        return migrated
    }


    private fun emitError(message: String) { events?.success(mapOf("error" to message)) }

    private fun startDiscovery() {
        stopDiscovery()
        val stamp = ++generation
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(type: String) {}
            override fun onDiscoveryStopped(type: String) {}
            override fun onServiceLost(service: NsdServiceInfo) {}
            override fun onStartDiscoveryFailed(type: String, error: Int) {
                handler.post {
                    if (stamp == generation) {
                        emitError(operatorContext().getString(R.string.discovery_failed, error))
                        stopDiscovery()
                    }
                }
            }
            override fun onStopDiscoveryFailed(type: String, error: Int) {}
            override fun onServiceFound(service: NsdServiceInfo) {
                handler.post { if (stamp == generation && pending.size < 64 && pending.none { it.serviceName == service.serviceName }) { pending.add(service); resolveNext(stamp) } }
            }
        }
        discovery = listener
        nsd.discoverServices("_servicetimer._tcp.", NsdManager.PROTOCOL_DNS_SD, listener)
    }

    @Suppress("DEPRECATION")
    private fun resolveNext(stamp: Int) {
        if (stamp != generation || resolution != null || pending.isEmpty()) return
        val listener = object : NsdManager.ResolveListener {
            override fun onResolveFailed(service: NsdServiceInfo, error: Int) { handler.post { complete(this) } }
            override fun onServiceResolved(service: NsdServiceInfo) {
                handler.post {
                    if (stamp == generation && resolution === this) {
                        val addresses = if (Build.VERSION.SDK_INT >= 34) service.hostAddresses else listOfNotNull(service.host)
                        for (address in addresses.sortedBy { if (it.hostAddress?.contains(":") == true) 1 else 0 }.take(4)) {
                            val hostAddress = address.hostAddress ?: continue
                            val host = if (hostAddress.contains(":")) "[${hostAddress.replace("%", "%25")}]" else hostAddress
                            events?.success(mapOf("name" to service.serviceName, "address" to "https://$host:${service.port}"))
                        }
                    }
                    complete(this)
                }
            }
        }
        resolution = listener
        val watchdog = Runnable {
            if (resolution === listener) {
                cancelResolution()
                resolveNext(generation)
            }
        }
        resolutionTimeout = watchdog
        handler.postDelayed(watchdog, 5000)
        try {
            nsd.resolveService(pending.removeFirst(), listener)
        } catch (_: IllegalArgumentException) { complete(listener) }
    }

    private fun complete(listener: NsdManager.ResolveListener) {
        if (resolution !== listener) return
        resolutionTimeout?.let { handler.removeCallbacks(it) }
        resolutionTimeout = null
        resolution = null
        resolveNext(generation)
    }

    @Suppress("DEPRECATION")
    private fun cancelResolution() {
        val listener = resolution
        resolution = null
        resolutionTimeout?.let { handler.removeCallbacks(it) }
        resolutionTimeout = null
        if (listener != null && Build.VERSION.SDK_INT >= 34) {
            try { nsd.stopServiceResolution(listener) } catch (_: IllegalArgumentException) {}
        }
    }

    private fun stopDiscovery() {
        generation++
        pending.clear()
        cancelResolution()
        discovery?.let { try { nsd.stopServiceDiscovery(it) } catch (_: IllegalArgumentException) {} }
        discovery = null
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        production?.permissionResult(requestCode)
        bluetooth?.permissionResult(requestCode)
    }

    override fun onDestroy() { production?.dispose(); production = null; bluetooth?.dispose(); bluetooth = null; stopDiscovery(); events = null; super.onDestroy() }
}
