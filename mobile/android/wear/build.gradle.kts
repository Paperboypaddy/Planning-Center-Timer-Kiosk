plugins { id("com.android.application") }

android {
    namespace = "com.paperboypaddy.servicetimer.wear"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.paperboypaddy.servicetimer"
        minSdk = 30
        targetSdk = 36
        versionCode = 7
        versionName = "0.7.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies { implementation("com.google.android.gms:play-services-wearable:20.0.1") }

kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }
