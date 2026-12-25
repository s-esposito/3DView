package dev.colmapview

import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.components.Service
import com.intellij.openapi.fileChooser.FileChooser
import com.intellij.openapi.fileChooser.FileChooserDescriptor
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.fileChooser.FileChooserFactory
import com.intellij.openapi.fileChooser.FileSaverDescriptor
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.ui.jcef.JBCefApp
import java.nio.file.Path
import java.util.Base64
import javax.swing.JComponent

/**
 * Project-scoped owner of the viewer panel + the native UI flows (file choosers,
 * the multi-model popup, error notifications). Actions and the webview's Scene
 * "+" both route through here. Mirrors the command/picker layer of the VS Code
 * host (extension.ts), while the panel mirrors panel.ts.
 */
@Service(Service.Level.PROJECT)
class ColmapViewerService(private val project: Project) : Disposable {

    // Built lazily (on first tool-window open or first action), so the JBCefBrowser
    // is created only when actually needed and torn down with this service.
    private val panel: JcefViewerPanel by lazy {
        JcefViewerPanel(this).also { p ->
            p.onRequestAdd = { kind ->
                // "colmap" picks a folder; every other kind picks an asset file and
                // only narrows the chooser's filter (mesh / splat / tracks).
                if (kind == "colmap") openReconstructionInteractive() else openAssetInteractive(kind)
            }
            p.onError = ::notifyError
            p.onSaveFile = ::saveFile
        }
    }

    fun component(): JComponent = panel.component

    fun activate() {
        ToolWindowManager.getInstance(project).getToolWindow(TOOL_WINDOW_ID)?.activate(null, true)
    }

    fun openReconstructionInteractive() {
        if (!ensureSupported()) return
        val descriptor = FileChooserDescriptorFactory.createSingleFolderDescriptor()
            .withTitle("Select a COLMAP reconstruction folder")
        val chosen = FileChooser.chooseFile(descriptor, project, null) ?: return
        val root = chosen.toNioPath()
        val dirs = ColmapDiscovery.findModelDirs(root)
        when {
            dirs.isEmpty() -> notifyError(
                "No COLMAP model found here (need cameras/images/points3D as .bin or .txt, e.g. under sparse/0)."
            )
            dirs.size == 1 -> openColmap(root, dirs.first())
            else -> chooseModel(root, dirs)
        }
    }

    /** Pick an asset file. `kind` (mesh / splat / tracks) only narrows the filter;
     *  null offers every asset format. What a file *is* comes from the file itself. */
    fun openAssetInteractive(kind: String? = null) {
        if (!ensureSupported()) return
        val exts = kind?.let { ASSET_KIND_EXTS[it] } ?: ASSET_EXTS
        val title = kind?.let { ASSET_KIND_TITLES[it] }
            ?: "Select an asset — mesh, point cloud, 3DGS splat, 3D point tracks, picture or video"
        // One file, no folders or jar contents: what createSingleFileDescriptor() gave, which
        // 2026 deprecates while its replacement, singleFile(), is newer than 2024.3.
        val descriptor = FileChooserDescriptor(true, false, false, false, false, false)
            .withTitle(title)
            .withFileFilter { vf -> vf.extension?.lowercase() in exts }
        val chosen = FileChooser.chooseFile(descriptor, project, null) ?: return
        activate()
        panel.openAsset(chosen.toNioPath())
    }

    private fun chooseModel(root: Path, dirs: List<Path>) {
        val allLabel = "All ${dirs.size} models"
        val labels = listOf(allLabel) + dirs.map { labelOf(root, it) }
        JBPopupFactory.getInstance()
            .createPopupChooserBuilder(labels)
            .setTitle("Multiple COLMAP models found")
            .setItemChosenCallback { label ->
                if (label == allLabel) {
                    dirs.forEach { openColmap(root, it) }
                } else {
                    val dir = dirs.firstOrNull { labelOf(root, it) == label } ?: return@setItemChosenCallback
                    openColmap(root, dir)
                }
            }
            .createPopup()
            .showCenteredInCurrentWindow(project)
    }

