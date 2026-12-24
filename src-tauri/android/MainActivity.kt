// Actividad principal de Creabel en Android. Sustituye a la que genera Tauri
// (`tauri android init`): los flujos de GitHub Actions la copian encima en cada compilación.
//
// Desde Android 15 las aplicaciones se dibujan de borde a borde, por debajo de la barra de
// estado y de la de navegación, y solo las versiones muy recientes de WebView avisan a la página
// de ese espacio. Aquí se resuelve de forma nativa para cualquier versión:
//  - la vista principal deja libre el espacio de las barras del sistema (y de la cámara), con el
//    color de la barra de Creabel detrás;
//  - cuando se abre el teclado, la vista se encoge hasta su borde, para que no tape lo que se
//    está escribiendo;
//  - a la WebView se le pasan esas medidas a cero, para que la página no deje otro hueco igual.
//
// Permiso de red local: desde Android 17, sin ACCESS_LOCAL_NETWORK la aplicación no puede
// conectar con el PC emparejado ni con un NAS de casa (Android lo bloquea sin avisar: las
// conexiones se quedan sin respuesta). El permiso se declara en el manifiesto durante la
// compilación (scripts/android-manifest.mjs) y se pide cuando hace falta, desde la página, con
// el puente `window.CreabelAndroid`:
//  - localNetworkState(): "granted" (o no hace falta: Android 16 o anterior), "prompt" (aún no
//    se ha preguntado), "prompt-with-rationale" (se dijo que no: conviene explicar para qué) o
//    "denied" (denegado para siempre: solo se puede dar en los ajustes);
//  - requestLocalNetwork(): enseña el aviso de Android; la respuesta llega a la página con el
//    evento `creabel:local-network` (detail: el estado nuevo);
//  - openAppSettings(): abre los ajustes de Creabel en Android.
//
// Cierres inesperados: si la aplicación se cierra sola por un error, se apunta qué falló en un
// archivo de sus datos (no sale del dispositivo) y la página lo enseña en Ajustes → Acerca de,
// para poder copiarlo y avisar: lastCrash() devuelve el texto y clearLastCrash() lo borra.
//
// Guardar archivos (copias de seguridad, Word, EPUB…): la vista web de Android no sabe descargar lo
// que crea la propia página. Aquí se abre el selector de Android para que el usuario elija dónde
// (el teléfono, una tarjeta, Drive…) y con qué nombre, y la página lo va escribiendo por trozos
// (savefile.js). No hace falta ningún permiso: solo se puede escribir en lo que ha elegido.
//  - saveStart(id, name): abre el selector. Cuando hay respuesta llega el evento `creabel:save`;
//  - saveState(id): "waiting"; "ready" y, en otra línea, el nombre con el que se guarda;
//    "cancelled"; o "error" y, en otra línea, qué ha pasado;
//  - saveChunk(id, base64): escribe un trozo. Devuelve "" o el error;
//  - saveEnd(id): lo cierra. Devuelve "" o el error;
//  - saveAbort(id): lo deja (y, si el archivo es nuevo, lo borra para que no quede a medias).
//
// Abrir un adjunto con otra aplicación (un PDF) e imprimir (la vista web de Android no tiene
// window.print(): sin esto no se puede hacer un PDF). La página deja antes el archivo en la carpeta
// temporal de la aplicación:
//  - tempStart(id, name): lo crea. Se escribe y se cierra como los demás (saveChunk, saveEnd,
//    saveAbort). Devuelve "" o el error;
//  - tempOpen(id): lo abre con la aplicación que tenga Android para él. Devuelve "" o el error;
//  - tempPrint(id, title, width, height): es un documento HTML; abre el diálogo de impresión de
//    Android, que también lo guarda como PDF. Medidas de la página en mm (0: las que diga Android).
//    La respuesta, en saveState(id): "ready", o "error" y el motivo.
//
// Carpeta de las copias automáticas: el usuario la elige con el selector de Android (el teléfono,
// una tarjeta, o la de una aplicación que añada carpetas de red o de nube) y el permiso para esa
// carpeta se conserva. Las usa backupdest.js:
//  - treePick(id): abre el selector. La respuesta, en treeState(id): "waiting", "cancelled", "error"
//    y el motivo, o "ready", la dirección de la carpeta y su nombre (una cosa por línea);
//  - treeCheck(uri): "" si se puede escribir en ella, o el error;
//  - treeList(uri): "ok" y los nombres de lo que hay (uno por línea), o "error" y el motivo;
//  - treeStart(id, uri, name): crea un archivo en ella. Se escribe y se cierra como los demás
//    (saveChunk, saveEnd, saveAbort). Devuelve "" o el error;
//  - treeRemove(uri, name): lo borra. Devuelve "" o el error;
//  - treeRelease(uri): deja de tener permiso para esa carpeta.
package io.github.weto91.creabel

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import kotlin.concurrent.thread

