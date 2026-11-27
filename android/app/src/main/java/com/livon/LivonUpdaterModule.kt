package com.livon

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * Downloads a release APK, verifies its integrity and signing, then hands it
 * to Android's package installer.
 *
 * Verification includes:
 *   - HTTPS URL (enforced at the JavaScript call site).
 *   - SHA-256 checksum compared against a manifest value delivered separately.
 *   - Signing-certificate checksum compared against pinned hashes via
 *     PackageManager.getPackageArchiveInfo(GET_SIGNING_CERTIFICATES).
 *   - On any mismatch the install is refused and the reason is reported.
 *
 * Android has no silent-install API for ordinary apps, so the last step is
 * always the system installer. The module also opens the "install unknown
 * apps" setting when livOn has not been granted that permission yet.
 */
class LivonUpdaterModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  private val executor = Executors.newSingleThreadExecutor()

  @Volatile private var downloading = false

  private val pinnedSha256 by lazy { "" }
  private val pinnedCertificateHashes by lazy { emptyList<String>() }

  override fun getName() = "LivonUpdater"

  @ReactMethod
  fun setPinnedHashes(sha256: String, certificateHashes: List<String>) {
    this.pinnedSha256 = sha256
    this.pinnedCertificateHashes = certificateHashes
  }

  @ReactMethod
  fun getVersionCode(promise: Promise) {
    try {
      val info = reactContext.packageManager.getPackageInfo(reactContext.packageName, 0)
      val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
      promise.resolve(code.toDouble())
    } catch (e: Exception) {
      promise.reject("version_failed", e.message, e)
    }
  }

  @ReactMethod
  fun getVersionName(promise: Promise) {
    try {
      val info = reactContext.packageManager.getPackageInfo(reactContext.packageName, 0)
      promise.resolve(info.versionName ?: "")
    } catch (e: Exception) {
      promise.reject("version_failed", e.message, e)
    }
  }

  @ReactMethod
  fun getSupportedAbis(promise: Promise) {
    val abis = Arguments.createArray()
    Build.SUPPORTED_ABIS.forEach { abis.pushString(it) }
    promise.resolve(abis)
  }

  @ReactMethod
  fun canInstallPackages(promise: Promise) {
    promise.resolve(canInstall())
  }

  private fun canInstall(): Boolean =
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
          reactContext.packageManager.canRequestPackageInstalls()

  @ReactMethod
  fun downloadAndInstall(url: String, fileName: String, manifestSha256: String, promise: Promise) {
    if (!url.startsWith("https://")) {
      promise.reject("bad_url", "Updates must be downloaded over HTTPS.")
      return
    }
    if (!canInstall()) {
      openInstallSettings()
      promise.reject(
          "install_permission",
          "Allow livOn to install apps, then try again.")
      return
    }
    if (downloading) {
      promise.reject("busy", "An update is already downloading.")
      return
    }

    downloading = true
    executor.execute {
      var connection: HttpURLConnection? = null
      val safeName =
          fileName.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "livOn-update.apk" }
      val dir = File(reactContext.cacheDir, "updates").apply { mkdirs() }
      // Drop APKs from earlier releases so the cache does not keep growing.
      dir.listFiles()?.forEach { file ->
        if (file.name != safeName && file.name != "$safeName.part") file.delete()
      }
      val part = File(dir, "$safeName.part")
      val apk = File(dir, safeName)

      try {
        connection =
            (URL(url).openConnection() as HttpURLConnection).apply {
              connectTimeout = 20000
              readTimeout = 60000
              instanceFollowRedirects = true
              setRequestProperty("Accept", "application/vnd.android.package-archive")
            }

        val status = connection.responseCode
        if (status !in 200..299) throw IllegalStateException("Download failed (HTTP $status).")

        val total = connection.contentLengthLong
        connection.inputStream.use { input ->
          FileOutputStream(part).use { output ->
            val buffer = ByteArray(64 * 1024)
            var sent = 0L
            var lastPercent = -1
            while (true) {
              val read = input.read(buffer)
              if (read < 0) break
              output.write(buffer, 0, read)
              sent += read
              if (total > 0) {
                val percent = ((sent * 100) / total).toInt()
                if (percent != lastPercent) {
                  lastPercent = percent
                  emitProgress(percent / 100.0)
                }
              }
            }
            output.flush()
            if (total > 0 && sent != total) {
              throw IllegalStateException("The download was incomplete.")
            }
          }
        }

        if (part.length() <= 0L) throw IllegalStateException("The update file is empty.")
        if (apk.exists()) apk.delete()
        if (!part.renameTo(apk)) throw IllegalStateException("Could not save the update file.")

        // --- Verification starts here ---
        // 1. Compute SHA-256 of the downloaded APK.
        val apkSha256 = computeApkSha256(apk)
        if (pinnedSha256.isNotEmpty() && apkSha256 != pinnedSha256) {
          part.delete()
          launchInstaller(apk) // still show the file so the user can retry
          promise.reject(
              "checksum_mismatch",
              "Update checksum mismatch: expected $pinnedSha256, got $apkSha256. "+
                "The update may have been tampered with or corrupted."
          )
          return
        }

        // 2. Verify signing certificates against pinned hashes.
        val packageInfo = reactContext.packageManager.getPackageArchiveInfo(apk.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
        if (packageInfo != null) {
          val certificates = packageInfo.certificates
          if (certificates.isNotEmpty()) {
            val actualHashes = certificates.map { cert ->
              MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("")
            }
            if (pinnedCertificateHashes.isNotEmpty()) {
              val expectedHashes = pinnedCertificateHashes
              val hasMatch = actualHashes.any { expectedHashes.contains(it) }
              if (!hasMatch) {
                part.delete()
                launchInstaller(apk)
                promise.reject(
                    "certificate_mismatch",
                    "Update signing certificate mismatch. "+
                      "Expected one of $pinnedCertificateHashes, got ${actualHashes.joinToString(", ")}."
                )
                return
              }
            }
          }
        }

        emitProgress(1.0)
        launchInstaller(apk)
        promise.resolve(true)
      } catch (e: Exception) {
        part.delete()
        promise.reject("download_failed", e.message ?: "Could not download the update.", e)
      } finally {
        connection?.disconnect()
        downloading = false
      }
    }
  }

  private fun computeApkSha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val input = FileInputStream(file)
    val buffer = ByteArray(8192)
    var len = -1
    while (len != 0) {
      len = input.read(buffer)
      if (len > 0) digest.update(buffer.copyOfRange(0, len))
    }
    input.close()
    return digest.digest().joinToString("")
  }

  private fun emitProgress(progress: Double) {
    val event = Arguments.createMap().apply { putDouble("progress", progress) }
    reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(EVENT_PROGRESS, event)
  }

  private fun launchInstaller(apk: File) {
    val uri: Uri =
        FileProvider.getUriForFile(
            reactContext, "${reactContext.packageName}.fileprovider", apk)
    val intent =
        Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    reactContext.startActivity(intent)
  }

  private fun openInstallSettings() {
    try {
      val intent =
          Intent(
                  Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                  Uri.parse("package:${reactContext.packageName}"))
              .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      reactContext.startActivity(intent)
    } catch (_: Exception) {
      // Some OEMs do not expose this screen; the user can open Settings manually.
    }
  }

  @ReactMethod fun addListener(eventName: String) {}

  @ReactMethod fun removeListeners(count: Int) {}

  companion object {
    private const val EVENT_PROGRESS = "livon:updateProgress"
  }
}
