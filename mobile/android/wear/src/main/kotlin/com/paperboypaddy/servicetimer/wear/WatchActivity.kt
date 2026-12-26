package com.paperboypaddy.servicetimer.wear

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.paperboypaddy.servicetimer.CountdownFormat
import org.json.JSONObject
import java.util.Locale

class WatchActivity : Activity(), DataClient.OnDataChangedListener, MessageClient.OnMessageReceivedListener {
    private val handler = Handler(Looper.getMainLooper())
    private var snapshot: JSONObject? = null
    private var node: String? = null
    private val commands = WatchCommands()
    private var updates = 0L
    private var listening = false
    private var status = R.string.open_phone
    private lateinit var header: TextView
    private lateinit var item: TextView
    private lateinit var clock: TextView
    private lateinit var next: TextView
    private lateinit var detail: TextView
    private lateinit var play: Button
    private lateinit var previous: Button
    private lateinit var forward: Button
    private lateinit var navigation: LinearLayout
    private val refresh = object: Runnable { override fun run() { render(); handler.postDelayed(this,500) } }
    private val paper = Color.rgb(246,247,255)
    private val accent = Color.rgb(171,180,255)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setPadding(dp(22),dp(16),dp(22),dp(30)); setBackgroundColor(Color.rgb(12,14,23)) }
        fun label(size: Float, color: Int = paper) = TextView(this).apply { textSize=size; setTextColor(color); gravity=Gravity.CENTER; maxLines=2; content.addView(this,LinearLayout.LayoutParams(-1,-2)) }
        header=label(13f,accent); item=label(15f)
        clock = label(38f).apply {
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            maxLines = 1
            setAutoSizeTextTypeUniformWithConfiguration(12, 38, 1, TypedValue.COMPLEX_UNIT_SP)
        }
        next=label(12f); detail=label(11f,Color.rgb(165,172,198))
        val row = LinearLayout(this).apply { orientation=LinearLayout.HORIZONTAL; gravity=Gravity.CENTER }
        navigation = row
        fun control(label: Int, action: String, parent: LinearLayout): Button = Button(this).apply {
            setText(label); textSize=12f; isAllCaps=false; setTextColor(paper); minHeight=dp(42); minimumHeight=dp(42); minimumWidth=dp(46)
            // Let translated navigation labels fit side by side on a round watch.
            maxLines = 1
            setPadding(dp(2), 0, dp(2), 0)
            setAutoSizeTextTypeUniformWithConfiguration(8, 12, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
            background=GradientDrawable().apply { cornerRadius=dp(18).toFloat(); setColor(Color.rgb(40,46,68)) }
            setOnClickListener { send(if (action=="play") if (snapshot?.optBoolean("running")==true) "pause" else "start" else action) }
            parent.addView(this,LinearLayout.LayoutParams(if (parent===row) 0 else -1,dp(42),if(parent===row) 1f else 0f).apply{setMargins(dp(2),dp(3),dp(2),dp(3))})
        }
        play=control(R.string.start,"play",content); previous=control(R.string.back,"previous",row); forward=control(R.string.next,"next",row); content.addView(row,LinearLayout.LayoutParams(-1,-2))
        setContentView(ScrollView(this).apply { isFillViewport=true; setBackgroundColor(Color.rgb(12,14,23)); addView(content) })
        render()
    }
    override fun onStart() {
        super.onStart()
        listening = true
        val version = ++updates
        Wearable.getDataClient(this).addListener(this)
        Wearable.getMessageClient(this).addListener(this)
        Wearable.getDataClient(this).dataItems.addOnSuccessListener { items ->
            try {
                // A live update can arrive before this cached read completes.
                if (version == updates) for (item in items) {
                    if (item.uri.path == "/servicetimer/snapshot") {
                        receive(item.uri.host, DataMapItem.fromDataItem(item).dataMap.getString("payload"))
                    }
                }
            } finally { items.release() }
        }
        handler.post(refresh)
    }

    override fun onStop() {
        listening = false
        handler.removeCallbacksAndMessages(null)
        Wearable.getDataClient(this).removeListener(this)
        Wearable.getMessageClient(this).removeListener(this)
        receive(null, null)
        super.onStop()
    }

    override fun onDataChanged(events: DataEventBuffer) {
        try {
            if (!listening) return
            for (event in events) {
                val item = event.dataItem
                if (item.uri.path != "/servicetimer/snapshot") continue
                if (event.type == DataEvent.TYPE_CHANGED) {
                    receive(item.uri.host, DataMapItem.fromDataItem(item).dataMap.getString("payload"))
                } else if (event.type == DataEvent.TYPE_DELETED && item.uri.host == node) {
                    receive(null, null)
                }
            }
        } finally { events.release() }
    }

    private fun receive(source: String?, payload: String?) {
        updates++
        node = source
        snapshot = try { payload?.takeUnless { it == "null" }?.let { JSONObject(it) } }
            catch (_: Exception) { null }
        commands.update(source, snapshot?.optString("identity"), snapshot?.optBoolean("commandIds") == true)
        if (!commands.pending()) {
            status = if (snapshot == null) R.string.open_phone else R.string.synced
        }
        render()
    }

    override fun onMessageReceived(event: MessageEvent) {
        if (event.path != "/servicetimer/reply") return
        val reply = try { JSONObject(String(event.data, Charsets.UTF_8)) } catch (_: Exception) { return }
        finishCommand(event.sourceNodeId, reply.optString("commandId"),
            if (reply.optBoolean("ok")) R.string.confirmed else R.string.refresh)
    }

    private fun finishCommand(phone: String, id: String, text: Int) {
        if (!commands.finish(phone, id)) return
        status = text
        render()
    }

    private fun enabled(): Boolean {
        val value = snapshot ?: return false
        return commands.enabled(value.optBoolean("controlsEnabled"), value.optBoolean("held"),
            value.optLong("synchronizedAtMs"), System.currentTimeMillis())
    }

    private fun send(action: String) {
        val value = snapshot ?: return
        val phone = node ?: return
        if (!enabled()) return
        val id = commands.begin()
        status = R.string.sending
        render()
        val payload = JSONObject().put("identity", value.optString("identity"))
            .put("revision", value.optString("revision")).put("index", value.optInt("index"))
            .put("action", action).put("commandId", id)
        Wearable.getMessageClient(this).sendMessage(phone, "/servicetimer/command",
            payload.toString().toByteArray()).addOnFailureListener {
                finishCommand(phone, id, R.string.unavailable)
            }
        handler.postDelayed({ finishCommand(phone, id, R.string.refresh) }, 5000)
    }

    // Phone snapshots use the English timing labels regardless of watch language.
    private fun modeLabel(mode: String): String = when (mode) {
        "Automatic schedule" -> getString(R.string.mode_automatic)
        "End item on time" -> getString(R.string.mode_on_time)
        "Full item length" -> getString(R.string.mode_full)
        else -> mode
    }

    private fun render() {
        val value = snapshot
        header.text = value?.optString("kioskName") ?: getString(R.string.app_name).uppercase(Locale.ROOT)
        item.text = value?.let {
            val mode = modeLabel(it.optString("timingMode")).takeIf { text -> text.isNotBlank() }
            val title = it.optString("title")
            val label = if (!it.optBoolean("titleLabel")) title else when (title) {
                "Pre-service starts in" -> getString(R.string.timer_pre)
                "Service starts in" -> getString(R.string.timer_start)
                "Service complete" -> getString(R.string.timer_complete)
                "Untitled item" -> getString(R.string.timer_untitled)
                else -> title
            }
            listOfNotNull(label, mode).joinToString("\n")
        } ?: getString(R.string.empty)
        val running = value?.optBoolean("running") == true
        val held = value?.optBoolean("held") == true
        val remaining = if (running) value.optLong("deadlineMs") - System.currentTimeMillis()
            else value?.optLong("remainingMs") ?: 0L
        clock.text = if (value == null) "--:--" else CountdownFormat.format(remaining)
        clock.setTextColor(if(held||remaining<0)Color.rgb(255,145,156)else if(value!=null&&remaining<=value.optInt("warningSeconds",60)*1000L)Color.rgb(255,202,119)else paper)
        next.text = value?.optString("next")?.takeUnless { it.isEmpty() || it == "null" }
            ?.let { getString(R.string.up_next, it) } ?: ""
        play.visibility = if (value == null) View.GONE else View.VISIBLE
        navigation.visibility = play.visibility
        play.setText(if (running) R.string.pause else R.string.start)
        val controls = enabled()
        play.isEnabled = controls
        previous.isEnabled = controls && (value?.optInt("index", 0) ?: 0) > 0
        forward.isEnabled = controls && value != null && value.optInt("index") + 1 < value.optInt("itemCount")
        detail.setText(when {
            value == null -> status
            held -> R.string.hold
            !WatchCommands.fresh(value.optLong("synchronizedAtMs"), System.currentTimeMillis()) -> R.string.stale
            !value.optBoolean("controlsEnabled") -> R.string.controls_disabled
            else -> status
        })
    }
    private fun dp(value:Int):Int=(value*resources.displayMetrics.density).toInt()
}