private const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
private const val PREFS = "creabel"
private const val ASKED = "localNetworkAsked"
private const val CRASH_FILE = "ultimo-cierre.txt"
private const val TEMP_DIR = "temporal"
private const val DAY_MS = 24L * 60 * 60 * 1000
private var crashRecorderInstalled = false

// Un archivo que se está guardando: lo que ha elegido el usuario y por dónde se escribe.
private class PendingSave(val id: String, val name: String) {
  @Volatile var state = "waiting"
  @Volatile var detail = ""
  @Volatile var uri: Uri? = null
  @Volatile var out: OutputStream? = null
  // El archivo lo ha creado el selector ahora (si no, es uno que ya existía y se sustituye).
  @Volatile var created = false
}

class MainActivity : TauriActivity() {
  private var page: WebView? = null
  private lateinit var localNetworkLauncher: ActivityResultLauncher<String>
  private lateinit var saveLauncher: ActivityResultLauncher<Intent>
  private lateinit var treeLauncher: ActivityResultLauncher<Uri?>
  private val saves = ConcurrentHashMap<String, PendingSave>()
  // El que espera a que el usuario elija en el selector.
  @Volatile private var choosing: PendingSave? = null
  private val trees = ConcurrentHashMap<String, String>()
  @Volatile private var choosingTree: String? = null
  private val temps = ConcurrentHashMap<String, File>()
  // Lo que se está imprimiendo: tiene que seguir existiendo mientras Android lo lee.
  private var printing: WebView? = null

