# Cambios de MT3K Launcher

MT3K Launcher lo desarrolla y mantiene MT3K. Empezó como la MT3K Edition, un fork de ORBIT 0.1.4. Las versiones mantienen el formato `X.Y.Z-mt3k.N` para que las actualizaciones dentro de la app sigan funcionando.

## 0.1.4-mt3k.28

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.27.

### Novedades

- **Mandos de Nintendo Switch.** El launcher ya funciona con el Pro Controller, los Joy-Con y los mandos con licencia de otras marcas por Bluetooth, también dentro de Netflix y las demás web apps. La A acepta y la B vuelve atrás, como en la consola, y en pantalla salen los nombres de los botones de Nintendo. Los mandos de Switch 2 todavía no están incluidos.
- **HOME para volver al launcher.** En *Ajustes > Hardware > Control de hardware*, activa *Traer MT3K Launcher al frente* y elige *Xbox / Guía / HOME*. Al mantener HOME pulsado, el launcher vuelve al frente desde un juego o desde Steam. Si un toque corto te abre Steam, apaga *El botón Guía se centra en Steam* en *Steam > Configuraciones > Control*.

## 0.1.4-mt3k.27

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.26.

### Novedades

- **Plus y Patreon.** En *Ajustes > Plus* puedes consultar las funciones incluidas y apoyar a MT3K en Patreon. El apoyo es opcional. No necesitas una cuenta ni una licencia para usar Plus.
- **Licencia y avisos.** En *Ajustes > Sistema > Acerca de* puedes abrir con el mando la licencia GPL v3 y los avisos de terceros. Si Windows no puede abrir un archivo, verás un aviso.

### Arreglos

- **Enlaces y documentos al frente.** Al abrir un enlace o un documento desde el launcher, la ventana del navegador o del Bloc de notas sale delante en vez de quedarse detrás del launcher.
- **Inicio de Plus.** Si falla la primera consulta de acceso, ya no aparecen opciones de compra.
- **Notas de actualización.** Se conservan los comodines de los nombres de archivo y se muestran correctamente los enlaces que llevan paréntesis.

## 0.1.4-mt3k.26

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.25.

### Arreglos

- **El aviso de actualización muestra las novedades.** Antes enseñaba un texto fijo en inglés sobre cómo instalar; ahora muestra los cambios de la versión, en español, sacados de este archivo.
- **MT3K figura como mantenedor.** *Ajustes > Acerca de*, el panel de Plus y los datos del instalador ya no presentan el launcher como un proyecto de ORBIT, y se quitó el botón que abría el sitio de ORBIT. El aviso de copyright de ORBIT se conserva en los avisos de terceros que se instalan con la aplicación y en la sección Licencia del README, como pide la GPL-3.0.

## 0.1.4-mt3k.25

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.24.

### Novedades

- **Tú eliges cómo actualizar.** Cuando sale una versión nueva y el launcher te avisa (es decir, si no tienes activada la descarga automática), el aviso ahora pregunta cómo quieres instalarla:
  - **Actualizar ahora**: como siempre, MT3K Launcher la descarga, la comprueba y se reinicia solo.
  - **Descargar instalador**: guarda el instalador de la release de GitHub en tu carpeta Descargas para que lo ejecutes tú cuando quieras. Al terminar puedes abrir la carpeta con el archivo ya seleccionado.

  La misma opción está en Ajustes > Actualizaciones. El launcher comprueba el tamaño y el SHA-256 que GitHub publica para ese archivo antes de darle su nombre definitivo, y no sobrescribe un archivo que ya tuvieras con ese nombre. Si la carpeta Descargas está en un disco que no admite enlaces físicos (no es lo habitual en Windows), te avisa de que no pudo guardarlo.

### Arreglos

- **La instalación prepara aparte la nueva copia del modo Xbox.** Al instalar, la copia que usa el modo Xbox se borraba antes de copiar la nueva; si Windows volvía a abrir el launcher justo en ese momento, la copia quedaba incompleta y el launcher no arrancaba hasta reinstalar (visto en una ROG Ally X). Ahora la copia nueva se prepara aparte, se comprueba que están todos los archivos de la instalación con su tamaño y solo entonces se intercambia con la anterior. Si la copia en uso sigue bloqueada, se conserva y el intercambio se cancela. Si Windows rechaza el registro, el instalador intenta recuperar la versión anterior y guarda la información necesaria para reintentar la reparación en la siguiente instalación. El actualizador interno usa el mismo tipo de intercambio.
- **Seguimiento de juegos más firme.** El vigilante de procesos se recupera si su lector se rompe o no llega a dar la primera lectura, y un juego lanzado justo después de reiniciarse el vigilante ya no se compara con una lista de procesos vieja.
- **Mando.** Al desconectar un mando ya no quedan botones "pulsados" en memoria. Al recuperar el foco, la navegación ya no elige botones ocultos o deshabilitados, ni alcanza los controles tapados por el panel de información de Descargas.
- **Descargas.** Una respuesta tardía de una descarga ya no desbloquea los botones de otra.
- **Biblioteca.** Si falla una sincronización que pediste a mano, ahora te avisa en vez de quedarse callada.
- **Textos.** La cabecera del panel de información de Descargas ya sale traducida en español y alemán.

## 0.1.4-mt3k.24

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.23.

