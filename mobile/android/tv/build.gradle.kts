plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
android {
    buildTypes {
        getByName("debug") { isDefault = false }
        getByName("release") { isDefault = true }
    }
    namespace = "com.paperboypaddy.servicetimer.tv"
    compileSdk = 37
    buildFeatures { buildConfig = true }
    defaultConfig {
        applicationId = "com.paperboypaddy.servicetimer.tv"
        minSdk = 26
        targetSdk = 36
        // A store upload brings its own number.
        versionCode = (findProperty("storeBuild") as String?)?.toInt() ?: 2
        versionName = "0.1.1"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}


kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }

dependencies {
    implementation("io.github.dokar3:quickjs-kt:1.0.18")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("org.nanohttpd:nanohttpd:2.3.1")
    implementation("com.google.zxing:core:3.5.4")
}

val repositoryRoot = rootProject.projectDir.resolve("../..")
val generatedHost = layout.buildDirectory.dir("generated/tvHostAssets")
val bundleHost by tasks.registering(Exec::class) {
    val output = generatedHost.get().file("service-timer-host.js").asFile
    workingDir(repositoryRoot)
    inputs.dir(repositoryRoot.resolve("tv-host"))
    // The host shares most of server/, so any change there rebuilds the bundle.
    inputs.dir(repositoryRoot.resolve("server"))
    inputs.file(repositoryRoot.resolve("package-lock.json"))
    outputs.file(output)
    commandLine("node", "tv-host/build.js", output.absolutePath)
}
android.sourceSets.getByName("main").assets.srcDir(generatedHost.get().asFile)
tasks.named("preBuild").configure { dependsOn(bundleHost) }
