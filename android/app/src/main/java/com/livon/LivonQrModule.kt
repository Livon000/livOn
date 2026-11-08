package com.livon

import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.io.File
import java.io.FileOutputStream

/**
 * Corom Chats QR plumbing.
 *
 * Generation uses ZXing core (pure Java, no UI) and writes a crisp PNG into the
 * app cache so React Native can render it with a normal Image.
 *
 * Scanning uses Google's Code Scanner (Play Services) which supplies its own
 * full-screen camera UI — no CAMERA permission, no camera library, no extra
 * runtime prompts for the user.
 */
class LivonQrModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "LivonQr"

  private var scanning = false

  @ReactMethod
  fun generate(payload: String, size: Int, promise: Promise) {
    Thread {
          try {
            val dimension = size.coerceIn(320, 2048)
            val hints =
                mapOf(
                    EncodeHintType.MARGIN to 1,
                    EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M,
                )
            val matrix =
                MultiFormatWriter()
                    .encode(payload, BarcodeFormat.QR_CODE, dimension, dimension, hints)

            val pixels = IntArray(dimension * dimension)
            for (y in 0 until dimension) {
              val row = y * dimension
              for (x in 0 until dimension) {
                pixels[row + x] = if (matrix[x, y]) Color.BLACK else Color.WHITE
              }
            }
            val bitmap = Bitmap.createBitmap(dimension, dimension, Bitmap.Config.ARGB_8888)
            bitmap.setPixels(pixels, 0, dimension, 0, 0, dimension, dimension)

            val dir = File(reactContext.cacheDir, "qr").apply { mkdirs() }
            val file = File(dir, "corom-${payload.hashCode()}.png")
            FileOutputStream(file).use { out ->
              bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            }
            bitmap.recycle()

            promise.resolve(Uri.fromFile(file).toString())
          } catch (e: Exception) {
            promise.reject("qr_generate_failed", e.message, e)
          }
        }
        .start()
  }

  @ReactMethod
  fun scan(promise: Promise) {
    if (scanning) {
      promise.reject("busy", "The QR scanner is already open")
      return
    }
    scanning = true

    UiThreadUtil.runOnUiThread {
      try {
        val options =
            GmsBarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                .enableAutoZoom()
                .build()
        // Prefer the foreground Activity so Play Services can draw its scanner
        // over the app; fall back to the app context for headless calls.
        val context = reactContext.currentActivity ?: reactContext.applicationContext
        val scanner = GmsBarcodeScanning.getClient(context, options)

        val task: Task<Barcode> = scanner.startScan()
        task
            .addOnSuccessListener { barcode ->
              scanning = false
              val raw = barcode.rawValue
              if (raw.isNullOrBlank()) {
                promise.reject("empty", "The QR code had no content")
              } else {
                promise.resolve(raw)
              }
            }
            .addOnCanceledListener {
              scanning = false
              promise.reject("cancelled", "Scan cancelled")
            }
            .addOnFailureListener { error ->
              scanning = false
              promise.reject("scan_failed", error.message, error)
            }
      } catch (e: Exception) {
        scanning = false
        promise.reject("scan_failed", e.message, e)
      }
    }
  }
}