### Arreglos

- **El mando ya no se queda muerto si una ventana invisible se queda con el foco.** Si otro programa deja una ventana oculta con el foco mientras estás en MT3K (por ejemplo un diálogo de error que nunca llega a mostrarse), MT3K lo recupera solo en unos segundos. También lo hace cuando una ventana visible le pasa el foco a una oculta. Antes de actuar comprueba dos veces que la ventana sigue oculta; nunca le quita el foco a una ventana que se ve ni al teclado táctil, y no actúa mientras hay un juego abierto.

### Tus datos, más protegidos

- **La copia automática de datos es más prudente.** Tras una revisión del código de la 0.1.4-mt3k.23:
  - Un archivo que no se puede leer en ese momento (bloqueado por otro programa o por el antivirus) ya no se trata como dañado: se deja donde está.
  - La copia buena se prepara y se comprueba antes de mover el archivo dañado; si algo falla a mitad, el original vuelve a su sitio y se reintenta en el siguiente arranque.
  - La limpieza de copias antiguas nunca borra la última copia buena de un archivo, y no borra nada si ese día no se pudo guardar la copia nueva.
  - La copia y la recuperación se hacen una sola vez por arranque, también cuando Windows abre el launcher al iniciar sesión.
  - Si las copias no se pueden consultar en ese momento, no se toca nada y se vuelve a intentar en el siguiente arranque. Al reparar, nunca se reemplaza un archivo que se acabe de guardar.

## 0.1.4-mt3k.23

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.21. La 0.1.4-mt3k.22 no llegó a publicarse: una comprobación automática falló al compilar en Windows y esta versión la sustituye con el mismo contenido.

### Tus datos, más protegidos

- **Copia automática diaria de tus datos.** Al arrancar, el launcher guarda una copia de tus ajustes, colecciones, biblioteca (tiempo jugado, favoritos, backlog, juegos añadidos a mano), arte personalizado y perfiles por juego en `%APPDATA%\MT3K Launcher\backups`, una por día, y conserva las 7 más recientes. No incluye contraseñas ni sesiones de tiendas.
- **Si un archivo de datos se daña, el launcher se recupera solo.** Antes, un archivo de ajustes o de biblioteca dañado (por ejemplo tras un apagón) podía impedir que el launcher arrancara. Ahora aparta el archivo dañado, pone la copia buena más reciente y deja constancia en el log de diagnóstico.

### Biblioteca

- **Estadísticas.** Botón nuevo en la Biblioteca: cuántos juegos tienes, instalados y jugados, tiempo total, una gráfica de lo jugado cada día en los últimos 30 días, tus más jugados del mes y de siempre, y el reparto por tienda. La gráfica cuenta las partidas lanzadas desde MT3K Launcher; los totales usan también el tiempo que informa cada tienda.
- **Juntar duplicados entre tiendas.** Si tienes el mismo juego en varias tiendas (por ejemplo en Steam y en Epic), en «Todos» aparece un interruptor nuevo, **apagado por defecto**, que lo muestra una sola vez. Se queda la copia instalada; si ninguna lo está, la última jugada. Solo se juntan títulos idénticos, así que las ediciones distintas siguen aparte, y cada tienda sigue mostrando su copia. Los juegos locales, las ROMs, el streaming y la biblioteca de PlayStation no se tocan.
- **Filtro de instalados.** Junto a ordenar y categoría hay un filtro nuevo: todos, solo instalados o solo no instalados, con el número de juegos de cada grupo. Se combina con la tienda, la categoría y la búsqueda, y no aparece en las bibliotecas de nube o streaming.

### Arreglos

- **Los cambios de Configuración vuelven a guardarse.** Desde 0.1.4-mt3k.18, si no tenías un servidor RomM configurado, cualquier ajuste que cambiaras (sonido, música, tema, tamaño de tarjetas…) se aplicaba en pantalla pero no se guardaba, y al reiniciar el launcher volvía al valor anterior. Si cambiaste algo en esas versiones y se perdió, vuelve a ponerlo una vez tras actualizar.

## 0.1.4-mt3k.21

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.20.

### Tema MT3K

- **El fondo de MT3K también se ve en Inicio.** Al subir al menú superior o salir de las tarjetas de juegos, vuelve el encapuchado con una transición suave. Al enfocar un juego, vuelve su arte. Tu fondo personalizado se respeta.

## 0.1.4-mt3k.20

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.19.

### Tema MT3K

- **MT3K es el nuevo tema por defecto.** Negro profundo, rojo neón, detalles cian y un fondo hacker propio. En Inicio, cuando hay arte del juego, ese arte sigue mandando.
- Si usabas Midnight, pasas a MT3K una sola vez. Puedes volver a Midnight en Configuración → Apariencia y el launcher respetará tu elección.
- **Nuevo fondo de escritorio de Windows.** El encapuchado de MT3K llega también al escritorio.

## 0.1.4-mt3k.19

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.18.

### Steam en modo consola

