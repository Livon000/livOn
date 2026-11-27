package com.livon

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import android.provider.OpenableColumns
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Media plumbing that JavaScript cannot do cheaply: picking an audio file with
 * the system document picker, streaming a multi-megabyte video straight to
 * Supabase Storage without base64-ing it into the JS heap, and pulling a poster
 * frame out of a video.
 *
 * Photos and videos themselves are picked with react-native-image-picker, which
 * is already a dependency; only audio needs a picker of its own.
 */
class LivonMediaModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "LivonMedia"

  private var audioPromise: Promise? = null
  private var viewerPromise: Promise? = null

  private val activityListener: ActivityEventListener =
      object : BaseActivityEventListener() {
        override fun onActivityResult(
            activity: Activity,
            requestCode: Int,
            resultCode: Int,
            data: Intent?
        ) {
          when (requestCode) {
            REQUEST_PICK_AUDIO -> {
              val promise = audioPromise ?: return
              audioPromise = null
              if (resultCode != Activity.RESULT_OK || data?.data == null) {
                promise.resolve(null)
                return
              }
              Thread {
                    try {
                      promise.resolve(describeAudio(data.data!!))
                    } catch (e: Exception) {
                      promise.reject("pick_failed", e.message, e)
                    }
                  }
                  .start()
            }
            REQUEST_VIEWER -> {
              val promise = viewerPromise ?: return
              viewerPromise = null
              promise.resolve(true)
            }
          }
        }
      }

  init {
    reactContext.addActivityEventListener(activityListener)
  }

  // ------------------------------------------------------------------ picking

  /** Opens the document picker for any playable audio file. */
  @ReactMethod
  fun pickAudio(promise: Promise) {
    val activity = reactContext.currentActivity
    if (activity == null) {
      promise.reject("no_activity", "The app is not in the foreground")
      return
    }
    if (audioPromise != null) {
      promise.reject("picker_busy", "A picker is already open")
      return
    }
    audioPromise = promise
    try {
      val intent =
          Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "audio/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
      activity.startActivityForResult(intent, REQUEST_PICK_AUDIO)
    } catch (e: Exception) {
      audioPromise = null
      promise.reject("pick_failed", e.message, e)
    }
  }

  /**
   * Copies the picked track into the app cache and reads its metadata.
   * The cache copy is what gets uploaded, so the grant on the original URI
   * never has to survive a process restart.
   */
  private fun describeAudio(uri: Uri): Map<String, Any?> {
    val resolver = reactContext.contentResolver
    var name = "audio"
    var size = 0L
    resolver.query(uri, null, null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
        if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: name
        if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
      }
    }

    val dir = File(reactContext.cacheDir, "media").apply { mkdirs() }
    val ext = name.substringAfterLast('.', "").ifBlank { "m4a" }.lowercase()
    val dest = File(dir, "music-${System.currentTimeMillis()}.$ext")
    resolver.openInputStream(uri)?.use { input ->
      FileOutputStream(dest).use { output -> input.copyTo(output) }
    } ?: throw IllegalStateException("Cannot read the selected file")

    var durationMs = 0
    val retriever = MediaMetadataRetriever()
    try {
      retriever.setDataSource(dest.absolutePath)
      durationMs =
          retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toIntOrNull() ?: 0
    } catch (_: Exception) {
    } finally {
      try {
        retriever.release()
      } catch (_: Exception) {}
    }

    return mapOf(
        "path" to "file://${dest.absolutePath}",
        "name" to name.substringBeforeLast('.'),
        "durationMs" to durationMs,
        "sizeBytes" to dest.length(),
        "mime" to (resolver.getType(uri) ?: "audio/mpeg"))
  }

  /** Grabs a JPEG poster frame from a video so the bubble has something to show. */
  @ReactMethod
  fun videoThumbnail(uriString: String, maxWidth: Int, promise: Promise) {
    Thread {
          try {
            val retriever = MediaMetadataRetriever()
            try {
              if (uriString.startsWith("content://")) {
                retriever.setDataSource(reactContext, Uri.parse(uriString))
              } else {
                retriever.setDataSource(uriString.removePrefix("file://"))
              }

              // Frame 0 is often a black fade-in or a slate, which made the
              // bubble look like a blank photo on both phones. Sample a few
              // seconds in and keep the brightest frame instead.
              var best: Bitmap? = null
              var bestScore = -1.0
              for (micros in longArrayOf(1_000_000L, 2_000_000L, 3_000_000L, 500_000L, 0L)) {
                val candidate =
                    try {
                      retriever.getFrameAtTime(micros, MediaMetadataRetriever.OPTION_CLOSEST)
                    } catch (_: Exception) {
                      null
                    } ?: continue
                val score = frameBrightness(candidate)
                if (best == null || score > bestScore) {
                  best?.recycle()
                  best = candidate
                  bestScore = score
                } else {
                  candidate.recycle()
                }
                if (bestScore >= 36.0) break
              }

              val frame = best ?: throw IllegalStateException("No video frame available")
              val width = if (maxWidth > 0 && frame.width > maxWidth) maxWidth else frame.width
              val height = (frame.height.toFloat() * width / frame.width).toInt().coerceAtLeast(1)
              val scaled = Bitmap.createScaledBitmap(frame, width, height, true)

              val dir = File(reactContext.cacheDir, "media").apply { mkdirs() }
              val dest = File(dir, "thumb-${System.currentTimeMillis()}.jpg")
              FileOutputStream(dest).use { scaled.compress(Bitmap.CompressFormat.JPEG, 85, it) }
              if (scaled !== frame) frame.recycle()
              scaled.recycle()
              promise.resolve("file://${dest.absolutePath}")
            } finally {
              retriever.release()
            }
          } catch (e: Exception) {
            promise.reject("thumb_failed", e.message, e)
          }
        }
        .start()
  }

  /** Average luminance (0..255) of a tiny sample, used to skip black frames. */
  private fun frameBrightness(frame: Bitmap): Double {
    val size = 24
    val sample = Bitmap.createScaledBitmap(frame, size, size, true)
    val pixels = IntArray(size * size)
    sample.getPixels(pixels, 0, size, 0, 0, size, size)
    if (sample !== frame) sample.recycle()
    var sum = 0.0
    for (pixel in pixels) {
      val r = (pixel shr 16) and 0xFF
      val g = (pixel shr 8) and 0xFF
      val b = pixel and 0xFF
      sum += 0.299 * r + 0.587 * g + 0.114 * b
    }
    return sum / pixels.size
  }

  // ----------------------------------------------------------------- uploading

  /**
   * PUTs/POSTs a file to Supabase Storage without loading it into JavaScript.
   * `url` is the fully built `/storage/v1/object/{bucket}/{path}` endpoint.
   */
  @ReactMethod
  fun uploadFile(
      url: String,
      uriString: String,
      contentType: String,
      accessToken: String,
      apiKey: String,
      promise: Promise
  ) {
    Thread {
          var conn: HttpURLConnection? = null
          try {
            val total = sizeOf(uriString)
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
              requestMethod = "POST"
              doOutput = true
              connectTimeout = 20000
              readTimeout = 120000
              setRequestProperty("Authorization", "Bearer $accessToken")
              setRequestProperty("apikey", apiKey)
              setRequestProperty("Content-Type", contentType)
              setRequestProperty("x-upsert", "false")
              setRequestProperty("cache-control", "max-age=3600")
              if (total > 0) setFixedLengthStreamingMode(total.toInt())
              else setChunkedStreamingMode(256 * 1024)
            }

            openStream(uriString)?.use { input ->
              conn.outputStream.use { output ->
                val buffer = ByteArray(256 * 1024)
                var sent = 0L
                var lastSent = 0L
                var lastEmitAt = 0L
                val step = if (total > 0) (total / 100).coerceAtLeast(1) else 0L
                val emitProgress = {
                  emit(
                      "onUploadProgress",
                      Arguments.createMap().apply {
                        putString("id", url)
                        putDouble("sent", sent.toDouble())
                        putDouble("total", total.toDouble())
                      })
                }

                while (true) {
                  val read = input.read(buffer)
                  if (read <= 0) break
                  output.write(buffer, 0, read)
                  sent += read
                  // One bridge call per 1% (or 200 ms for unknown sizes) keeps
                  // the JS thread free while a large video streams.
                  val now = System.currentTimeMillis()
                  if (sent == total ||
                      now - lastEmitAt >= 200L ||
                      (step > 0 && sent - lastSent >= step)) {
                    lastEmitAt = now
                    lastSent = sent
                    emitProgress()
                  }
                }
                output.flush()
                if (sent > 0 && lastSent < sent) emitProgress()
              }
            }

            val code = conn.responseCode
            val body =
                (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()
                    ?.use { it.readText() }
                    ?: ""
            if (code in 200..299) promise.resolve(body)
            else promise.reject("upload_failed", "HTTP $code: ${body.take(400)}")
          } catch (e: Exception) {
            promise.reject("upload_failed", e.message, e)
          } finally {
            conn?.disconnect()
          }
        }
        .start()
  }

  private fun openStream(uriString: String): InputStream? {
    val uri = Uri.parse(uriString)
    return if (uri.scheme == null || uri.scheme == "file") {
      File(uriString.removePrefix("file://")).inputStream()
    } else {
      reactContext.contentResolver.openInputStream(uri)
    }
  }

  private fun sizeOf(uriString: String): Long {
    val uri = Uri.parse(uriString)
    if (uri.scheme == null || uri.scheme == "file") {
      return File(uriString.removePrefix("file://")).length()
    }
    return try {
      reactContext.contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: 0L
    } catch (_: Exception) {
      0L
    }
  }

  @ReactMethod
  fun deleteFile(path: String) {
    try {
      File(path.removePrefix("file://")).delete()
    } catch (_: Exception) {}
  }

  // ------------------------------------------------------------------ previews

  private var preview: MediaPlayer? = null

  /** False until onPrepared: seeking before that throws in MediaPlayer. */
  private var previewPrepared = false

  /** A seek asked for while the backing was still preparing. */
  private var pendingPreviewSeekMs: Int? = null

  /**
   * Short audition of a catalog track, used by the music picker. `startMs` lets
   * a karaoke performance resume the backing from the point the finger picked
   * on the waveform instead of from the top.
   */
  @ReactMethod
  fun previewUrl(url: String, startMs: Double) {
    stopPreview()
    try {
      preview =
          MediaPlayer().apply {
            setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build())
            setDataSource(url)
            setOnPreparedListener { mp ->
              if (startMs > 0 && startMs < mp.duration) mp.seekTo(startMs.toInt())
              pendingPreviewSeekMs?.let { target ->
                if (target > 0 && target < mp.duration) mp.seekTo(target)
              }
              pendingPreviewSeekMs = null
              previewPrepared = true
              mp.start()
            }
            prepareAsync()
          }
    } catch (_: Exception) {
      stopPreview()
    }
  }

  /** Moves the audition player; used by karaoke scrubbing. */
  @ReactMethod
  fun previewSeek(positionMs: Double) {
    val target = positionMs.toInt().coerceAtLeast(0)
    val p = preview ?: return
    // seekTo in the idle/preparing state throws and kills the player, so a
    // scrub that lands before the backing is ready is queued instead.
    if (!previewPrepared) {
      pendingPreviewSeekMs = target
      return
    }
    try {
      p.seekTo(target)
    } catch (_: Exception) {}
  }

  @ReactMethod
  fun stopPreview() {
    try {
      preview?.stop()
    } catch (_: Exception) {}
    try {
      preview?.release()
    } catch (_: Exception) {}
    preview = null
    previewPrepared = false
    pendingPreviewSeekMs = null
  }

  /** Plays a short system-like beep when a call ends. */
  @ReactMethod
  fun playCallEndSound() {
    try {
      val am = reactContext.getSystemService(Activity.AUDIO_SERVICE) as AudioManager
      am.playSoundEffect(AudioManager.FX_KEY_CLICK)
    } catch (_: Exception) {
      // Silently ignore if the device has no sound.
    }
  }

  // ------------------------------------------------------------------- viewer

  /**
   * Opens the full-screen media viewer (photo or video) with an optional music
   * track. Resolves when the viewer closes, which is when JS consumes a view.
   */
  @ReactMethod
  fun openViewer(options: ReadableMap, promise: Promise) {
    val activity = reactContext.currentActivity
    if (activity == null) {
      promise.reject("no_activity", "The app is not in the foreground")
      return
    }
    if (viewerPromise != null) {
      promise.reject("viewer_busy", "The viewer is already open")
      return
    }
    viewerPromise = promise
    stopPreview()
    try {
      val intent =
          Intent(activity, MediaViewerActivity::class.java).apply {
            putExtra("mediaUrl", options.getString("mediaUrl"))
            putExtra("thumbUrl", options.getString("thumbUrl"))
            putExtra("isVideo", options.getBoolean("isVideo"))
            putExtra("backdrop", options.getString("backdrop"))
            putExtra("musicUrl", options.getString("musicUrl"))
            putExtra("musicTitle", options.getString("musicTitle"))
            putExtra("caption", options.getString("caption"))
            putExtra(
                "allowSave",
                if (options.hasKey("allowSave")) options.getBoolean("allowSave") else true)
          }
      activity.startActivityForResult(intent, REQUEST_VIEWER)
    } catch (e: Exception) {
      viewerPromise = null
      promise.reject("viewer_failed", e.message, e)
    }
  }

  // -------------------------------------------------------------------- events

  private fun emit(event: String, params: Any?) {
    if (!reactContext.hasActiveReactInstance()) return
    reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(event, params)
  }

  @ReactMethod fun addListener(eventName: String) {}

  @ReactMethod fun removeListeners(count: Int) {}

  override fun invalidate() {
    reactContext.removeActivityEventListener(activityListener)
    stopPreview()
    audioPromise?.reject("cancelled", "The app was torn down")
    audioPromise = null
    viewerPromise?.resolve(false)
    viewerPromise = null
    super.invalidate()
  }

  companion object {
    private const val REQUEST_PICK_AUDIO = 0x3A11
    private const val REQUEST_VIEWER = 0x3A12
  }
}
