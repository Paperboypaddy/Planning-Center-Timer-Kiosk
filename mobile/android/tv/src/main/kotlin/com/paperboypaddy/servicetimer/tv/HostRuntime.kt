package com.paperboypaddy.servicetimer.tv

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.define
import com.dokar.quickjs.binding.function
import fi.iki.elonen.NanoHTTPD
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeoutException

/** One runtime per TV process, independent of its display activity. */
object HostRuntime {
    private const val CONNECTIONS = 64
    private val worker = Executors.newSingleThreadExecutor()
    private var js: QuickJs? = null
    private var server: NanoHTTPD? = null
    private val advertisement = HostAdvertisement<NsdManager.RegistrationListener>()
    @Volatile private var ready = false
    @Volatile private var port = 0

    private suspend fun setLanguage(engine: QuickJs, app: Context) {
        val language = JSONObject.quote(app.getString(R.string.display_language))
        engine.evaluate<Any?>("globalThis.TVNativeLanguage = $language")
    }

    // The foreground host outlives the display activity on a language change.
    @JvmStatic fun updateLanguage(context: Context) {
        val app = context.applicationContext
        worker.execute {
            val engine = js ?: return@execute
            runBlocking { setLanguage(engine, app) }
        }
    }

    @JvmStatic fun start(context: Context, qaPco: Boolean) {
        val app = context.applicationContext
        worker.execute {
            if (ready) return@execute
            try {
                val platform = HostPlatform(app, qaPco)
                val engine = QuickJs.create(Dispatchers.Default)
                engine.define("TVNative") {
                    function("call") { args -> platform.call(args[0] as String, args[1] as String) }
                }
                runBlocking {
                    setLanguage(engine, app)
                    engine.evaluate<Any?>(app.assets.open("service-timer-host.js").bufferedReader().use { it.readText() })
                }
                js = engine
                val http = object : NanoHTTPD(0) {
                    override fun serve(session: IHTTPSession): Response {
                        return try {
                            val method = session.method.name
                            val body: Any = if (method == "POST") {
                                val length = session.headers["content-length"]?.toIntOrNull() ?: -1
                                require(length in 0..65536)
                                val bytes = ByteArray(length)
                                var read = 0
                                while (read < length) {
                                    val count = session.inputStream.read(bytes, read, length - read)
                                    require(count > 0); read += count
                                }
                                // The parser has no depth limit of its own.
                                try { JSONObject(String(bytes, Charsets.UTF_8)) }
                                catch (error: StackOverflowError) { throw IllegalArgumentException("Nested too deeply") }
                            } else JSONObject.NULL
                            val request = JSONObject().put("method", method).put("path", session.uri)
                                .put("headers", JSONObject(session.headers)).put("body", body)
                                .put("peer", session.remoteIpAddress).put("query", JSONObject(session.parms))
                            val result = evaluate("serviceTimerDispatch", request.toString())
                            val response = newFixedLengthResponse(Response.Status.lookup(result.getInt("status")) ?: Response.Status.INTERNAL_ERROR,
                                "application/json", result.getJSONObject("body").toString())
                            val headers = result.getJSONObject("headers")
                            for (name in headers.keys()) response.addHeader(name, headers.getString(name))
                            response
                        } catch (error: TimeoutException) {
                            newFixedLengthResponse(Response.Status.SERVICE_UNAVAILABLE, "application/json",
                                "{\"error\":\"TV kiosk is busy. Refresh before trying again.\"}")
                        } catch (error: Exception) {
                            android.util.Log.w("ServiceTimerHost", "Request processing failed: ${error.javaClass.simpleName}")
                            newFixedLengthResponse(Response.Status.BAD_REQUEST, "application/json", "{\"error\":\"TV request could not be completed.\"}")
                        }
                    }
                }
                http.setAsyncRunner(object : NanoHTTPD.DefaultAsyncRunner() {
                    // Every connection has a thread, so there must be an end to them.
                    override fun exec(client: NanoHTTPD.ClientHandler) {
                        if (getRunning().size >= CONNECTIONS) client.close() else super.exec(client)
                    }
                })
                val tls = platform.tls()
                http.makeSecure(tls.serverSocketFactory, HostProtocols.select(tls.supportedSSLParameters.protocols))
                val secure = http.serverSocketFactory
                http.setServerSocketFactory { HostSockets(secure.create()) }
                http.start(15000, false)
                server = http
                port = http.listeningPort
                ready = true
                android.util.Log.i("ServiceTimerHost", "Local TLS listener ready on port $port")
                advertise(app)
            } catch (error: Exception) {
                android.util.Log.e("ServiceTimerHost", "Host initialization failed: ${error.javaClass.simpleName}")
                ready = false
                server?.stop(); server = null
                js?.close(); js = null
            }
        }
    }
    private fun advertise(app: Context) {
        advertisement.ensure {
            val nsd = app.getSystemService(NsdManager::class.java) ?: return@ensure null
            val listener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(info: NsdServiceInfo) {}
                override fun onRegistrationFailed(info: NsdServiceInfo, error: Int) {
                    worker.execute { advertisement.ended(this) }
                }
                override fun onServiceUnregistered(info: NsdServiceInfo) {
                    worker.execute { advertisement.ended(this) }
                }
                override fun onUnregistrationFailed(info: NsdServiceInfo, error: Int) {}
            }
            val info = NsdServiceInfo().apply {
                serviceName = "Service Timer TV"
                serviceType = "_servicetimer._tcp."
                port = this@HostRuntime.port
            }
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
            listener
        }
    }
    private fun evaluate(function: String, raw: String): JSONObject {
        check(ready)
        return HostRequest.run(worker, 5000) {
            val engine = checkNotNull(js)
            val value = runBlocking { engine.evaluate<String>("await $function(${JSONObject.quote(raw)})") }
            JSONObject(value)
        }
    }
    @JvmStatic fun display(): JSONObject {
        val addresses = JSONArray(HostAddresses.current(port))
        return evaluate("serviceTimerDisplay", addresses.toString())
    }
    @JvmStatic fun refresh(context: Context) {
        if (!ready) return
        val app = context.applicationContext
        worker.execute {
            if (!ready) return@execute
            advertise(app)
            try { runBlocking { js?.evaluate<Any?>("serviceTimerRefresh()") } } catch (_: Exception) { }
        }
    }
    @JvmStatic fun stop(context: Context) {
        val app = context.applicationContext
        worker.execute {
            ready = false
            advertisement.stop { app.getSystemService(NsdManager::class.java)?.unregisterService(it) }
            server?.stop(); server = null
            js?.close(); js = null
        }
    }
}