- **MT3K no pierde el foco frente a Steam al cerrar el juego.** Durante unos segundos después de la sesión, si Steam (Big Picture), el launcher de la tienda del juego o el escritorio vacío se ponen delante, MT3K vuelve al frente; lo intenta como mucho tres veces. Respeta lo que abras tú desde MT3K (tiendas, carpetas, navegador, el teclado táctil) y se cancela si lanzas otro juego.
- **Espera mientras Steam prepara el juego.** Si Steam está arrancando, actualizando, instalando componentes (DirectX, Visual C++) o sincronizando la nube, el telón de lanzamiento dice qué está haciendo y sigue esperando en vez de rendirse al minuto; si Steam pide una respuesta, avisa que vayas a Steam. La espera solo se alarga mientras haya progreso del propio juego y tiene un tope de 10 minutos. B sigue cancelando.
- **Steam precalentado (Configuración → Comportamiento al lanzar, solo Windows, encendido por defecto).** Si tienes juegos de Steam instalados, MT3K abre Steam escondido 20 segundos después de arrancar para que el primer juego no espere el arranque en frío. No lo hace si Steam ya está abierto, si MT3K arrancó en segundo plano o si estás lanzando un juego.
- **Steam en modo escritorio cuando lo abre MT3K (encendido por defecto).** Cuando MT3K abre Steam lo hace con `-nobigpicture`, así no aparece Big Picture encima del launcher. No cambia tu ajuste de Steam: si abres Steam tú, sigue abriendo como lo tengas configurado.

### Arreglos

- Ya no aparece el aviso `MaxListenersExceededWarning` en el log al arrancar. Una comprobación nueva vigila que el límite tenga margen.

## 0.1.4-mt3k.18

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.17.

### Consola sin teclado ni ratón

- **Lanzar con el mando sin sustos.** Un B pulsado por accidente justo después de elegir un juego ya no lo cancela; un B deliberado mientras aparece el telón sí lo cancela antes de abrir nada. Si la tienda tarda en mostrar el juego, el telón lo avisa y ofrece abrir el cliente con Y.
- **Volver a MT3K al cerrar el juego.** Al terminar la sesión el launcher vuelve al frente con el foco en la tarjeta del juego que acabas de cerrar, listo para elegir otro con el mando.
- **Recuperación con mando (Windows, opcional).** Manteniendo el atajo que elijas se abre un menú para volver a MT3K, abrir el teclado táctil de Windows o cerrar el juego que lanzó el launcher, con confirmación. Solo cierra un juego que el launcher identificó por su proceso y su hora exacta de inicio; si no hay identidad segura, el botón no aparece.
- **Diagnóstico.** El log registra cada paso de la sesión (`[session]`) y si el foco volvió. La música de títulos se detiene durante la partida y espacia los reintentos cuando falla.

### Rendimiento por juego (Configuración → Hardware)

- **Modo de energía y límite de FPS por contexto.** Viene **apagado** y solo aparece en Windows. Cada juego puede tener valores distintos en portátil, dock y eGPU (la eGPU manda sobre el dock), desde su editor, pestaña *Overview*.
- **Convive con otros gestores.** Si Winhanced, Armoury Crate, Handheld Companion o G-Helper ya controlan el plan de energía, el launcher lo avisa y no lo toca.
- **Límite de FPS con RTSS.** Si RivaTuner Statistics Server está instalado, fija el tope en su perfil del juego con copia previa; si no está, el control sale deshabilitado.
- **Siempre reversible.** Todo se deshace al cerrar el juego, al cerrar el launcher, al apagar la función o en el siguiente arranque si el launcher se cerró de golpe.

### Modo ligero durante el juego (Configuración → Experiencia)

- Viene **apagado**. Al activarlo, mientras juegas se pausan las tareas que no hacen falta (carátulas, refrescos de biblioteca y tienda, Discord pasa de 20 a 1 actualización por segundo sin cerrar sesión) y la ventana del launcher deja de animar. Las descargas, la detección de la sesión y el atajo del mando siguen activos. Al volver, todo se reanuda de forma escalonada.

### Home "Pulse"

- **Nuevo estilo de Inicio.** Colecciones a la izquierda (toda la biblioteca y una por tienda) que se cambian con LB/RB, el juego seleccionado en grande con su arte, logo, tiempo jugado y botón Jugar, y una fila de portadas 2:3 abajo. Se elige en Configuración → Apariencia → Estilo de Inicio. Probado a 1280×800, 1920×1080 y 5120×1440.

### Backlog (Configuración → Experiencia → Visibilidad)

- Viene **apagado**. Marca el estado de cada juego (pendiente, jugando, terminado…), ordena el backlog por fecha, duración estimada o última sesión, y deja que el selector de próximo juego elija entre los pendientes. También permite corregir a mano el tiempo jugado y volver al registro automático. En modo invitado se ve pero no se puede cambiar.

### Bibliotecas nuevas (Configuración → Bibliotecas)

- **Xbox Cloud Gaming.** Viene **apagado**. Muestra el catálogo de xCloud, marca los juegos de tu biblioteca que están en la nube y los abre en una ventana de navegador a pantalla completa controlable con mando. No guarda credenciales de Microsoft.
- **Moonlight.** Viene **apagado** y solo en Windows. Importa las apps de tus equipos emparejados con Sunshine o GameStream a una biblioteca *Streaming* y las lanza con seguimiento de sesión. Si Moonlight no está instalado, indica dónde conseguirlo.
- **Amazon Games.** Viene **apagado** y solo en Windows. Lee los juegos instalados desde la base de datos del cliente de Amazon sin tocarla (trabaja sobre una copia y la descarta si el cliente la estaba escribiendo), los lanza con seguimiento de sesión y, para instalar o desinstalar, abre el cliente de Amazon Games.
- **RomM.** Viene **apagado**. Conecta tu servidor RomM con token o usuario y contraseña (guardados con el cifrado del sistema), muestra sus ROMs junto a las locales sin duplicarlas, carga sus portadas y descarga cada ROM a la carpeta de su consola comprobando el tamaño.

