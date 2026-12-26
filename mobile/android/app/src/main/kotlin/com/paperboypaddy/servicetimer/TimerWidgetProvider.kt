package com.paperboypaddy.servicetimer

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.SystemClock
import android.text.format.DateFormat
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import java.util.Date
import java.util.Locale

class TimerWidgetProvider : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == Intent.ACTION_LOCALE_CHANGED) refresh(context)
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) manager.updateAppWidget(id, render(context))
    }

    companion object {
        private const val STORE = "service_timer_widget"
        private const val SNAPSHOT = "snapshot"

        fun writeSnapshot(context: Context, value: String?) {
            val store = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
            val editor = store.edit()
            if (value == null) editor.remove(SNAPSHOT) else editor.putString(SNAPSHOT, value)
            check(editor.commit()) { "Widget snapshot write failed" }
            refresh(context)
        }

        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, TimerWidgetProvider::class.java))
            for (id in ids) manager.updateAppWidget(id, render(context))
        }

        private fun render(context: Context): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.service_timer_widget)
            val opening = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            views.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(context, 0, opening,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            val value = context.getSharedPreferences(STORE, Context.MODE_PRIVATE).getString(SNAPSHOT, null)
            val snapshot = try { value?.let { JSONObject(it) } } catch (_: Exception) { null }
            val strings = context.operatorContext(context.operatorLocale(snapshot))
            views.setViewVisibility(R.id.widget_countdown, View.GONE)
            views.setViewVisibility(R.id.widget_static_time, View.VISIBLE)
            views.setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime(), null, false)
            if (snapshot == null) {
                views.setTextViewText(R.id.widget_service, strings.getString(R.string.service_timer_widget_name).uppercase(Locale.ROOT))
                views.setTextViewText(R.id.widget_title, strings.getString(R.string.widget_open))
                views.setTextViewText(R.id.widget_static_time, "--:--")
                views.setTextViewText(R.id.widget_next, strings.getString(R.string.widget_enable))
                views.setTextViewText(R.id.widget_sync, strings.getString(R.string.widget_empty))
                return views
            }
            val running = snapshot.optBoolean("running")
            val deadline = snapshot.optLong("deadlineMs")
            val remaining = if (running && deadline > 0) deadline - System.currentTimeMillis() else snapshot.optLong("remainingMs")
            val warning = snapshot.optInt("warningSeconds", 60)
            val color = Color.parseColor(when {
                remaining < 0 -> "#FF919C"
                warning > 0 && remaining <= warning * 1000L -> "#FFCA77"
                running -> "#71E1C4"
                else -> "#F6F7FF"
            })
            views.setTextColor(R.id.widget_countdown, color)
            views.setTextColor(R.id.widget_static_time, color)
            views.setTextViewText(R.id.widget_service, snapshot.optString("service", strings.getString(R.string.service_timer_widget_name)))
            views.setTextViewText(R.id.widget_title, strings.timerTitle(
                snapshot.optString("title"), snapshot.optBoolean("titleLabel")
            ))
            val next = snapshot.optString("next").takeUnless { it.isEmpty() || it == "null" }
            views.setTextViewText(R.id.widget_next, if (next == null) "" else strings.getString(R.string.widget_next, next))
            val syncedAt = Date(snapshot.optLong("synchronizedAtMs"))
            val time = DateFormat.getTimeFormat(strings).format(syncedAt)
            views.setTextViewText(R.id.widget_sync, strings.getString(R.string.widget_sync, time))
            if (running && deadline > 0) {
                views.setViewVisibility(R.id.widget_static_time, View.GONE)
                views.setViewVisibility(R.id.widget_countdown, View.VISIBLE)
                views.setChronometerCountDown(R.id.widget_countdown, true)
                views.setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime() + remaining, null, true)
            } else {
                views.setTextViewText(R.id.widget_static_time, CountdownFormat.format(remaining))
            }
            return views
        }
    }
}
