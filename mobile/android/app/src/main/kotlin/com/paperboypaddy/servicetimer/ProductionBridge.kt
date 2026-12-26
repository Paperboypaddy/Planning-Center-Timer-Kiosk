package com.paperboypaddy.servicetimer

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.format.DateFormat
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import org.json.JSONObject
import java.util.Date

private const val COUNTDOWN_CHANNEL = "service_timer_countdown"
private const val REMINDER_CHANNEL = "service_timer_reminders"
private const val COUNTDOWN_ID = 7021
private const val SNAPSHOT_PATH = "/servicetimer/snapshot"
private const val COMMAND_PATH = "/servicetimer/command"
private const val REPLY_PATH = "/servicetimer/reply"

private fun notificationManager(context: Context): NotificationManager = context.getSystemService(NotificationManager::class.java)
private fun notificationsAllowed(context: Context): Boolean = notificationManager(context).areNotificationsEnabled() &&
    (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
private fun channels(context: Context) {
    val manager = notificationManager(context)
    manager.createNotificationChannel(NotificationChannel(COUNTDOWN_CHANNEL, context.getString(R.string.countdown_channel), NotificationManager.IMPORTANCE_LOW))
    manager.createNotificationChannel(NotificationChannel(REMINDER_CHANNEL, context.getString(R.string.reminder_channel), NotificationManager.IMPORTANCE_DEFAULT))
}
private fun openApp(context: Context): PendingIntent = PendingIntent.getActivity(context, 0,
    Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

class ProductionBridge(private val activity: Activity, messenger: BinaryMessenger) : MessageClient.OnMessageReceivedListener {
    private val channel = MethodChannel(messenger, "servicetimer/production")
    private val handler = Handler(Looper.getMainLooper())
    private var pendingPermission: MethodChannel.Result? = null
    private var listening = false

    init {
        channels(activity.operatorContext())
        channel.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "notificationsAvailable" -> result.success(notificationsAllowed(activity))
                    "requestNotifications", "requestLiveActivity" -> requestNotifications(result)
                    "scheduleReminder" -> { scheduleReminder(call.arguments as Map<*, *>); result.success(null) }
                    "cancelReminder" -> { cancelReminder(call.arguments as String); result.success(null) }
                    "updateLiveActivity" -> { updateCountdown(call.arguments as? Map<*, *>); result.success(null) }
                    "updateCompanion" -> { updateCompanion(call.arguments as? Map<*, *>); result.success(null) }
                    "shareDiagnostics" -> {
                        val share = Intent(Intent.ACTION_SEND).setType("application/json").putExtra(Intent.EXTRA_TEXT, call.arguments as String)
                        activity.startActivity(Intent.createChooser(share, activity.operatorContext().getString(R.string.share_report))); result.success(null)
                    }
                    else -> result.notImplemented()
                }
            } catch (e: Exception) { result.error("production", activity.operatorContext().getString(R.string.action_failed), null) }
        }
        try { Wearable.getMessageClient(activity).addListener(this); listening = true } catch (_: Exception) {}
    }

    fun refreshLanguage() {
        channels(activity.operatorContext())
        TimerWidgetProvider.refresh(activity)
    }

    private fun requestNotifications(result: MethodChannel.Result) {
        if (notificationsAllowed(activity)) { result.success(true); return }
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            if (pendingPermission != null) { result.success(false); return }
            pendingPermission = result
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4901)
        } else { result.success(false) }
    }
    fun permissionResult(requestCode: Int) {
        if (requestCode != 4901) return
        pendingPermission?.success(notificationsAllowed(activity)); pendingPermission = null
    }

    private fun scheduleReminder(data: Map<*, *>) {
        check(notificationsAllowed(activity)) { "Notifications unavailable" }
        val id = data["id"] as String
        val whenMs = (data["fireAtMs"] as Number).toLong()
        require(whenMs > System.currentTimeMillis())
        val title = (data["title"] as String).take(160)
        armReminder(activity, id, whenMs)
        reminderStore(activity).edit().putString(id, JSONObject().put("title", title).put("fireAtMs", whenMs).toString()).apply()
    }
    private fun cancelReminder(id: String) {
        val pending = PendingIntent.getBroadcast(activity, 0, reminderIntent(activity, id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE)
        if (pending != null) {
            activity.getSystemService(AlarmManager::class.java).cancel(pending)
            pending.cancel()
        }
        reminderStore(activity).edit().remove(id).apply()
        notificationManager(activity).cancel(id, 0)
    }

    private fun updateCountdown(data: Map<*, *>?) {
        val manager = notificationManager(activity)
        if (data == null || !notificationsAllowed(activity)) { manager.cancel(COUNTDOWN_ID); return }
        val running = data["running"] == true
        val held = data["held"] == true
        val strings = activity.operatorContext()
        val item = strings.timerTitle(
            data["title"]?.toString() ?: strings.getString(R.string.app_name), data["titleLabel"] == true
        )
        val title = if (held) strings.getString(R.string.hold_title, item) else item
        val remaining = (data["remainingMs"] as? Number)?.toLong() ?: 0L
        val deadline = (data["deadlineMs"] as? Number)?.toLong()
        val synced = (data["synchronizedAtMs"] as? Number)?.toLong() ?: System.currentTimeMillis()
        val sync = DateFormat.getTimeFormat(strings).format(Date(synced))
        val next = data["next"] as? String
        val cue = data["cue"] as? String
        val body = listOfNotNull(
            if (!running) CountdownFormat.format(remaining) else null,
            cue ?: next?.let { strings.getString(R.string.countdown_next, it) },
            strings.getString(R.string.countdown_sync, sync)
        ).joinToString(" · ")
        val builder = Notification.Builder(activity, COUNTDOWN_CHANNEL).setSmallIcon(R.drawable.ic_service_notification)
            .setContentTitle(title).setContentText(body).setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(openApp(activity)).setOnlyAlertOnce(true).setOngoing(true).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setShowWhen(running && deadline != null)
        if (running && deadline != null) builder.setWhen(deadline).setUsesChronometer(true).setChronometerCountDown(true)
        manager.notify(COUNTDOWN_ID, builder.build())
    }

    private fun updateCompanion(data: Map<*, *>?) {
        val payload = data?.let { JSONObject(it).put("commandIds", true).toString() } ?: "null"
        val request = PutDataMapRequest.create(SNAPSHOT_PATH).apply {
            dataMap.putString("payload", payload)
            dataMap.putLong("updatedAt", System.currentTimeMillis())
        }.asPutDataRequest().setUrgent()
        Wearable.getDataClient(activity).putDataItem(request)
    }
    override fun onMessageReceived(event: MessageEvent) {
        if (event.path != COMMAND_PATH || event.data.size > 2048) return
        val parsed = try { JSONObject(String(event.data, Charsets.UTF_8)) } catch (_: Exception) { return }
        val id = parsed.optString("commandId")
        val node = event.sourceNodeId
        val data = try {
            mapOf("identity" to parsed.getString("identity"), "revision" to parsed.getString("revision"),
                "index" to parsed.getInt("index"), "action" to parsed.getString("action"))
        } catch (_: Exception) { return }
        handler.post {
            channel.invokeMethod("companionCommand", data, object : MethodChannel.Result {
                override fun success(result: Any?) = reply(node, id, result as? Map<*, *> ?: mapOf("ok" to false))
                private fun unavailable() = reply(node, id, mapOf(
                    "ok" to false, "message" to activity.operatorContext().getString(R.string.open_on_phone)
                ))
                override fun error(code: String, message: String?, details: Any?) = unavailable()
                override fun notImplemented() = unavailable()
            })
        }
    }
    private fun reply(node: String, id: String, value: Map<*, *>) {
        val payload = JSONObject(value)
        if (id.isNotEmpty()) payload.put("commandId", id)
        Wearable.getMessageClient(activity).sendMessage(node, REPLY_PATH, payload.toString().toByteArray(Charsets.UTF_8))
    }
    fun dispose() {
        channel.setMethodCallHandler(null)
        if (listening) Wearable.getMessageClient(activity).removeListener(this)
        pendingPermission?.success(false); pendingPermission = null
    }
}