### Arreglos

- **Consultas de Windows sin CIM.** Los procesos nuevos de esta versión (detección de GPU para los perfiles de rendimiento) también usan la alternativa WMI de mt3k.17, y una prueba impide volver a llamar a CIM sin ella.

### Fin de la compatibilidad con `ORBIT.exe`

- Como se anunció en mt3k.16, ya no se incluye el pequeño `ORBIT.exe`: solo `MT3KLauncher.exe`. Desde mt3k.16 o mt3k.17 se actualiza normalmente, y en Xbox Mode el manifiesto se renueva conservando la identidad de la app. **Desde mt3k.15 o anterior, usa `MT3K-Launcher-Setup`** en lugar de la actualización dentro de la app, porque esas versiones todavía buscan `ORBIT.exe`.

## 0.1.4-mt3k.17

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.16.

### Mejoras

- **Cuidado de pantalla OLED.** En Configuración → Experiencia, al final, hay un interruptor apagado por defecto. Al encenderlo, si la ventana del launcher se queda quieta (1, 2, 3, 5 o 10 minutos; 3 por defecto) se cubre de negro para apagar los píxeles, o se atenúa al 15 % de brillo. Cualquier tecla, ratón o mando la quita al instante y esa primera entrada no lanza nada. Solo cubre la ventana del launcher: un juego en marcha, o la ventana oculta, minimizada o sin foco, no se toca. Si el modo de exhibición también está activo, esta capa tapa el slideshow cuando llega su propio tiempo. El apagado de pantalla de Windows sigue siendo aparte.

### FSR 4.1 Lite (Configuración → Experiencia)

