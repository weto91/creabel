# Lo que R8 tiene que conservar en la versión de Android. R8 reduce el código (quita lo que no ve
# usar y acorta los nombres), como pide Google Play. No ve lo que se busca por su nombre mientras
# la aplicación funciona, y eso hay que decírselo aquí. Las reglas de Tauri y de las bibliotecas ya
# van con ellas; scripts/android-r8.mjs copia este archivo junto a las de Tauri.

# Lector de QR (ML Kit): crea estas clases por su nombre, que está en el manifiesto. Su biblioteca
# pide conservar las clases, pero no el constructor, y desde la versión 9 del complemento de Android
# eso ya no lo incluye: sin él, la aplicación se cerraba sola al abrir el lector (0.1.0).
-keep class * implements com.google.firebase.components.ComponentRegistrar {
  <init>();
}

# El puente con la página (CreabelAndroid, en MainActivity.kt): la página llama a estos métodos por
# su nombre. Las reglas por defecto de Android ya lo dicen, pero de él dependen las copias de
# seguridad y exportar: aquí no depende de que la plantilla de Tauri las incluya.
-keepclassmembers class io.github.weto91.creabel.** {
  @android.webkit.JavascriptInterface <methods>;
}

# Los números de línea, para entender el error que enseña «Ajustes → Acerca de» si se cierra sola
# (con el mapping.txt de esa versión: ver docs/PUBLICAR.md).
-keepattributes SourceFile,LineNumberTable
