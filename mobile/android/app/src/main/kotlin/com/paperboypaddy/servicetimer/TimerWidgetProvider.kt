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
import kotlin.math.abs

class TimerWidgetProvider : AppWidgetProvider() {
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
            val korean = (snapshot?.optString("locale")?.takeUnless { it.isEmpty() || it == "null" }
                ?: Locale.getDefault().language).startsWith("ko")
            fun translated(en: String, ko: String) = if (korean) ko else en
            views.setViewVisibility(R.id.widget_countdown, View.GONE)
            views.setViewVisibility(R.id.widget_static_time, View.VISIBLE)
            views.setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime(), null, false)
            if (snapshot == null) {
                views.setTextViewText(R.id.widget_service, translated("SERVICE TIMER", "서비스 타이머"))
                views.setTextViewText(R.id.widget_title, translated("Open Service Timer", "서비스 타이머 열기"))
                views.setTextViewText(R.id.widget_static_time, "--:--")
                views.setTextViewText(R.id.widget_next, translated("Enable home-screen widgets in settings", "설정에서 위젯을 활성화하세요"))
                views.setTextViewText(R.id.widget_sync, translated("No shared countdown", "공유된 카운트다운 없음"))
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
            views.setTextViewText(R.id.widget_service, snapshot.optString("service", "Service Timer"))
            views.setTextViewText(R.id.widget_title, snapshot.optString("title"))
            val next = snapshot.optString("next").takeUnless { it.isEmpty() || it == "null" }
            views.setTextViewText(R.id.widget_next, if (next == null) "" else translated("Up next: ", "다음: ") + next)
            val syncedAt = Date(snapshot.optLong("synchronizedAtMs"))
            views.setTextViewText(R.id.widget_sync, translated("Last synced ", "마지막 동기화 ") + DateFormat.getTimeFormat(context).format(syncedAt) + translated(" · Tap to refresh", " · 탭하여 새로고침"))
            if (running && deadline > 0) {
                views.setViewVisibility(R.id.widget_static_time, View.GONE)
                views.setViewVisibility(R.id.widget_countdown, View.VISIBLE)
                views.setChronometerCountDown(R.id.widget_countdown, true)
                views.setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime() + remaining, null, true)
            } else {
                val seconds = (abs(remaining) + 999) / 1000
                val hours = seconds / 3600
                val duration = if (hours > 0) String.format(Locale.ROOT, "%d:%02d:%02d", hours, seconds / 60 % 60, seconds % 60)
                    else String.format(Locale.ROOT, "%02d:%02d", seconds / 60, seconds % 60)
                views.setTextViewText(R.id.widget_static_time, (if (remaining < 0) "+" else "") + duration)
            }
            return views
        }
    }
}
