package com.paperboypaddy.servicetimer

import android.content.Context
import android.content.res.Configuration
import org.json.JSONObject
import java.util.Locale

// Widgets and reminder receivers can run without a Flutter engine. Use the
// saved in-app override without changing the process locale or its resources.
internal fun Context.operatorLocale(snapshot: JSONObject? = null): String? {
    val saved = runCatching {
        val prefs = getSharedPreferences("operator_settings", Context.MODE_PRIVATE)
        prefs.getString("preferences", null)?.let { JSONObject(it) }
    }.getOrNull()
    // A cached widget can predate a change back to the system language (null).
    val source = if (saved?.has("locale") == true) saved else snapshot
    return source?.opt("locale") as? String
}

internal fun Context.operatorContext(tag: String? = operatorLocale()): Context {
    if (tag.isNullOrBlank()) return this
    val locale = Locale.forLanguageTag(tag.replace('_', '-'))
    if (locale.language !in setOf("en", "es", "ko")) return this
    val config = Configuration(resources.configuration)
    config.setLocale(locale)
    return createConfigurationContext(config)
}

internal fun Context.timerTitle(title: String, isLabel: Boolean): String {
    if (!isLabel) return title
    return when (title) {
        "Pre-service starts in" -> getString(R.string.timer_pre)
        "Service starts in" -> getString(R.string.timer_start)
        "Service complete" -> getString(R.string.timer_complete)
        "Untitled item" -> getString(R.string.timer_untitled)
        else -> title
    }
}