  // Apunta el error que cierra la aplicación y deja que Android siga con lo suyo.
  private fun installCrashRecorder() {
    if (crashRecorderInstalled) return
    crashRecorderInstalled = true
    val file = File(filesDir, CRASH_FILE)
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        val head = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date()) +
          " · Creabel " + (packageManager.getPackageInfo(packageName, 0).versionName ?: "?") +
          " · Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")" +
          " · " + Build.MANUFACTURER + " " + Build.MODEL
        file.writeText((head + "\n" + Log.getStackTraceString(error)).take(20000))
      } catch (ignored: Throwable) {
        // Si no se puede apuntar, no se apunta.
      }
      previous?.uncaughtException(thread, error)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    installCrashRecorder()
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Se registra al crear la actividad (Android lo exige antes de que se vea).
    localNetworkLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
      getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(ASKED, true).apply()
      notifyLocalNetwork()
    }
    saveLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val uri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
      onSavePlaceChosen(uri)
    }
    treeLauncher = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri -> onTreeChosen(uri) }

    val root = findViewById<View>(android.R.id.content)
    // Detrás de las barras, el color de la barra superior de Creabel (--side-bg en app.css), que
    // es oscuro en los dos temas: los iconos del sistema (hora, batería…) van en claro.
    val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    root.setBackgroundColor(Color.parseColor(if (night) "#0f1316" else "#22303a"))
    WindowCompat.getInsetsController(window, root).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }

    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      val ime = WindowInsetsCompat.Type.ime()
      val b = insets.getInsets(bars)
      val k = insets.getInsets(ime)
      view.setPadding(b.left, b.top, b.right, maxOf(b.bottom, k.bottom))
      WindowInsetsCompat.Builder(insets)
        .setInsets(bars, Insets.NONE)
        .setInsets(ime, Insets.NONE)
        .build()
    }
  }

  // Tauri crea la WebView y llama aquí antes de cargar la página: el puente ya está desde el
  // principio.
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    page = webView
    webView.addJavascriptInterface(CreabelBridge(), "CreabelAndroid")
  }

  private fun localNetworkState(): String {
    if (Build.VERSION.SDK_INT < 37) return "granted"
    if (ContextCompat.checkSelfPermission(this, LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) return "granted"
    if (shouldShowRequestPermissionRationale(LOCAL_NETWORK)) return "prompt-with-rationale"
    val asked = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(ASKED, false)
    return if (asked) "denied" else "prompt"
  }

  private fun notifyLocalNetwork() {
    val state = localNetworkState()
    page?.post {
      page?.evaluateJavascript("window.dispatchEvent(new CustomEvent('creabel:local-network', { detail: '$state' }))", null)
    }
  }

  // ---------- Guardar archivos ----------

  private fun messageOf(error: Throwable): String = error.localizedMessage ?: error.toString()

  private fun notifySave() {
    page?.post { page?.evaluateJavascript("window.dispatchEvent(new CustomEvent('creabel:save'))", null) }
  }

  // El tipo sale de la extensión según el propio Android: si no coincidieran, el selector le
  // añadiría otra al nombre.
  private fun mimeOf(name: String): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase(Locale.ROOT))
      ?: "application/octet-stream"

  // Nombre y tamaño de lo elegido (null lo que no se sepa).
  private fun describe(uri: Uri): Pair<String?, Long?> = try {
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
      if (!c.moveToFirst()) return@use Pair(null, null)
      val name = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      val size = c.getColumnIndex(OpenableColumns.SIZE)
      Pair(
        if (name >= 0 && !c.isNull(name)) c.getString(name) else null,
        if (size >= 0 && !c.isNull(size)) c.getLong(size) else null
      )
    } ?: Pair(null, null)
  } catch (ignored: Throwable) {
    Pair(null, null)
  }

  // Borra un archivo que se ha quedado vacío o a medias.
  private fun discard(uri: Uri) {
    try { DocumentsContract.deleteDocument(contentResolver, uri) } catch (ignored: Throwable) { /* se queda */ }
  }

  private fun startSave(save: PendingSave) {
    // Solo hay un selector a la vez: si quedaba otro esperando, se deja.
    choosing?.let { if (it.state == "waiting") it.state = "cancelled" }
    choosing = save
    saves[save.id] = save
    try {
      saveLauncher.launch(
        Intent(Intent.ACTION_CREATE_DOCUMENT)
          .addCategory(Intent.CATEGORY_OPENABLE)
          .setType(mimeOf(save.name))
          .putExtra(Intent.EXTRA_TITLE, save.name)
      )
    } catch (error: Throwable) {
      save.detail = messageOf(error)
      save.state = "error"
      notifySave()
    }
  }

  private fun onSavePlaceChosen(uri: Uri?) {
    val save = choosing?.takeIf { it.state == "waiting" }
    choosing = null
    if (uri == null) {
      save?.state = "cancelled"
      notifySave()
      return
    }
    // Abrirlo puede tardar (Drive, una tarjeta…): fuera del hilo de la pantalla.
    thread {
      val (name, size) = describe(uri)
      if (save == null) {
        // Android cerró la aplicación mientras se elegía y ya no hay quien lo escriba.
        if (size == 0L) discard(uri)
        return@thread
      }
      save.uri = uri
      save.created = size == 0L
      save.detail = name ?: save.name
      try {
        save.out = openForWriting(uri, size)
        save.state = "ready"
      } catch (error: Throwable) {
        if (save.created) discard(uri)
        save.detail = messageOf(error)
        save.state = "error"
      }
      notifySave()
    }
  }

  // «wt» vacía el archivo si ya existía. Algún proveedor no lo admite y solo entiende «w», que no lo
  // vacía: con uno que ya tenía algo, el resultado estaría mal.
  private fun openForWriting(uri: Uri, size: Long?): OutputStream = try {
    contentResolver.openOutputStream(uri, "wt")
  } catch (unsupported: Exception) {
    if (size != null && size > 0L) throw unsupported
    contentResolver.openOutputStream(uri, "w")
  } ?: throw IllegalStateException("openOutputStream")

  private fun closeSave(save: PendingSave, abort: Boolean) {
    try {
      save.out?.close()
    } catch (error: Throwable) {
      if (!abort) throw error
    } finally {
      save.out = null
      if (abort) {
        save.state = "cancelled"
        val uri = save.uri
        if (uri != null && save.created) discard(uri)
      }
      saves.remove(save.id)
      if (choosing === save) choosing = null
    }
  }

  // ---------- Carpeta de las copias ----------

  private val treeAccess = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

  private fun onTreeChosen(uri: Uri?) {
    val id = choosingTree
    choosingTree = null
    if (id == null) return
    if (uri == null) {
      trees[id] = "cancelled"
      notifySave()
      return
    }
    thread {
      trees[id] = try {
        contentResolver.takePersistableUriPermission(uri, treeAccess)
        val path = DocumentsContract.getTreeDocumentId(uri).substringAfter(':')
        val name = path.ifEmpty { describe(rootOf(uri)).first ?: uri.toString() }
        "ready\n" + uri.toString() + "\n" + name
      } catch (error: Throwable) {
        "error\n" + messageOf(error)
      }
      notifySave()
    }
  }

  private fun rootOf(tree: Uri): Uri =
    DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))

  // Lo que hay en la carpeta: nombre -> identificador.
  private fun childrenOf(tree: Uri): Map<String, String> {
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
    val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME)
    val out = LinkedHashMap<String, String>()
    val cursor = contentResolver.query(children, columns, null, null, null) ?: throw IllegalStateException("query")
    cursor.use { c -> while (c.moveToNext()) if (!c.isNull(0) && !c.isNull(1)) out[c.getString(1)] = c.getString(0) }
    return out
  }

  private fun create(tree: Uri, name: String): Uri =
    DocumentsContract.createDocument(contentResolver, rootOf(tree), mimeOf(name), name) ?: throw IllegalStateException("createDocument")

  // ---------- Abrir e imprimir ----------

  // Hace algo en el hilo de la pantalla y espera a que termine (la página llama desde otro).
  private fun <T> onScreen(block: () -> T): T {
    val task = FutureTask(Callable { block() })
    runOnUiThread(task)
    try {
      return task.get()
    } catch (error: ExecutionException) {
      throw error.cause ?: error
    }
  }

  // Cada archivo va en su carpeta, para que conserve el nombre. Los de otros días se borran.
  private fun newTemp(id: String, name: String): File {
    val folder = File(cacheDir, TEMP_DIR)
    val old = System.currentTimeMillis() - DAY_MS
    folder.listFiles()?.forEach { if (it.lastModified() < old) it.deleteRecursively() }
    val place = File(folder, id.filter { it.isLetterOrDigit() }.ifEmpty { "x" })
    place.mkdirs()
    val clean = name.map { if (it.isISOControl() || it in "\\/:*?\"<>|") '_' else it }.joinToString("").trim().takeLast(120)
    return File(place, if (clean.isEmpty() || clean.all { it == '.' }) "archivo" else clean)
  }

  private fun printHtml(id: String, html: String, title: String, width: Double, height: Double) {
    val answer = { state: String, detail: String ->
      saves[id]?.let {
        it.detail = detail
        it.state = state
      }
      notifySave()
    }
    printing?.destroy()
    val view = WebView(this)
    printing = view
    view.webViewClient = object : WebViewClient() {
      private var asked = false

      override fun onPageFinished(loaded: WebView, url: String?) {
        if (asked) return
        asked = true
        try {
          val manager = getSystemService(PRINT_SERVICE) as PrintManager
          val attributes = PrintAttributes.Builder()
          if (width > 0 && height > 0) {
            // En milésimas de pulgada.
            val mils = { mm: Double -> Math.round(mm / 25.4 * 1000).toInt() }
            attributes.setMediaSize(PrintAttributes.MediaSize("creabel", title.ifEmpty { "Creabel" }, mils(width), mils(height)))
          }
          manager.print(title.ifEmpty { "Creabel" }, loaded.createPrintDocumentAdapter(title.ifEmpty { "Creabel" }), attributes.build())
          answer("ready", "")
        } catch (error: Throwable) {
          answer("error", messageOf(error))
        }
      }
    }
    // Sin dirección base y sin JavaScript (que es como viene una WebView): el documento lo lleva todo.
    view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
  }

  inner class CreabelBridge {
    @JavascriptInterface
    fun tempStart(id: String, name: String): String {
      val save = PendingSave(id, name)
      return try {
        val file = newTemp(id, name)
        save.out = FileOutputStream(file)
        save.state = "ready"
        temps[id] = file
        saves[id] = save
        ""
      } catch (error: Throwable) {
        messageOf(error)
      }
    }

    @JavascriptInterface
    fun tempOpen(id: String): String = try {
      val file = temps.remove(id) ?: throw IllegalStateException("tempOpen")
      // (El manifiesto que genera Tauri ya declara este proveedor, con la carpeta temporal.)
      val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, mimeOf(file.name))
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      onScreen { startActivity(intent) }
      ""
    } catch (error: Throwable) {
      messageOf(error)
    }

    @JavascriptInterface
    fun tempPrint(id: String, title: String, width: Double, height: Double) {
      val save = PendingSave(id, title)
      saves[id] = save
      try {
        val file = temps.remove(id) ?: throw IllegalStateException("tempPrint")
        val html = file.readText()
        file.delete()
        runOnUiThread {
          try {
            printHtml(id, html, title, width, height)
          } catch (error: Throwable) {
            save.detail = messageOf(error)
            save.state = "error"
            notifySave()
          }
        }
      } catch (error: Throwable) {
        save.detail = messageOf(error)
        save.state = "error"
        notifySave()
      }
    }

    @JavascriptInterface
    fun saveStart(id: String, name: String) {
      runOnUiThread { startSave(PendingSave(id, name)) }
    }

    @JavascriptInterface
    fun saveState(id: String): String {
      val save = saves[id] ?: return "waiting"
      return if (save.state == "ready" || save.state == "error") save.state + "\n" + save.detail else save.state
    }

    @JavascriptInterface
    fun saveChunk(id: String, base64: String): String {
      val save = saves[id]?.takeIf { it.state == "ready" } ?: return "saveChunk"
      return try {
        val out = save.out ?: return "saveChunk"
        out.write(Base64.decode(base64, Base64.DEFAULT))
        ""
      } catch (error: Throwable) {
        messageOf(error)
      }
    }

    @JavascriptInterface
    fun saveEnd(id: String): String {
      val save = saves[id]?.takeIf { it.state == "ready" } ?: return "saveEnd"
      return try {
        save.out?.flush()
        closeSave(save, false)
        ""
      } catch (error: Throwable) {
        val uri = save.uri
        if (uri != null && save.created) discard(uri)
        messageOf(error)
      }
    }

    @JavascriptInterface
    fun saveAbort(id: String) {
      saves[id]?.let { closeSave(it, true) }
      temps.remove(id)?.delete()
    }

    @JavascriptInterface
    fun treePick(id: String) {
      runOnUiThread {
        choosingTree?.let { trees[it] = "cancelled" }
        choosingTree = id
        try {
          treeLauncher.launch(null)
        } catch (error: Throwable) {
          choosingTree = null
          trees[id] = "error\n" + messageOf(error)
          notifySave()
        }
      }
    }

    @JavascriptInterface
    fun treeState(id: String): String = trees[id] ?: "waiting"

    @JavascriptInterface
    fun treeCheck(uri: String): String = try {
      val tree = Uri.parse(uri)
      // (Con un tipo genérico el nombre se respeta tal cual.)
      val probe = DocumentsContract.createDocument(contentResolver, rootOf(tree), "application/octet-stream", "creabel-prueba-" + System.currentTimeMillis())
        ?: throw IllegalStateException("createDocument")
      try {
        openForWriting(probe, 0L).use { it.write(0) }
      } finally {
        discard(probe)
      }
      ""
    } catch (error: Throwable) {
      messageOf(error)
    }

    @JavascriptInterface
    fun treeList(uri: String): String = try {
      (listOf("ok") + childrenOf(Uri.parse(uri)).keys).joinToString("\n")
    } catch (error: Throwable) {
      "error\n" + messageOf(error)
    }

    @JavascriptInterface
    fun treeStart(id: String, uri: String, name: String): String {
      val save = PendingSave(id, name)
      return try {
        val file = create(Uri.parse(uri), name)
        save.uri = file
        save.created = true
        save.detail = describe(file).first ?: name
        save.out = openForWriting(file, 0L)
        save.state = "ready"
        saves[id] = save
        ""
      } catch (error: Throwable) {
        save.uri?.let { discard(it) }
        messageOf(error)
      }
    }

    @JavascriptInterface
    fun treeRemove(uri: String, name: String): String = try {
      val tree = Uri.parse(uri)
      val found = childrenOf(tree)[name]
      if (found != null) DocumentsContract.deleteDocument(contentResolver, DocumentsContract.buildDocumentUriUsingTree(tree, found))
      ""
    } catch (error: Throwable) {
      messageOf(error)
    }

    @JavascriptInterface
    fun treeRelease(uri: String) {
      try { contentResolver.releasePersistableUriPermission(Uri.parse(uri), treeAccess) } catch (ignored: Throwable) { /* ya no lo tenía */ }
    }

    @JavascriptInterface
    fun lastCrash(): String = try {
      val file = File(filesDir, CRASH_FILE)
      if (file.exists()) file.readText() else ""
    } catch (ignored: Throwable) {
      ""
    }

    @JavascriptInterface
    fun clearLastCrash() {
      try { File(filesDir, CRASH_FILE).delete() } catch (ignored: Throwable) { /* nada que hacer */ }
    }

    @JavascriptInterface
    fun localNetworkState(): String = this@MainActivity.localNetworkState()

    @JavascriptInterface
    fun requestLocalNetwork() {
      runOnUiThread {
        if (this@MainActivity.localNetworkState() == "granted") notifyLocalNetwork()
        else localNetworkLauncher.launch(LOCAL_NETWORK)
      }
    }

    @JavascriptInterface
    fun openAppSettings() {
      runOnUiThread {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(intent)
      }
    }
  }
}