    private fun openColmap(root: Path, modelDir: Path) {
        val imagesDir = ColmapDiscovery.findImagesDir(root, modelDir)
        activate()
        panel.openColmap(modelDir, imagesDir)
    }

    private fun labelOf(root: Path, dir: Path): String =
        runCatching { root.relativize(dir).toString() }.getOrNull()?.ifEmpty { dir.fileName.toString() }
            ?: dir.fileName.toString()

    private fun ensureSupported(): Boolean {
        if (JBCefApp.isSupported()) return true
        notifyError("JCEF is not available in this IDE/runtime; the 3D viewer can't be shown.")
        return false
    }

    /** Save a webview-rendered file (data URL: a viewpoint PNG, a camera-path video, the scene)
     *  to a user-chosen file, offering the type its suggested name's extension names. */
    private fun saveFile(file: WebviewToHost.SaveFile) {
        val (data, suggestedName, isScene) = file
        val bytes = runCatching { Base64.getDecoder().decode(data.substringAfter("base64,")) }.getOrNull()
        if (bytes == null) {
            notifyError("Could not decode the rendered file.")
            return
        }
        val ext = suggestedName.substringAfterLast('.', "")
        val what = when {
            isScene && ext == "zip" -> "the scene with its files as a .zip"
            isScene -> "the scene as a .json"
            ext == "png" -> "the rendered viewpoint as a PNG"
            ext == "zip" -> "the cameras' pictures as a .zip"
            else -> "the camera-path video"
        }
        val descriptor = FileSaverDescriptor(if (isScene) "Save Scene" else "Save Render", "Save $what", ext)
        val wrapper = FileChooserFactory.getInstance()
            .createSaveFileDialog(descriptor, project)
            .save(null as VirtualFile?, suggestedName) ?: return
        runCatching { wrapper.file.writeBytes(bytes) }
            .onSuccess {
                notifyInfo("Saved ${wrapper.file.name}")
                if (isScene) panel.sceneSaved(wrapper.file.toPath())
            }
            .onFailure { notifyError("Could not save file: ${it.message}") }
    }

    private fun notifyError(message: String) {
        notify(message, NotificationType.ERROR)
    }

    private fun notifyInfo(message: String) {
        notify(message, NotificationType.INFORMATION)
    }

    private fun notify(message: String, type: NotificationType) {
        NotificationGroupManager.getInstance()
            .getNotificationGroup("3DView")
            .createNotification("3DView: $message", type)
            .notify(project)
    }

    override fun dispose() {}

    companion object {
        const val TOOL_WINDOW_ID = "3D Viewer"
        // Asset formats per kind, mirroring core's ASSET_KIND_EXTS (the webview's
        // Scene "+" sends the kind). A .ply is under mesh, cloud and splat: the
        // three are told apart by what the file holds, in the webview.
        private val ASSET_KIND_EXTS = mapOf(
            "mesh" to setOf("glb", "gltf", "obj", "ply"),
            "cloud" to setOf("ply"),
            "splat" to setOf("ply", "splat", "spz", "ksplat"),
            "tracks" to setOf("npz", "npy"),
            "picture" to setOf("png", "jpg", "jpeg", "webp", "mp4", "webm"),
        )
        private val ASSET_EXTS = ASSET_KIND_EXTS.values.flatten().toSet()
        private val ASSET_KIND_TITLES = mapOf(
            "mesh" to "Select a mesh (glTF / GLB / OBJ / PLY)",
            "cloud" to "Select a point cloud (PLY)",
            "splat" to "Select a 3DGS splat (PLY / SPLAT / SPZ / KSPLAT)",
            "tracks" to "Select 3D point tracks (NPZ / NPY)",
            "picture" to "Select a picture or a video (PNG / JPG / WEBP / MP4 / WEBM)",
        )
    }
}