- **Instala FSR 4.1 Lite en un juego local.** Viene **apagado** y solo aparece en Windows. Al activarlo, desde la ficha del juego se copia OptiScaler (GPL-3.0, se descarga tal cual y no va dentro del launcher) junto con las librerías Lite. Se puede quitar y la carpeta del juego vuelve a quedar como estaba. Cada juego elige escala de render, contador de FPS y API gráfica (DirectX 12, DirectX 11 o Vulkan).
- **Dónde no entra.** No se instala en Game Pass ni en carpetas WindowsApps, ni en juegos con anti-cheat, ni en juegos de nube o tienda remota. Si el widget de ROG Ally Life ya instaló el suyo, el launcher no toca esos archivos y solo ofrece abrir Game Bar.
- **Después de jugar.** Al cerrar la sesión se lee el registro de OptiScaler y la ficha muestra si Lite quedó activo, si cargó el FSR 4 del controlador, si no cargó, o si no se pudo confirmar. Un aviso por sesión, solo cuando el estado cambia.
- **Actualización.** Con la opción encendida (viene encendida), como máximo una vez al día se busca una nightly más nueva de OptiScaler y se refrescan los juegos ya instalados, conservando el ini y el nombre del proxy de cada uno.
- **Crédito.** La receta sigue el comportamiento público del widget FSR 4.1 Lite de ROG Ally Life (https://github.com/db1522/fsr4-lite-rog-ally). OptiScaler es de optiscaler, licencia GPL-3.0.

### Arreglos

- **Equipos con el componente CIM de Windows dañado.** En una ROG Ally X con Windows 26200, tras una actualización de Windows faltaba `Microsoft.Management.Infrastructure.Native.Unmanaged.DLL` y cualquier consulta CIM fallaba. Por eso el instalador no refrescaba Xbox Mode (seguía abriendo la versión anterior), y la detección de los procesos del juego, la vuelta al launcher, el ayudante de actualización y los datos de batería, red y GPU dependían de esa consulta. Ahora, si CIM falla, el launcher usa WMI clásico con los mismos filtros; si CIM funciona, nada cambia. Probado en ese mismo equipo con CIM roto.

## 0.1.4-mt3k.16

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.15.

### Mejoras

- **Los mismos datos en Xbox Mode y escritorio.** Ambos accesos usan ahora la misma carpeta de datos, sin crear una copia privada; si ya se creó, se recupera automáticamente cuando falta la carpeta compartida.
- **Nombre del ejecutable.** La app ahora corre como `MT3KLauncher.exe`. El acceso directo sigue siendo **MT3K Launcher** y el instalador actualiza la instalación existente.
- **Carpetas migradas automáticamente.** En el primer arranque, `%APPDATA%\ORBIT` pasa a `%APPDATA%\MT3K Launcher` y `Documents\ORBIT` a `Documents\MT3K Launcher`, incluyendo Documentos en OneDrive. Se conservan biblioteca, ajustes, almacenamiento del navegador, ROMs y emuladores, y se reescriben las rutas guardadas. Si no se puede mover una carpeta se conserva y se reintenta al próximo arranque; nunca se mezcla ni se borra una carpeta anterior cuando ambas existen. El log queda en `logs\mt3k-launcher.log` dentro de la carpeta de datos activa.
- **Inicio de Windows y Xbox Mode.** Se renueva la entrada de inicio con el nombre y ejecutable nuevos. La identidad de Xbox Mode y la elección de home app se conservan; tras una actualización con el helper antiguo puede haber un reinicio automático para renovar el manifiesto.
- **Compatibilidad temporal: retirar en mt3k.18.** Las versiones mt3k.16 y mt3k.17 incluyen un pequeño `ORBIT.exe` que abre `MT3KLauncher.exe` con los mismos argumentos y directorio de trabajo. Permite actualizar desde mt3k.15 y anteriores y arrancar registros antiguos de Xbox Mode. Se retira dos releases después de su introducción; no es una segunda instalación.

### Lossless Scaling (Configuración → Experiencia)

- **Abre Lossless Scaling junto con el juego.** Viene **apagado**. Al activarlo, el launcher abre Lossless Scaling antes de lanzar un juego local (Steam, Epic, GOG, Xbox, EA, Ubisoft, retro o custom) y, si él lo abrió, lo cierra al terminar la sesión: primero pide cerrar su ventana y, si sigue vivo, lo termina a través del proceso que el propio launcher creó, nunca buscando un PID que Windows pudo haber reutilizado. El arranque de Lossless Scaling nunca retrasa el juego más de 3 segundos, y al salir del launcher se cierra la copia que abrió. Si ya lo tenías abierto, no lo toca ni al empezar ni al terminar. Idea de Ivan, suscriptor desde España.
- **Dos opciones más**: usarlo por defecto en los juegos (apagado) y cerrarlo al terminar el juego (encendido). Cada juego puede elegir *predeterminado*, *siempre* o *nunca* desde el editor del juego, pestaña *Overview*. Los juegos de tienda, Remote Play y GeForce NOW nunca lo usan.
- **Detección.** Busca `LosslessScaling.exe` en tus bibliotecas de Steam (app 993090) y permite elegir el archivo a mano; solo se acepta un archivo que exista y se llame `LosslessScaling.exe`. Si no está al lanzar, el juego continúa sin Lossless Scaling, queda una línea en el log de diagnóstico y sale un aviso.
- **Qué no hace.** Lossless Scaling es una app de pago de THS en Steam y cada usuario necesita la suya. El launcher solo la abre y la cierra: el escalado se configura dentro de Lossless Scaling (un perfil del juego con *Auto scale* o su atajo). No inyecta nada, no pulsa atajos ni escribe en el registro. Solo en Windows.

## 0.1.4-mt3k.15

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.14.

### Arreglos

- **HowLongToBeat no devolvía nada en la app instalada.** Desde mt3k.12 la búsqueda estaba arreglada en el código, pero el instalador se construye con el lockfile de npm, que fijaba la librería `howlongtobeat-ts` en 1.2.0; esa versión falla contra el HowLongToBeat actual con "Failed to obtain search results" (medido desde una Ally y desde una Mac con la misma red: 1.2.0 falla, 1.3.1 devuelve el juego). Ahora ambos lockfiles fijan 1.3.1. Además, cuando la consulta falla el launcher lo escribe en el log de diagnóstico en vez de callarse.

## 0.1.4-mt3k.14

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.13.

### Arreglos

- **Descarga automática de actualizaciones.** El interruptor de Configuración → Actualizaciones salía apagado con la etiqueta "activado por defecto" y no hacía nada: el manifiesto de esta edición lo forzaba a apagado. Ahora la etiqueta dice "apagado por defecto", que es la realidad, y el interruptor funciona: si lo enciendes, las releases nuevas se descargan solas y el launcher solo pide confirmación para instalar.
- **Textos del panel de actualizaciones.** Ya no hablan de releases firmadas ni de un certificado de Windows; describen lo que hace esta edición: comprobar el SHA-256 que GitHub publica para el archivo.

## 0.1.4-mt3k.13

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.12.

### Arreglos

- **Actualización dentro de la app en Xbox Mode.** Al pulsar *Update now*, el launcher descargaba y verificaba bien, pero el ayudante que cambia la carpeta de la app moría en cuanto la app se cerraba, sin llegar a escribir su log, y la app quedaba sin abrir hasta que caducaba la marca de instalación. Medido en una ROG Ally: cuando Xbox Mode arranca el launcher, su proceso vive dentro de un *job* de Windows y sus hijos directos se van con él. Ahora el ayudante se crea por WMI, fuera de ese job, y la app espera a tener su ID de proceso antes de cerrarse. Las versiones anteriores necesitan el instalador para llegar a esta.

## 0.1.4-mt3k.12

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.11.

### Arreglos

- **HowLongToBeat con nombres de tienda.** Los títulos con ® o ™, como "LEGO® Batman™: Legacy of the Dark Knight" o "Call of Duty®: Modern Warfare® III", no devolvían estimado porque HowLongToBeat no encuentra el nombre con esos símbolos. Ahora se limpian antes de buscar (también las comillas tipográficas de "Tom Clancy’s"), y si no hay resultado se reintenta sin la etiqueta de plataforma ni el sufijo de edición ("- Edición Estándar (Windows)", "(PC)", "Ultimate Edition"). Comprobado contra los 187 títulos con símbolos de una biblioteca real: de 91 con estimado se pasa a 161. Los que quedan son títulos traducidos por la tienda ("La Orden caída", "Los Sims") y paquetes de contenido, que HowLongToBeat no tiene.
- **"Sin estimado" dura menos.** HowLongToBeat devuelve una lista vacía cuando se le hacen muchas consultas seguidas, igual que cuando no conoce el juego. Esa respuesta se guardaba una semana; ahora un día, y los guardados con el nombre viejo se vuelven a consultar solos.

## 0.1.4-mt3k.11

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.10.

### Log de diagnóstico

- **Registro de errores.** El proceso principal escribe un log en `%APPDATA%\ORBIT\logs\mt3k-launcher.log` (rota a los 2 MB, guarda un archivo anterior): versión, Windows, GPU y funciones activas al arrancar, más avisos, errores, excepciones no capturadas y caídas del renderer o de la GPU. Los tokens y claves se tachan antes de escribirse.
- **Abrir carpeta de logs** en Configuración → Sistema → Acerca de, con la ruta a la vista. Si el launcher se cae, ese archivo es lo que hay que mandar.

## 0.1.4-mt3k.10

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.9.

Cinco funciones nuevas. Todas vienen **apagadas** y se activan en Configuración, para que el launcher siga siendo simple por defecto.

### Perfiles de lanzamiento (Configuración → Hardware)

- **Resolución y tasa de refresco por juego**, con un perfil para **portátil** (solo la pantalla integrada) y otro para **dock** (hay una pantalla externa). Se aplica justo antes de abrir el juego y se restaura al cerrarlo, al parar el seguimiento, al cerrar el launcher o al apagar la función.
- **Confirmación con vuelta atrás.** Al cambiar el modo aparece un diálogo controlable con el mando; si no confirmas en 15 segundos, o pulsas B, se restaura la pantalla y se cancela el lanzamiento.
- **Recuperación.** Un diario en la carpeta de datos restaura la pantalla en el próximo arranque si el launcher se cerró a la fuerza. Si el monitor cambió o no está, no se aplica nada y se avisa.
- Se edita desde el editor de metadatos del juego, pestaña *Overview*. HDR queda marcado como no disponible por ahora; los ajustes de AMD (AFMF, RSR) y el tope de FPS quedan para más adelante.

### Menú de pausa de RetroArch (Configuración → Experiencia)

- Con un juego de RetroArch corriendo, el atajo del mando que trae el launcher al frente abre un menú: **Reanudar, Guardar estado, Cargar estado, Captura, Avance rápido y Salir del juego**. Habla con RetroArch por su interfaz de comandos en red local.
- Al activarlo, el launcher asegura `network_cmd_enable` y `network_cmd_port` en el `retroarch.cfg` que RetroArch usa de verdad, sin tocar el resto del archivo. Los emuladores independientes no tienen menú.

### Restaurar partidas y carpeta de copias

- **Restaurar copia** desde la ficha del juego local: lista las copias con fecha y tamaño, pide confirmación, hace una copia de seguridad del estado actual antes de tocar nada, y si algo falla vuelve a ese estado. Se niega si el juego está corriendo.
- **Carpeta de copias** en Configuración → Sistema: apunta las copias a una carpeta sincronizada por Google Drive, OneDrive o Dropbox y tus partidas quedan en la nube. Las copias anteriores se quedan donde estaban.

### Modo vitrina y capturas (Configuración → Experiencia)

- **Modo vitrina.** Tras 2, 5, 10 o 15 minutos sin tocar nada en Inicio o Biblioteca, el launcher muestra el arte de tus juegos a pantalla completa. Cualquier botón lo cierra y vuelve exactamente a donde estabas. Nunca arranca con un juego abierto ni con un diálogo en pantalla.
- **Capturas.** Lee las fotos y clips que Game Bar guarda en `Videos\Capturas`, las agrupa por juego y las muestra en la ficha del juego y en un panel de la Biblioteca. Solo se pueden abrir archivos de esa carpeta.

### Modo invitado (Configuración → Sistema)

- Un **PIN de 4 a 6 dígitos** que se escribe con el mando. Con el modo activo solo se ven los juegos de una colección que elijas; desaparecen la tienda, los amigos y las aplicaciones; Configuración pide el PIN; y no se puede desinstalar, ocultar ni editar juegos. Cinco intentos fallidos bloquean el PIN un minuto. El PIN se guarda como hash, nunca en claro. Es una restricción del launcher, no un control parental de Windows.

### Revisión de seguridad

- Las cinco funciones pasaron por una revisión cruzada independiente antes de salir. Se cerraron los escapes del modo invitado por menús y por IPC, el restaurador de partidas rechaza enlaces simbólicos y bloquea el lanzamiento del juego mientras restaura, el `retroarch.cfg` se escribe de forma atómica con copia de seguridad y se deshace al apagar la función, y los perfiles de lanzamiento ya no bloquean otros juegos cuando falta el monitor.


Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.8.

### Arreglos

- **Actualizaciones dentro de la app.** *Update now* fallaba siempre con "The installer could not be started or the previous update did not complete", tanto en escritorio como en Xbox Mode. Al preparar la actualización, el modo en segundo plano no creaba la marca de suspensión con el ID de esa actualización, y el servicio abortaba justo antes de lanzar el instalador o el ayudante. Ahora la crea, y la borra si la actualización falla. Hay una prueba nueva, `npm run verify:update-suspension`.
- **Cómo pasar a esta versión.** Las versiones hasta 0.1.4-mt3k.8 tienen el fallo, así que para llegar a 0.1.4-mt3k.9 hay que usar el instalador una vez. Desde aquí, las actualizaciones dentro de la app deberían funcionar.

## 0.1.4-mt3k.8

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.7.

- **Avatar con la mascota.** El avatar por defecto, arriba a la izquierda y en el selector de avatares, muestra la mascota de MT3K en lugar del cuadro con la letra "O" de ORBIT. La opción se llama "MT3K". Si elegiste otro avatar, tu foto de Steam o una imagen propia, no cambia nada.

## 0.1.4-mt3k.7

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.6.

### Discord

- **Integración activada.** Amigos, presencia, mensajes directos y servidores de Discord funcionan dentro del launcher. Usa la aplicación de Discord propia de MT3K Launcher en lugar de la de ORBIT.
- **Social SDK 1.10.19337.** El SDK es un componente cerrado de Discord y no está en el repositorio. GitHub Actions lo trae de un almacenamiento privado al compilar, verifica su hash y su contrato, y lo empaqueta dentro de la app. Las 76 funciones que usa el launcher se comprobaron contra esta versión.
- **Primera vez.** Cada usuario inicia sesión con su propia cuenta de Discord desde la sección de amigos.

### Ícono

- **Mascota de MT3K.** El ícono del launcher, el instalador, los accesos directos y los logos de Xbox Mode usan ahora la mascota de MT3K con capucha y control, sobre fondo azul marino y acentos rojos. Reemplaza el ícono provisional de 0.1.4-mt3k.6.

## 0.1.4-mt3k.6

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.5.

### Nuevo nombre: MT3K Launcher

- **Por qué.** El repositorio público de ORBIT desapareció de GitHub en septiembre de 2026, así que el proyecto sigue por su cuenta. Conserva la licencia GPL-3.0 y el crédito a Luis Garcia, que también aparece en *Configuración → Acerca de*.
- **Qué cambia.** El nombre en la app, la ventana, la bandeja, el instalador, los accesos directos y Xbox Mode. Hay ícono y logos nuevos, y el repositorio pasa a `MondoBoricua/mt3k-launcher`. Los archivos de la release se llaman `MT3K-Launcher-Setup` y `MT3K-Launcher-App`, y las funciones premium aparecen como "Plus".
- **Qué se conserva.** La carpeta de datos `%APPDATA%\ORBIT`, la biblioteca y los ajustes, la carpeta de emuladores y ROMs en `Documentos\ORBIT`, el ejecutable `ORBIT.exe`, la identidad del instalador y el paquete de Xbox Mode. Actualizar desde la MT3K Edition no borra nada.
- **Compatibilidad.** Cada release publica también copias con los nombres `ORBIT-MT3K-*`, para que las versiones anteriores encuentren la actualización. El nombre que muestra Xbox Mode cambia la próxima vez que se registra, por ejemplo al instalar con el instalador.
- **Sin sincronización con ORBIT.** Se quitó el workflow diario que copiaba el repositorio original.

### Arreglos

- **Xbox Mode detectado.** La app reconoce su propio paquete como app de inicio de Xbox Mode y oculta "Iniciar con Windows" cuando arranca desde ahí.

## 0.1.4-mt3k.5

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.4.

### Xbox Mode desde el instalador

- **Registro al terminar.** El instalador trae `resources\xbox-mode` con el manifiesto, la capacidad y el script de registro. Al terminar pregunta si registrar ORBIT MT3K como app de inicio de Xbox Mode. Si el modo desarrollador está apagado, abre esa página de Configuración y espera a que lo actives.
- **Siempre al día.** Si ORBIT MT3K ya estaba registrado, cada instalación o actualización lo vuelve a registrar en silencio con la versión nueva.
- **Desinstalar.** Quita el registro que creó el instalador y su carpeta `%LOCALAPPDATA%\ORBIT-MT3K-XboxMode`.
- **Script.** `Register-OrbitMt3kXboxMode.ps1` funciona desde la instalación o desde el repositorio, valida todo antes de tocar un registro existente, usa la versión de la build y escribe un log con `-LogPath`.

### Arreglos

- **"Iniciar con Windows".** Electron no encuentra la entrada de inicio cuando la ruta de ORBIT tiene espacios, y al leerla descarta el argumento `--orbit-background`. ORBIT daba el error *Windows could not change ORBIT startup* aunque la entrada sí se guardaba. Ahora la busca con la ruta entre comillas y compara los argumentos que Electron sí devuelve.
- **ORBIT Plus.** La pestaña de Plus ya no aparece en Configuración ni en la configuración inicial, porque en esta edición todo viene incluido.

## 0.1.4-mt3k.4

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.3.

### ORBIT Plus incluido

- **Edición comunitaria.** El instalador de la MT3K Edition trae `orbit-plus.mt3k.json` con `communityEdition` activo. Las seis funciones de Plus quedan disponibles en local y para siempre: sonidos y música propios, cloud gaming con GeForce NOW, movimiento del fondo, temas y layout Cuadro, selector de próximo juego y guías de logros. En ese modo ORBIT no contacta Patreon, Gumroad ni el servidor oficial.
- **Panel de Plus.** Muestra "Incluido" y un enlace al sitio oficial de ORBIT en lugar de las opciones de compra.

### Actualizaciones dentro de la app

- **Pantalla de actualización.** Cuando aparece una release nueva del fork, ORBIT muestra una pantalla con *Update now* y *Later*, el progreso de la descarga y las novedades.
- **Verificación.** Cada descarga se comprueba contra el tamaño y el SHA-256 que GitHub publica para el archivo. Las builds del fork no llevan firma de código.
- **Instalación.** En una instalación normal se abre el instalador descargado. En Xbox Mode, un ayudante espera a que ORBIT se cierre, cambia la carpeta de la app guardando la anterior hasta confirmar el cambio y vuelve a abrir ORBIT.
- **Versiones.** Las releases se etiquetan `vX.Y.Z-mt3k.N`; GitHub Actions estampa esa versión en la build y publica también `ORBIT-MT3K-App-<versión>-x64.zip` para Xbox Mode.

## 0.1.4-mt3k.3

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.2.

### Corrección

- **Nombres con coma al usar "Search metadata".** El editor guarda las listas separando por comas, así que un desarrollador como "ARC SYSTEM WORKS CO., LTD" se partía en dos entradas al guardar. Ahora las comas internas de cada nombre que llega de Steam se convierten en espacios antes de rellenar el campo.

## 0.1.4-mt3k.2

Base: ORBIT 0.1.4 con los cambios de 0.1.4-mt3k.1.

### Metadatos

- **Botón "Search metadata" en el editor de metadatos.** Busca el juego por título en la tienda de Steam, muestra los resultados con su miniatura para distinguir el juego base de sus DLC, y al elegir uno rellena título, resumen, descripción, géneros, características, desarrollador, editor, fecha, edad, idiomas, plataformas, requisitos y enlaces. Solo rellena el borrador: nada se guarda hasta pulsar *Save & sync game*. Pensado para juegos custom que no vienen de ninguna tienda.
- **Arte de Steam para juegos nuevos.** Steam guarda la portada, el fondo y la cabecera de los juegos recientes en carpetas con hash, y ORBIT solo probaba las rutas clásicas, así que la búsqueda de arte sin API key encontraba una sola imagen. Ahora consulta la API pública de tienda de Steam, prueba primero las rutas con hash y mantiene las clásicas como respaldo.

## 0.1.4-mt3k.1

Base: ORBIT 0.1.4 (commit `03ccdc3`).

### Home

- **Soporte ultrawide y super-ultrawide (21:9 y 32:9).** En 2560×1080, 3440×1440 y 5120×1440 (también con escalado de Windows al 125–150 %) la fila de juegos del Home quedaba cortada por debajo del borde de la pantalla. Ahora el hero tiene un presupuesto de alto y cada tarjeta se limita por el espacio vertical que queda, así que la fila siempre se ve completa y muestra más juegos a la vez (8 a 12 en un 32:9). Cubre los tamaños de tarjeta standard, large y compact. 16:9 y 16:10 no cambian. Enviado al proyecto original como [PR #13](https://github.com/toonymak1993/orbit/pull/13).

### Steam

Integrados desde pull requests abiertos en el proyecto original, con sus commits y autoría originales (nerdytyphanie):

- **Discos desconectados sin avisos falsos** ([upstream #11](https://github.com/toonymak1993/orbit/pull/11)). Si una biblioteca de Steam está en un disco que no está conectado, ORBIT ya no muestra el aviso de sincronización parcial. Los juegos de ese disco conservan su registro en caché y las bibliotecas conectadas sincronizan normal.
- **Detección al conectar o quitar el disco** ([upstream #12](https://github.com/toonymak1993/orbit/pull/12)). ORBIT comprueba cada segundo las ubicaciones de biblioteca configuradas y, cuando un disco aparece o desaparece, reescanea los manifiestos locales sin volver a sincronizar la cuenta. Los juegos del disco quitado pasan a no disponibles sin perder ruta, metadatos ni historial, y vuelven cuando su manifiesto y carpeta se leen de nuevo. También arranca la vigilancia en el inicio rápido desde caché.

Probado en el ROG Xbox Ally: un disco ausente se detecta en menos de 1 ms y las rutas de red (`\\servidor\...`) quedan fuera del sondeo.

### Verificación

- El chequeo en vivo `verify-settings-navigation.cjs --orbit-home` captura y valida además 3413×960, 2560×1080, 3440×1440 y 5120×1440.

### Xbox Mode

- `scripts/windows/Register-OrbitMt3kXboxMode.ps1` registra el ORBIT MT3K instalado como home app de Xbox Mode con el modo desarrollador de Windows, bajo la identidad "ORBIT MT3K". Probado en el ROG Xbox Ally.

### Empaquetado

- `electron-builder.mt3k.yml`: instalador NSIS x64 sin firma de código, con manifiesto propio (`resources/release-manifest.mt3k.json`) que desactiva la auto-actualización para no pisarse con la release oficial firmada.
- GitHub Actions: build en cada push a `mt3k`, release automática al etiquetar `vX.Y.Z-mt3k.N`, y sincronización diaria con el upstream vía PR `main → mt3k`.
