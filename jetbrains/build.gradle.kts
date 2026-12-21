// 3DView — PyCharm/JetBrains plugin. Hosts the SAME Three.js webview bundle
// (../core/out/webview.js) inside a JCEF browser. All plugin metadata lives in
// META-INF/plugin.xml; this build only wires the IntelliJ Platform, Kotlin, and
// a task that copies the prebuilt webview bundle into plugin resources.
//
// Versions below are known-good shapes for the IntelliJ Platform Gradle Plugin
// 2.x against PyCharm Community 2024.3; bump as needed for your toolchain.
plugins {
    kotlin("jvm") version "2.0.21"
    id("org.jetbrains.intellij.platform") version "2.5.0"
}

group = "dev.colmapview"
version = "2.11.0"

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    intellijPlatform {
        // Build + run against PyCharm Community. JCEF is part of the platform, so
        // no extra plugin dependency is needed for the embedded browser.
        pycharmCommunity("2024.3")
        pluginVerifier()
        zipSigner()
    }
}

// `verifyPlugin`: the PyCharm it is built against, and the newest one checked.
intellijPlatform {
    pluginVerification {
        ides {
            ide(org.jetbrains.intellij.platform.gradle.IntelliJPlatformType.PyCharmCommunity, "2024.3")
            ide(org.jetbrains.intellij.platform.gradle.IntelliJPlatformType.PyCharmProfessional, "2026.3.2")
        }
    }
}

kotlin {
    jvmToolchain(21) // PyCharm 2024.3 runs on JBR 21
}

// --- Reuse the host-agnostic webview bundle built by the core package's build.
// Single source of truth: we copy ../core/out/webview.js into plugin resources
// rather than vendoring a separate copy.
val copyWebview by tasks.registering(Copy::class) {
    // Locals, not script-level vals: the configuration cache can't serialize a
    // doFirst that reaches back into the build script.
    val repoRoot: File = projectDir.parentFile
    val webviewBundle: File = repoRoot.resolve("core/out/webview.js")
    from(webviewBundle)
    // Ours, and those of what the bundle contains.
    from(repoRoot.resolve("LICENSE"), repoRoot.resolve("THIRD_PARTY_LICENSES.txt"))
    into(layout.projectDirectory.dir("src/main/resources/webview"))
    doFirst {
        if (!webviewBundle.exists()) {
            throw GradleException(
                "Missing ${webviewBundle.path}.\n" +
                    "Build the webview first: run `npm run build` in the repo root (${repoRoot.path})."
            )
        }
    }
}

tasks.named("processResources") {
    dependsOn(copyWebview)
}
