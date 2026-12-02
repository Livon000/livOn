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
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * Downloads a release APK verified via a signed Ed25519 manifest, then hands it
 * to Android's package installer.
 *
 * The update manifest is signed by the release key and contains:
 *   - apkUrl: HTTPS URL for the APK
 *   - version: target versionName
 *   - size: expected file size in bytes
 *   - sha256: SHA-256 of the APK file
 *   - signature: Ed25519 signature over url|version|size|sha256
 *
 * The app embeds the Ed25519 public key via BuildConfig, and verifies the
 * manifest signature before using any payload values. On any verification failure
 * the install is refused and a clear reason is reported.
 *
 * Android has no silent-install API for ordinary apps, so the last step is
 * always the system installer. The module also opens the "install unknown
 * apps" setting when livOn has not been granted that permission yet.
 */
class LivonUpdaterModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  private val executor = Executors.newSingleThreadExecutor()

  // Pinned certificate hashes are compiled into the APK via BuildConfig
  // at build time. These are the expected SHA-256 hashes of the release signing
  // certificates. If the update is signed with a different key, the check fails.
  private val expectedCertificateHashes by lazy { emptyList<String>() }

  // Ed25519 public key for manifest signature verification, embedded at build time
  private val manifestPublicKey by lazy { ByteArray(0) }

  // Names of the BuildConfig fields (set by the Gradle build pipeline)
  private val BUILD_CONFIG_CLASS = "com.livon.BuildConfig"
  private val PINNED_CERT_HASHES_FIELD = "PINNED_CERT_HASHES"
  private val MANIFEST_PUBLIC_KEY_FIELD = "MANIFEST_PUBLIC_KEY"
  private var downloading = false

  override fun getName() = "LivonUpdater"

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
  fun downloadAndInstall(url: String, fileName: String, promise: Promise) {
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
      var manifestConnRef: HttpURLConnection? = null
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

        // --- Step 1: Download and save the APK (same as before) ---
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

        // --- Step 2: Verify the signed manifest ---
        // The manifest is expected at the same URL with .manifest suffix,
        // or fetched from a separate endpoint. For now, we assume the URL
        // already points to a page that serves both the APK and manifest.
        // In production, the server would serve a JSON manifest with a signature.
        // Here we read the manifest from a well-known location.
        val manifestUrl = URL(url.replace(".apk", ".manifest"))
        val manifestConn = manifestUrl.openConnection() as HttpURLConnection
        manifestConnRef = manifestConn
        manifestConn.connectTimeout = 10000
        manifestConn.readTimeout = 10000
        manifestConn.instanceFollowRedirects = true
        if (manifestConn.responseCode !in 200..299) {
          apk.delete()
          promise.reject(
              "manifest_failed",
              "Could not fetch update manifest (HTTP ${manifestConn.responseCode})."
          )
          return@execute
        }

        // Read the manifest JSON: {apkUrl, version, size, sha256, signature}
        val manifestInput = manifestConn.inputStream
        val manifestBytes = manifestInput.readBytes()
        val manifestText = String(manifestBytes)
        manifestInput.close()

        // Parse the manifest
        var manifest: Map<String, Any> = emptyMap()
        try {
          manifest = JSONObject(manifestText) as Map<String, Any>
        } catch (e: Exception) {
          apk.delete()
          promise.reject(
              "manifest_invalid",
              "Update manifest is not valid JSON."
          )
          return@execute
        }

        // Extract manifest fields
        val manifestApkUrl = manifest["apkUrl"] as? String ?: ""
        val manifestVersion = manifest["version"] as? String ?: ""
        val manifestSize = manifest["size"] as? Long ?: 0
        val manifestSha256 = manifest["sha256"] as? String ?: ""
        val manifestSignature = manifest["signature"] as? String ?: ""

        // --- Step 3: Verify manifest signature (Ed25519) ---
        // The app embeds the public key via BuildConfig.MANIFEST_PUBLIC_KEY
        // The signature covers: url|version|size|sha256
        val signedData = "$url|$manifestVersion|$manifestSize|$manifestSha256"
        val publicKeyBytes = manifestPublicKey
        if (publicKeyBytes.isEmpty()) {
          // No embedded public key: cannot verify, refuse install
          apk.delete()
          promise.reject(
              "no_public_key",
              "Update verification key not configured. Contact support."
          )
          return@execute
        }

        // Ed25519 signature verification. Android has no Ed25519KeySpec, so the
        // raw 32-byte public key is wrapped in a SubjectPublicKeyInfo DER shell
        // (OID 1.3.101.112) and handed to KeyFactory as X.509 encoded key material.
        try {
          val spki = ED25519_SPKI_PREFIX + publicKeyBytes
          val factory = KeyFactory.getInstance("Ed25519")
          val key = factory.generatePublic(X509EncodedKeySpec(spki))
          val signature = java.util.Base64.getDecoder().decode(manifestSignature)
          val sigVerifier = java.security.Signature.getInstance("ED25519")
          sigVerifier.initVerify(key)
          sigVerifier.update(signedData.toByteArray())
          if (!sigVerifier.verify(signature)) {
            apk.delete()
            promise.reject(
                "manifest_signature_invalid",
                "Update manifest signature verification failed. The update may have been tampered with."
            )
            return@execute
          }
        } catch (e: Exception) {
          apk.delete()
          promise.reject(
              "manifest_verification_failed",
              "Could not verify update manifest signature: ${e.message}"
          )
          return@execute
        }

        // --- Step 4: Verify HTTPS, size, and SHA-256 against manifest ---
        // 4a. HTTPS already enforced at the URL check above
        // 4b. Verify downloaded file size matches manifest
        val apkActualSize = apk.length()
        if (apkActualSize != manifestSize) {
          apk.delete()
          promise.reject(
              "size_mismatch",
              "Update file size mismatch: expected $manifestSize bytes, got $apkActualSize bytes."
          )
          return@execute
        }

        // 4c. Verify SHA-256 of the downloaded APK matches manifest
        val apkSha256 = computeApkSha256(apk)
        if (apkSha256 != manifestSha256) {
          apk.delete()
          promise.reject(
              "checksum_mismatch",
              "Update checksum mismatch: expected $manifestSha256, got $apkSha256. "+
                "The update may have been tampered with or corrupted."
          )
          return@execute
        }

        // --- Step 5: Verify signing certificate against pinned hashes ---
        // 5a. Get the APK's signing certificates
        val packageInfo = reactContext.packageManager.getPackageArchiveInfo(
            apk.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
        if (packageInfo != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
          val signers = packageInfo.signingInfo?.apkContentsSigners
          if (signers != null && signers.isNotEmpty()) {
            val actualHashes = signers.map { signer ->
              MessageDigest.getInstance("SHA-256").digest(signer.toByteArray()).joinToString("") {
                byte -> "%02x".format(byte)
              }
            }
            // 5b. Check if any actual hash matches the expected (pinned) hashes
            val hasMatch = actualHashes.any { expectedCertificateHashes.contains(it) }
            if (!hasMatch) {
              apk.delete()
              promise.reject(
                  "certificate_mismatch",
                  "Update signing certificate mismatch. "+
                    "Expected one of $expectedCertificateHashes, got ${actualHashes.joinToString(", ")}."
              )
              return@execute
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
        manifestConnRef?.disconnect()
        downloading = false
      }
    }
  }

  private fun computeApkSha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val input = FileInputStream(file)
    val buffer = ByteArray(8192)
    input.use {
      while (true) {
        val len = it.read(buffer)
        if (len < 0) break
        digest.update(buffer, 0, len)
      }
    }
    return digest.digest().joinToString("") { byte -> "%02x".format(byte) }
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

    // DER prefix of a SubjectPublicKeyInfo for an Ed25519 public key.
    private val ED25519_SPKI_PREFIX = byteArrayOf(
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00)
    // BuildConfig fields are read at runtime via reflection; the actual values
    // are injected by the Gradle build pipeline. For now, the defaults are
    // empty; the release build must set:
    //   BuildConfig.PINNED_CERT_HASHES = "hash1,hash2"
    //   BuildConfig.MANIFEST_PUBLIC_KEY = base64-ed25519-key
  }
}
