plugins { id("com.android.application") }

android {
    sourceSets.getByName("main").java.srcDir("../shared/src/main/java")
    buildTypes {
        getByName("debug") { isDefault = false }
        getByName("release") { isDefault = true }
    }
    namespace = "com.paperboypaddy.servicetimer.wear"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.paperboypaddy.servicetimer"
        minSdk = 30
        targetSdk = 36
        // Keep the Wear OS release code distinct from the phone release code.
        // Reserve the 100000 range for watch bundles.
        versionCode = (findProperty("storeBuild") as String?)?.let { 100000 + it.toInt() } ?: 100008
        versionName = "0.7.1"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies { implementation("com.google.android.gms:play-services-wearable:20.0.1") }

kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }
