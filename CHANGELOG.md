# Cambios

Todas las versiones de Creabel, de la más reciente a la más antigua. Cada versión publicada toma
de aquí sus notas: el apartado con su número (`## [0.1.0]`), hasta el siguiente.

## [0.2.2]

### Corregido
- Al restaurar una ficha de la papelera vuelve también a donde estaba: escenas, grupos, eventos, notas,
  secretos y relaciones. Antes, si entretanto se había tocado una de ellas, el enlace se perdía.
- Un mapa de relaciones o las páginas del libro abiertos ya no deshacen lo que cambia mientras tanto
  otra ventana u otro dispositivo.
- Una relación que está en la ficha y en un mapa sale una sola vez al exportar, y dice de dónde es.
- Un personaje principal importado, o convertido desde secundario, tiene ya el estado que le toca por
  sus apartados, sin tener que abrirlo.
- Un servidor sin espacio lo dice («No queda espacio.») en vez de dar un número de error.
- El recordatorio de copias y las copias automáticas cuentan los días igual.

### Cambiado
- En Android, la aplicación lleva el código optimizado, como pide Google Play.
- En Android, el permiso de red local se pide al conectar con algo de casa, también al guardar las
  copias en un servidor. Las tareas automáticas no lo piden nunca.

## [0.2.1]

### Corregido
- Sincronización: ya no se pierde texto cuando dos dispositivos cambian la misma ficha, nota o mapa.
  Se une lo de los dos y, si es el mismo texto, el otro queda en Notas con la etiqueta «conflicto».
- Sincronización por QR: el PC y el móvil comprueban que son los emparejados y el código ya no viaja
  por la red. **Hay que actualizar Creabel en los dos** para que sigan sincronizándose así.
- Sincronización: un corte de red ya no la deja parada, y un proyecto que falla no impide los demás.
- Abrir Creabel dos veces enseña la que ya está abierta, y al cerrar o actualizar se avisa si algo no
  se ha podido guardar.
- Copias automáticas: si falta algún archivo se dice cuál, y las copias completas se conservan.
- Un archivo de copia manipulado ya no puede ejecutar código al abrirlo.
- Los PDF adjuntos se abren, y en Android se puede exportar a PDF.
- La portada sale en «Tus proyectos»; al borrar una parte no se mezclan sus capítulos; un mapa no
  pierde las relaciones de lo que está en la papelera; al pasar un personaje a secundario se ve todo lo
  escrito; importar fichas de otro proyecto no cambia las de este, y un Word se divide también por sus
  saltos de página.

## [Sin publicar]

### Añadido
- Ajustes → Copias de seguridad. Copiar de una vez todos los proyectos (o uno) donde se elija, y
  copias automáticas: cada cuánto, cuántas se conservan y dónde: una carpeta (un disco, un USB, una
  unidad de red o una ruta como \\nas\copias, la de una nube; en Android, la que se elija con su
  selector) o un servidor WebDAV. Se hacen con Creabel abierta, de lo que ha cambiado, y se ve
  cuándo fue la última y si algo ha fallado. El recordatorio de copias está ahora ahí.

### Corregido
- En Android, las copias de seguridad y todo lo que se exporta (Word, EPUB, fichas…) no se
  guardaban en ningún sitio, sin avisar. Ahora se pregunta dónde guardarlo (el teléfono, una
  tarjeta, la nube…) y un aviso dice el nombre. Una copia que se cancela o falla ya no cuenta como
  hecha para el recordatorio.
- Sincronización: al cambiar de servidor, o si se vacía su carpeta y otro dispositivo la vuelve a
  llenar, cada dispositivo envía otra vez sus proyectos. Antes, lo que solo se había enviado al
  servidor anterior podía no llegar a los demás. (La primera vez que se sincronice con esta
  versión se vuelve a enviar todo una vez.)
- Sincronización: un archivo que se lee a medias, porque otro dispositivo lo está escribiendo, se
  vuelve a pedir. Antes se daba por recibido y podía perderse; igual con las imágenes.
- Sincronización: el mismo PC, emparejado por QR y escribiendo su código, ya no sale dos veces. Y
  si dos dispositivos escriben lo mismo a la vez, la copia «en conflicto» se ve enseguida.
- Si el disco está lleno (o falla) al guardar, lo escrito no se olvida: se guarda en cuanto se puede.
- Al importar fichas o la línea temporal se entienden los archivos exportados en cualquiera de los
  19 idiomas. Antes, salvo en español e inglés, un personaje secundario volvía como principal, los
  estados no se leían y las escenas de la línea temporal volvían como eventos.
- Al elegir con qué se enlaza una referencia ya no se pierden sus enlaces con fichas propias, tramas
  o notas, que ahora también se pueden elegir.
- «Reemplazar todo» solo cambia texto escrito por el usuario: ni fechas, ni la importancia de una
  trama, ni a quién se revela un secreto. Y busca también en los textos sueltos de los mapas.
- Quien narraba una escena deja de contar como presente si el punto de vista pasa a uno sin narrador.
- Borrar un capítulo desde su lista actualiza las palabras del día.
- La sinopsis, las páginas preliminares y lo último escrito en cualquier editor se guardan también
  si la ventana se cierra enseguida.
- En la vista partida, los campos de una ficha propia salían dos veces; en la papelera, un secreto
  se llamaba «Elemento».

### Cambiado
- La interfaz ya no habla con el servidor PHP de la web antigua: se quitan su pantalla de
  contraseña y sus apartados de Ajustes, que en la aplicación no se veían.

## [0.1.1]

### Corregido
- En Android, la aplicación se cerraba sola al abrir el lector de códigos QR para emparejar el
  móvil con el PC.
- En Windows, al exportar (una copia de seguridad, Word, EPUB…) no se avisaba de nada: ahora un
  aviso dice el nombre del archivo guardado en Descargas, con un botón para verlo en su carpeta.
  Si ya había uno con ese nombre, no se pisa: se guarda como «nombre (1)».

### Añadido
- En Android, si la aplicación se cierra sola por un error, «Ajustes → Acerca de» enseña qué
  falló, para poder copiarlo y avisar. Se guarda solo en el dispositivo.
- Creabel ya está en Google Play y en Microsoft Store.

## [0.1.0]

### Añadido
- Primera versión como aplicación para Windows y Android, con toda la interfaz de Creabel:
  capítulos y escenas, fichas, línea temporal, continuidad, análisis, guías y exportación.
- Los proyectos se guardan en el propio dispositivo: una base de datos SQLite y una carpeta con
  los archivos (con nombre creabel_<md5>), sin límite de tamaño. Lo que hubiera en la versión
  preliminar se pasa solo la primera vez.
- Sincronización entre dispositivos, también sin conexión (los cambios se juntan al volver):
  - con un servidor WebDAV (NAS, Nextcloud…), por http o https, con la opción de aceptar
    certificados autofirmados;
  - emparejando el móvil con el PC por código QR (o escribiendo la dirección y el código);
  - eligiendo qué proyectos se sincronizan, y trayendo a un dispositivo los de los demás.
- En Windows, un botón deja a Creabel recibir conexiones en el cortafuegos (y, si la wifi está
  como Pública, permite marcarla como Privada); la pantalla dice el tipo de cada red.
- «Probar» dice qué pasa con cada dirección de un equipo emparejado (Creabel cerrada, el
  cortafuegos, otra red…) y qué proyectos comparte.
- Si el router le da al PC otra dirección, el móvil lo encuentra solo en la red y guarda la
  nueva: ya no hace falta volver a emparejar.
- En Android, al escanear el QR la aplicación pide el permiso de la cámara con el aviso del
  sistema (y, si se denegó para siempre, ofrece abrir los ajustes).
- En Android 17, la aplicación pide el permiso de red local al emparejar o sincronizar con el
  PC o con un NAS de casa: sin él, Android bloqueaba esas conexiones sin avisar.
- En el móvil (y en pantallas estrechas), una barra inferior con texto en cada botón: fuera de
  un proyecto, Proyectos, Papelera y Ajustes; dentro, Inicio, Capítulos, dos a elegir en
  Ajustes → Barra del móvil (un apartado o un grupo del menú; al principio, Personajes y Notas)
  y Menú, que abre el mismo menú lateral del PC con Tus proyectos, Ajustes y el tema a mano.
  Arriba, dónde estás y si está guardado.