private fun reminderStore(context: Context) = context.getSharedPreferences("service_timer_scheduled_reminders", Context.MODE_PRIVATE)
private fun reminderIntent(context: Context, id: String) = Intent(context, ServiceReminderReceiver::class.java)
    .setAction("com.paperboypaddy.servicetimer.REMINDER")
    .setData(Uri.parse("servicetimer://reminder/${Uri.encode(id)}"))

private fun savedReminder(value: Any?): ReminderAlarm? = try {
    val data = JSONObject(value as String)
    ReminderAlarm(data.getLong("fireAtMs"), data.getString("title"))
} catch (_: Exception) { null }

private fun armReminder(context: Context, id: String, whenMs: Long) {
    val intent = reminderIntent(context, id).putExtra("id", id)
    val pending = PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    // Inexact but wakeup-capable: no exact-alarm special access is required.
    context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, whenMs, pending)
}

class ServiceReminderBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val store = reminderStore(context)
        for ((id, value) in store.all) {
            ReminderAlarm.restore(savedReminder(value), System.currentTimeMillis(),
                { store.edit().remove(id).apply() }, { whenMs -> armReminder(context, id, whenMs) })
        }
    }
}

class ServiceReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: return
        val store = reminderStore(context)
        val title = ReminderAlarm.takeDue(savedReminder(store.all[id]), System.currentTimeMillis()) {
            store.edit().remove(id).apply()
        } ?: return
        if (!notificationsAllowed(context)) return
        val strings = context.operatorContext()
        channels(strings)
        val notification = Notification.Builder(context, REMINDER_CHANNEL)
            .setSmallIcon(R.drawable.ic_service_notification).setContentTitle(strings.getString(R.string.upcoming_service))
            .setContentText(title).setContentIntent(openApp(context)).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build()
        notificationManager(context).notify(id,0,notification)
    }
}
