package expo.modules.appupdater

import android.app.DownloadManager
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest
import java.util.UUID

class UpdateFileProvider : FileProvider()

@Suppress("DEPRECATION")
class ExpoAppUpdaterModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext).applicationContext
  private val prefs get() = context.getSharedPreferences("tavern_apk_update", Context.MODE_PRIVATE)
  private val manager get() = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
  private val lock = Any()
  private data class Verified(val id: Long, val length: Long, val modified: Long)
  private var verified: Verified? = null

  override fun definition() = ModuleDefinition {
    Name("TavernAppUpdater")
    Constants {
      val installed = context.packageManager.getPackageInfo(context.packageName, 0)
      mapOf("installedVersion" to installed.versionName, "installedBuild" to code(installed))
    }
    AsyncFunction("startDownload") Coroutine { url: String, version: String, sha: String, size: Double ->
      withContext(Dispatchers.IO) { synchronized(lock) { start(url, version, sha, size.toLong()) } }
    }
    AsyncFunction("getStatus") Coroutine { ->
      withContext(Dispatchers.IO) { synchronized(lock) { status() } }
    }
    AsyncFunction("canInstallPackages") { allowed() }
    AsyncFunction("openInstaller") Coroutine { ->
      val uri = withContext(Dispatchers.IO) {
        synchronized(lock) {
          val current = status()
          check(current["state"] == "ready") { current["error"]?.toString() ?: "安装包还没准备好。" }
          FileProvider.getUriForFile(context, context.packageName + ".updates", savedFile())
        }
      }
      withContext(Dispatchers.Main) {
        val activity = appContext.currentActivity
        check(activity != null && !activity.isFinishing && !activity.isDestroyed) { "请返回酒馆继续安装。" }
        if (allowed()) {
          activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            clipData = ClipData.newRawUri("APK", uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          })
          "installer"
        } else {
          activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.packageName)))
          "permission"
        }
      }
    }
  }

  private fun allowed() = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()
  private fun code(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
  private fun installedCode() = code(context.packageManager.getPackageInfo(context.packageName, 0))
  private fun folder() = File(checkNotNull(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)) { "更新存储空间不可用。" }, "tavern-updates")
  private fun savedFile() = File(folder(), checkNotNull(prefs.getString("relative", null)) { "下载记录不完整，请重新下载。" })

  private fun forget() {
    val id = prefs.getLong("id", -1)
    if (id >= 0) manager.remove(id)
    prefs.getString("relative", null)?.let {
      val file = File(folder(), it)
      file.delete()
      file.parentFile?.delete()
    }
    prefs.edit().clear().apply()
    verified = null
  }

  private fun start(url: String, version: String, sha: String, size: Long) {
    require(version.matches(Regex("[0-9]+\\.[0-9]+\\.[0-9]+")) && sha.matches(Regex("[a-fA-F0-9]{64}")) && size > 0) { "更新版本、大小或校验值无效。" }
    val prefix = "https://github.com/guanhelujue/tavern-app/releases/download/v" + version + "/guanhelujue-"
    require(url == prefix + "full.apk" || url == prefix + "standard.apk") { "更新包地址不属于酒馆的正式发布。" }
    if (prefs.getString("sha", null) == sha && status()["state"] in setOf("downloading", "ready")) return
    forget()
    val appName = context.applicationInfo.loadLabel(context.packageManager).toString()
    val fileName = appName.replace('/', '_') + "-" + version + ".apk"
    val relative = UUID.randomUUID().toString() + "/" + fileName
    val destination = File(folder(), relative)
    check(destination.parentFile?.mkdirs() == true) { "无法创建更新目录，请检查存储空间。" }
    val request = DownloadManager.Request(Uri.parse(url)).apply {
      setTitle(fileName)
      setMimeType("application/vnd.android.package-archive")
      setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
      setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, "tavern-updates/" + relative)
    }
    val id = manager.enqueue(request)
    prefs.edit().putLong("id", id).putString("version", version).putString("sha", sha.lowercase())
      .putLong("size", size).putString("relative", relative).putLong("originBuild", installedCode()).apply()
  }

  private fun result(state: String, bytes: Long = 0, total: Long = prefs.getLong("size", 0), error: String? = null): Map<String, Any?> =
    mapOf("state" to state, "version" to prefs.getString("version", null), "downloaded" to bytes, "total" to total, "error" to error)

  private fun status(): Map<String, Any?> {
    val id = prefs.getLong("id", -1)
    if (id < 0) return result("idle")
    if (installedCode() != prefs.getLong("originBuild", 0)) {
      forget()
      return result("idle")
    }
    prefs.getString("failure", null)?.let { return result("failed", error = it) }
    val expected = prefs.getLong("size", 0)
    val bytes = manager.query(DownloadManager.Query().setFilterById(id)).use { cursor ->
      if (!cursor.moveToFirst()) return result("failed", error = "系统下载任务已移除，请重新下载。")
      val bytes = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)).coerceAtLeast(0)
      when (cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
        DownloadManager.STATUS_SUCCESSFUL -> bytes
        DownloadManager.STATUS_FAILED -> {
          val reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))
          return result("failed", bytes, expected, if (reason == DownloadManager.ERROR_INSUFFICIENT_SPACE) "存储空间不足，请清理后重试。" else "系统下载失败（" + reason + "），请重试。")
        }
        else -> return result("downloading", bytes, expected)
      }
    }
    val file = savedFile()
    return try {
      check(file.isFile && file.length() == expected) { "下载文件缺失或大小不符，请重新下载。" }
      val stamp = Verified(id, file.length(), file.lastModified())
      if (verified != stamp) {
        verify(file)
        verified = stamp
      }
      result("ready", bytes, expected)
    } catch (e: Exception) {
      val message = e.localizedMessage ?: "安装包校验失败，请重新下载。"
      prefs.edit().putString("failure", message).apply()
      result("failed", bytes, expected, message)
    }
  }

  private fun verify(file: File) {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().buffered().use { input ->
      val buffer = ByteArray(65536)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        digest.update(buffer, 0, count)
      }
    }
    val actual = digest.digest().joinToString("") { "%02x".format(it) }
    check(actual == prefs.getString("sha", null)) { "安装包 SHA-256 校验失败，请重新下载。" }
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val pm = context.packageManager
    val apk = checkNotNull(pm.getPackageArchiveInfo(file.absolutePath, flags)) { "无法读取 Android 安装包。" }
    val installed = pm.getPackageInfo(context.packageName, flags)
    check(apk.packageName == installed.packageName && apk.versionName == prefs.getString("version", null) && code(apk) > code(installed)) {
      "安装包的应用或版本不匹配，请重新检查更新。"
    }
    fun signers(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners?.toSet() else info.signatures?.toSet()
    val current = signers(installed)
    check(!current.isNullOrEmpty() && current == signers(apk)) { "安装包签名与当前酒馆不一致。" }
  }
}