- Ajustes, en el móvil, es una lista de todos sus apartados.
- Sincronización más sencilla: al conectarse a otro equipo (o a un servidor WebDAV) se tienen
  los mismos proyectos, todos, en los dos sentidos; no hay que elegirlos ni traerlos. Tres
  pestañas: «Conectar con otro equipo» (servidor WebDAV u otro equipo con Creabel),
  «Compartir este equipo» (solo en el PC) y «Conexiones establecidas», cada una con su estado,
  sus proyectos y su botón para sincronizarla. Las explicaciones, bajo un «?».
- En el PC, el aviso del cortafuegos de Windows solo sale si de verdad está bloqueando a
  Creabel.
- Si el servidor pierde los datos (se vacía su carpeta o se cambia de servidor), cada
  dispositivo vuelve a enviar sus proyectos.
- Si dos dispositivos escriben la misma escena sin conexión, se guardan las dos versiones.
- En Windows, aviso cuando hay una versión nueva y actualización con un clic.
- Creabel para Windows también en Microsoft Store: firmada por Microsoft, se instala sin avisos
  de Windows y se actualiza desde la tienda. Trae su permiso del cortafuegos para «Compartir
  este equipo» en las redes privadas.
- Los enlaces a otras webs se abren en el navegador del sistema.
- En Android, la aplicación respeta la barra de estado y la de navegación, y el teclado ya no
  tapa lo que se escribe.
- 19 idiomas, con la ayuda y las guías traducidas: español de España y de Latinoamérica,
  catalán, gallego, inglés, alemán, francés, italiano, neerlandés, portugués de Brasil y de
  Portugal, polaco, checo, esloveno, serbio (latino), húngaro, turco, ruso y ucraniano. La
  primera vez se elige solo el del sistema. Las traducciones están hechas con IA y conviene que
  las revise alguien nativo.
- La novela se analiza con las reglas de su idioma (el que se elige en «Libro»): la revisión de
  estilo y las palabras más repetidas usan sus palabras gramaticales y sus muletillas, y los
  adverbios se cuentan por su terminación donde la hay (-mente, -ment, -ly); también la
  extracción de rasgos de los personajes, los nombres de los meses en el buscador de la línea
  temporal, las líneas «Capítulo 1» / «Prólogo» al importar un borrador, el reconocimiento de
  parentescos (padre, madre, hijo…) y las comillas del diálogo („…“, »…«).
- Las copias «en conflicto» de la sincronización se nombran en el idioma de la aplicación.
- Los nombres de archivo de las copias y exportaciones conservan las letras de cualquier
  alfabeto (antes, un título en cirílico se quedaba en «creabel»).
- La sección «Ideas y pasiones» de los personajes se llama ahora «Creencias y valores».
- En Windows, cualquier página se abre en otra ventana: clic derecho en un enlace → «Abrir en
  una ventana nueva», Ctrl+clic (o clic con la rueda) o el botón de la cabecera. Se edita en
  todas y los cambios pasan de una a otra; cada ventana lleva en su título la página que tiene.
  Al cerrar la principal se cierran las demás, después de guardar.
- En el móvil, si se sale de una escena para consultar algo, la barra de arriba lleva un botón
  con su nombre (↩) que vuelve a ella con el cursor donde estaba.

### Corregido
- En el inicio del proyecto, la portada y la frase de presentación van en un bloque propio; la
  portada se ve entera (antes se recortaba) y, al pulsarla (sale una lupa al pasar el ratón),
  se ve en grande.
- Cada imagen o documento se llama como su archivo, creabel_<md5>.<extensión>, también dentro
  de la aplicación (antes conservaba el nombre con que se subió). Los ya subidos cambian de
  nombre una vez, y el cambio llega a los demás dispositivos al sincronizar. Al importar fichas,
  una imagen que ya está no se repite aunque venga con otro nombre.
## [0.2.0]

### Added
- Automatic backup system on Windows and Android.

### Fixed
- Backup from Android, which was failing.
- Numerous minor code refactoring bugs.
- Improved overall application behavior.