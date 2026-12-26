plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
android {
    sourceSets.getByName("main").java.srcDir("../shared/src/main/java")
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
abstract class BundleTvHost : Exec() {
    @get:OutputDirectory abstract val assets: DirectoryProperty
}

// Debug and release can be built together. Each must package its own host.
androidComponents.onVariants { variant ->
    val release = variant.buildType == "release"
    val bundleHost = tasks.register<BundleTvHost>("bundle${variant.name.replaceFirstChar { it.uppercase() }}Host") {
        workingDir(repositoryRoot)
        inputs.dir(repositoryRoot.resolve("tv-host"))
        inputs.dir(repositoryRoot.resolve("server"))
        inputs.file(repositoryRoot.resolve("package-lock.json"))
        inputs.property("release", release)
        commandLine("node", "tv-host/build.js")
        argumentProviders.add(CommandLineArgumentProvider {
            val output = assets.file("service-timer-host.js").get().asFile.absolutePath
            if (release) listOf(output, "--release") else listOf(output)
        })
    }
    variant.sources.assets?.addGeneratedSourceDirectory(bundleHost, BundleTvHost::assets)
}
