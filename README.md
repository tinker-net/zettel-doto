# Zettel Doto

Plugin de Obsidian para trabajar con el método de Bob Doto (*A System for Writing*). Automatiza la mecánica, como los códigos, las plantillas y los enlaces, y te deja a ti la parte de pensar. Está en español y funciona en ordenador y móvil.

*Obsidian plugin for Bob Doto's zettelkasten method. The interface is in Spanish only.*

No tiene relación con Bob Doto ni con Obsidian.

## Instalar

### Con BRAT (se actualiza solo)

1. En Ajustes > Plugins de la comunidad, instala y activa **BRAT**.
2. En los ajustes de BRAT, pulsa **Add beta plugin** y escribe `tinker-net/zettel-doto`.
3. Elige la última versión y activa Zettel Doto.

### A mano

1. Descarga `zettel-doto.zip` de la [última versión](https://github.com/tinker-net/zettel-doto/releases/latest).
2. Descomprímelo dentro de `.obsidian/plugins/` de tu vault. Debe quedar `.obsidian/plugins/zettel-doto/main.js`.
3. Reinicia Obsidian y actívalo en Ajustes > Plugins de la comunidad.

## Qué configura solo

La primera vez que se activa:

- Crea `_diario` y `_recursos`, con las plantillas en `_recursos/Plantillas`, y las oculta en el explorador.
- Activa las notas diarias de Obsidian y les pone carpeta y plantilla.
- Manda los adjuntos nuevos a `_recursos`.

Solo rellena lo que está vacío. Si ya usas otra carpeta para las notas diarias o los adjuntos, la respeta. Si `_diario` o `_recursos` ya existían, no las oculta. No mueve ni cambia tus notas.

Puedes repetirlo o volver a mostrar las carpetas en Ajustes > Zettel Doto.

## Qué hace cada botón

| Botón | Para qué |
|---|---|
| Nota principal | Crea una idea con su código (1.1, 1.1a, 1.1a1…) según de cuál venga |
| Conectar con otra idea | Enlaza dos notas principales y pide el porqué |
| Nota de referencia | Crea la nota de un libro, cómic, manga, disco, canción, película o videojuego y busca su ficha |
| Hub, Nota de estructura, Índice | Tres formas de encontrar y ordenar ideas |
| Proyecto | Crea un proyecto o abre su registro de hoy |
| Repasar notas fugaces | Reúne lo que marcaste con `ZK` para convertirlo en notas principales |
| Agenda | Muestra las tareas de las notas diarias y los proyectos |

Las notas principales, los proyectos y las referencias van en la raíz del vault.

Una tarea es una casilla con su día: `- [ ] Dentista @viernes 17:00`. Al seguir escribiendo, `@viernes` se convierte en la fecha.

## Claves y conexión

Las fichas de libros, manga, música y videojuegos funcionan sin clave. Para cine y series hace falta una de TMDB, y para números sueltos de cómic, una de Comic Vine. La de Google Books es opcional.

Al buscar una ficha, el plugin envía el título a los servicios que correspondan: Open Library, Google Books, AniList, MusicBrainz, Cover Art Archive, Qobuz, Steam, Wikipedia, Wikidata, Comic Vine o TMDB. No envía nada más de tus notas ni recoge estadísticas.

Las claves se guardan sin cifrar en `.obsidian/plugins/zettel-doto/data.json`. No compartas ese archivo.

## Código

`main.js` es la unión, en orden, de los archivos de `src`. No hay dependencias. Al cambiar la versión en `manifest.json`, GitHub une los archivos y publica la versión.

## Licencia

MIT. La búsqueda de fichas viene de Cultureta, que parte de [obsidian-bookshelf](https://github.com/weph/obsidian-bookshelf), de Philip Weinke (MIT).
