/* ---------- Fichas de obras (heredado de Cultureta, src/enrichment) ----------
 *
 * Cada fuente ofrece:
 *   resolve(título, claves)          -> la mejor coincidencia, o null
 *   search(texto, página, claves)    -> varias, para elegir a mano
 * y ambas devuelven fichas { title, detail, url, thumb, info(), variants }.
 */

const USER_AGENT = 'obsidian-zettel-doto/1.6.0';
const MB_INTERVAL = 1100; // MusicBrainz admite una petición por segundo
const PAGE_SIZE = 20;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const joined = (parts, separator = ' · ') => parts.filter(Boolean).join(separator);
const yearOf = (date) => Number(/\d{4}/.exec(date ?? '')?.[0]) || null;
const sameText = (a, b) => plain(a).trim() === plain(b).trim();
const withoutOperators = (text) => text.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ').trim();
const quoted = (text) => `"${text.replace(/"/g, '')}"`;
const titleCase = (text) => text.replace(/(^|[\s-])\p{L}/gu, (letter) => letter.toUpperCase());

// "Autor - Título (Año)"
function parseCreatorTitle(raw) {
  const text = raw.replace(/\s*\(\d{4}\)\s*$/, '').trim();
  const at = text.indexOf(' - ');
  return at === -1 ? { creator: null, title: text } : { creator: text.slice(0, at).trim(), title: text.slice(at + 3).trim() };
}

function parseTitleYear(raw) {
  const match = /^(.*?)\s*\((\d{4})\)\s*$/.exec(raw);
  return match ? { title: match[1].trim(), year: Number(match[2]) } : { title: raw.trim(), year: null };
}

/* Música: MusicBrainz y Cover Art Archive */

let mbQueue = Promise.resolve();
let mbLast = 0;

// Todas las peticiones pasan por una cola para respetar el límite, con reintentos si está saturado.
function musicBrainz(path, params) {
  const url = `https://musicbrainz.org/ws/2/${path}?${new URLSearchParams({ ...params, fmt: 'json' })}`;
  const send = async () => {
    for (let attempt = 0; ; attempt++) {
      await sleep(Math.max(0, mbLast + MB_INTERVAL - Date.now()));
      mbLast = Date.now();
      try {
        return (await requestUrl({ url, headers: { 'User-Agent': USER_AGENT } })).json;
      } catch (error) {
        if (![429, 503].includes(error.status) || attempt >= 5) throw error;
        await sleep(1000 * (attempt + 1)); // saturado: cada vez espera un poco más
      }
    }
  };
  const result = mbQueue.then(send);
  mbQueue = result.catch(() => {});
  return result;
}

// "Artista - Título" busca cada parte en su campo; cualquier otro texto se busca tal cual.
function freeQuery(field, text) {
  const { creator, title } = parseCreatorTitle(text);
  return creator ? `${field}:(${withoutOperators(title)}) AND artist:(${withoutOperators(creator)})` : text;
}

const creditNames = (item) => (item['artist-credit'] ?? []).map((credit) => credit.name).join(', ');
const groupCover = (id, size) => `https://coverartarchive.org/release-group/${id}/front-${size}`;

async function frontCover(groupId) {
  try {
    const { json } = await requestUrl({ url: `https://coverartarchive.org/release-group/${groupId}`, headers: { 'User-Agent': USER_AGENT } });
    const front = (json.images ?? []).find((image) => image.front);
    return front ? (front.thumbnails?.['500'] ?? front.image).replace('http://', 'https://') : null;
  } catch {
    return null; // responde 404 cuando no hay portada
  }
}

async function groupInfo(groupId) {
  const group = await musicBrainz(`release-group/${groupId}`, { inc: 'genres' });
  const genres = (group.genres ?? []).sort((a, b) => b.count - a.count).slice(0, 3).map((genre) => titleCase(genre.name));
  return { year: yearOf(group['first-release-date']), genres };
}

async function editions(groupId, info) {
  const { releases = [] } = await musicBrainz('release', { 'release-group': groupId, limit: 100, inc: 'labels' });
  return releases
    .filter((release) => release['cover-art-archive']?.front)
    .map((release) => ({
      title: release.title,
      detail: joined([(release['label-info'] ?? []).map((entry) => entry.label?.name).filter(Boolean).join(', '), release.country, release.date]),
      url: `https://coverartarchive.org/release/${release.id}/front-500`,
      thumb: `https://coverartarchive.org/release/${release.id}/front-250`,
      info,
      variants: null,
    }));
}

function albumCard(group, url = groupCover(group.id, 500)) {
  const creator = creditNames(group);
  const info = async () => ({ creator, ...(await groupInfo(group.id)) });
  return {
    title: group.title,
    detail: joined([creator, yearOf(group['first-release-date'])]),
    url,
    thumb: groupCover(group.id, 250),
    info,
    variants: () => editions(group.id, info),
  };
}

const albums = {
  name: 'MusicBrainz',
  variantsLabel: 'Ediciones',

  // De la búsqueda más precisa a la más laxa; gana el primer disco con portada.
  async resolve(raw) {
    const { creator, title } = parseCreatorTitle(raw);
    const exact = `releasegroup:${quoted(title)}`;
    const loose = `releasegroup:(${withoutOperators(title)})`;
    const byArtist = creator ? ` AND artist:${quoted(creator)}` : '';
    const queries = [...new Set([exact + byArtist, loose + byArtist, exact, loose])];
    let fallback = null;
    for (const query of queries) {
      const groups = (await musicBrainz('release-group/', { query, limit: 5 }))['release-groups'] ?? [];
      for (const group of groups) {
        fallback ??= group;
        const url = await frontCover(group.id);
        if (url) return albumCard(group, url);
      }
    }
    return fallback && albumCard(fallback, null);
  },

  async search(query, page) {
    const result = await musicBrainz('release-group/', { query: freeQuery('releasegroup', query), limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
    return (result['release-groups'] ?? []).map((group) => albumCard(group));
  },
};

// Dónde salió una canción: primero discos de estudio oficiales, del más antiguo al más nuevo;
// luego directos y recopilatorios, después sencillos y al final lo no oficial.
function songReleases(recordings) {
  const rank = ({ status, 'release-group': group }) => {
    if (status && status !== 'Official') return 3;
    if (group['primary-type'] !== 'Album') return 2;
    return group['secondary-types']?.length ? 1 : 0;
  };
  return recordings
    .flatMap((recording) => (recording.releases ?? []).map((release) => ({ recording, release })))
    .filter(({ release }) => release['release-group']?.id)
    .sort((a, b) => rank(a.release) - rank(b.release) || (a.release.date || '9999').localeCompare(b.release.date || '9999'));
}
function songCard(recording, release, url) {
  const groupId = release['release-group'].id;
  const seconds = Math.round((recording.length ?? 0) / 1000);
  const track = parseInt(release.media?.[0]?.track?.[0]?.number, 10) || null;
  const creator = creditNames(recording);
  const info = async () => {
    const { year, genres } = await groupInfo(groupId);
    return {
      creator,
      year: year ?? yearOf(release.date),
      genres,
      album: release.title,
      track,
      duration: seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : null,
    };
  };
  return {
    title: recording.title,
    detail: joined([creator, release.title, track && `#${track}`, yearOf(release.date)]),
    url: url === undefined ? groupCover(groupId, 500) : url,
    thumb: groupCover(groupId, 250),
    info,
    variants: () => editions(groupId, info),
  };
}

const songs = {
  name: 'MusicBrainz',
  variantsLabel: 'Ediciones',

  async resolve(raw) {
    const { creator, title } = parseCreatorTitle(raw);
    const exact = `recording:${quoted(title)}`;
    const loose = `recording:(${withoutOperators(title)})`;
    const queries = creator
      ? [`${exact} AND artist:${quoted(creator)} AND primarytype:album AND status:official`, `${loose} AND artist:(${withoutOperators(creator)})`, exact]
      : [`${exact} AND primarytype:album AND status:official`, loose];
    for (const query of queries) {
      const { recordings = [] } = await musicBrainz('recording/', { query, limit: 50 });
      const sameTitle = recordings.filter((recording) => sameText(recording.title, title));
      const options = songReleases(sameTitle.length ? sameTitle : recordings.slice(0, 5));
      const groups = new Map();
      for (const option of options) {
        const id = option.release['release-group'].id;
        if (!groups.has(id)) groups.set(id, option);
      }
      for (const [id, { recording, release }] of [...groups].slice(0, 6)) {
        const url = await frontCover(id);
        if (url) return songCard(recording, release, url);
      }
      const fallback = options[0] && songCard(options[0].recording, options[0].release, null);
      if (fallback) return fallback;
    }
    return null;
  },

  async search(query, page) {
    const { recordings = [] } = await musicBrainz('recording/', { query: freeQuery('recording', query), limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
    const seen = new Set();
    return recordings.flatMap((recording) => {
      const release = songReleases([recording])[0]?.release;
      if (!release || seen.has(release['release-group'].id)) return [];
      seen.add(release['release-group'].id);
      return [songCard(recording, release)];
    });
  },
};

// Lee la página pública de búsqueda; si falla, deja el enlace a la búsqueda.
async function qobuzUrl(creator, title, isSong) {
  const searchUrl = `https://www.qobuz.com/es-es/search?q=${encodeURIComponent(joined([creator, title], ' '))}`;
  try {
    const html = (await requestUrl({ url: searchUrl })).text;
    const track = isSong && /data-track-id="(\d+)"/i.exec(html)?.[1];
    if (track) return `https://play.qobuz.com/track/${track}`;
    const album = /\/es-es\/album\/[^"'\s<>]+\/([a-z0-9]+)/i.exec(html)?.[1];
    if (album) return `https://play.qobuz.com/album/${album}`;
  } catch (error) {
    console.warn('Zettel Doto: Qobuz no responde', error);
  }
  return searchUrl;
}

/* Libros: Google Books (con clave) y Open Library */

const libraryCover = (id, size) => `https://covers.openlibrary.org/b/id/${id}-${size}.jpg`;

function libraryCard(doc) {
  const creator = (doc.author_name ?? []).join(', ');
  const info = async () => ({ creator, year: doc.first_publish_year ?? null });
  return {
    title: doc.title,
    detail: joined([creator, doc.first_publish_year]),
    url: doc.cover_i ? libraryCover(doc.cover_i, 'L') : null,
    thumb: doc.cover_i ? libraryCover(doc.cover_i, 'M') : null,
    info,
    variants: () => libraryEditions(doc.key, creator),
  };
}

async function libraryEditions(key, creator) {
  const { json } = await requestUrl({ url: `https://openlibrary.org${key}/editions.json?limit=100` });
  const seen = new Set();
  return (json.entries ?? []).flatMap((edition) =>
    (edition.covers ?? [])
      .filter((id) => id > 0 && !seen.has(id) && seen.add(id)) // los negativos son imágenes borradas
      .map((id) => ({
        title: edition.title ?? '',
        detail: joined([(edition.publishers ?? []).join(', '), edition.publish_date]),
        url: libraryCover(id, 'L'),
        thumb: libraryCover(id, 'M'),
        info: async () => ({ creator, year: yearOf(edition.publish_date) }),
        variants: null,
      }))
  );
}

async function openLibrary(raw, page = 1) {
  const { creator, title } = parseCreatorTitle(raw);
  const query = async (q) => {
    const params = new URLSearchParams({ q, limit: PAGE_SIZE, page, fields: 'key,title,author_name,first_publish_year,cover_i' });
    return (await requestUrl({ url: `https://openlibrary.org/search.json?${params}` })).json.docs ?? [];
  };
  let docs = await query(joined([title, creator], ' '));
  if (!docs.length && creator && page === 1) docs = await query(title);
  return docs.sort((a, b) => sameText(b.title, title) - sameText(a.title, title)).map(libraryCard);
}

async function googleBooks(raw, key) {
  if (!key) return [];
  const { creator, title } = parseCreatorTitle(raw);
  const params = new URLSearchParams({ q: `intitle:${quoted(title)}${creator ? ` inauthor:${quoted(creator)}` : ''}`, maxResults: PAGE_SIZE, printType: 'books', key });
  try {
    const { json } = await requestUrl({ url: `https://www.googleapis.com/books/v1/volumes?${params}` });
    const items = (json.items ?? []).sort((a, b) => sameText(b.volumeInfo.title, title) - sameText(a.volumeInfo.title, title));
    return items.map(({ volumeInfo: book }) => {
      const thumb = book.imageLinks?.thumbnail?.replace('http://', 'https://') ?? null;
      const author = (book.authors ?? []).join(', ');
      const year = yearOf(book.publishedDate);
      return {
        title: book.title,
        detail: joined([author, year]),
        url: thumb && `${thumb.replace('&edge=curl', '')}&fife=w480-h720`,
        thumb,
        info: async () => ({ creator: author, year }),
        variants: null,
      };
    });
  } catch (error) {
    console.warn('Zettel Doto: Google Books no responde', error);
    return [];
  }
}

const books = {
  name: 'Open Library',
  variantsLabel: 'Ediciones',

  async resolve(raw, keys) {
    const google = await googleBooks(raw, keys.google);
    const withCover = google.find((card) => card.url);
    if (withCover) return withCover;
    const library = await openLibrary(raw);
    return library.find((card) => card.url) ?? google[0] ?? library[0] ?? null;
  },

  async search(query, page, keys) {
    const google = page === 1 ? await googleBooks(query, keys.google) : [];
    const cards = google.length >= 5 ? google : [...google, ...(await openLibrary(query, page))];
    return cards.filter((card) => card.url);
  },
};

/* Cómics: Open Library da el año original; Google Books cubre lo que le falta */

const comics = {
  ...books,
  async resolve(raw, keys) {
    const library = await openLibrary(raw);
    const google = library.some((card) => card.url) ? [] : await googleBooks(raw, keys.google);
    const cards = [...library, ...google];
    return cards.find((card) => card.url) ?? cards[0] ?? null;
  },
  async search(query, page, keys) {
    return keys.comicvine && parseIssue(query) ? comicIssues.search(query, page, keys) : books.search(query, page, keys);
  },
};

/* Manga: AniList */

const ANILIST_QUERY = `query ($search: String, $page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(search: $search, type: MANGA, format_not: NOVEL, isAdult: false, sort: SEARCH_MATCH) {
      title { romaji english } startDate { year } genres coverImage { extraLarge large }
      staff(perPage: 8, sort: RELEVANCE) { edges { role node { name { full } } } }
    }
  }
}`;

const manga = {
  name: 'AniList',

  async resolve(raw) {
    return (await this.search(raw, 1))[0] ?? null;
  },

  async search(query, page) {
    const { json } = await requestUrl({
      url: 'https://graphql.anilist.co',
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ query: ANILIST_QUERY, variables: { search: parseCreatorTitle(query).title, page, perPage: PAGE_SIZE } }),
    });
    return json.data.Page.media.map((item) => {
      const authors = item.staff.edges.filter(({ role }) => /^(story|art|original (creator|story))\b/i.test(role)).map(({ node }) => node.name.full);
      const creator = [...new Set(authors)].join(', ');
      const year = item.startDate.year;
      return {
        title: item.title.english ?? item.title.romaji,
        detail: joined([creator, year]),
        url: item.coverImage.extraLarge,
        thumb: item.coverImage.large,
        info: async () => ({ creator, year, genres: item.genres.slice(0, 3) }),
        variants: null,
      };
    });
  },
};

/* Videojuegos: Steam y, si no está, Wikipedia con los datos de Wikidata */

const gameWords = (text) => plain(text).replace(/['’™®©]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const steamAsset = (id, name) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/${name}`;

async function wikiJson(site, params) {
  const query = new URLSearchParams({ format: 'json', formatversion: 2, ...params });
  const { json } = await requestUrl({ url: `https://${site}.org/w/api.php?${query}`, headers: { 'User-Agent': USER_AGENT } });
  if (json.error) throw new Error(json.error.info);
  return json;
}

const claimValues = (entity, property) => (entity?.claims?.[property] ?? []).map((claim) => claim.mainsnak.datavalue?.value).filter(Boolean);

function firstYear(entity) {
  const isEarlyAccess = (claim) => claim.qualifiers?.P3831?.some((role) => role.datavalue?.value.id === 'Q17042291');
  const released = (entity?.claims?.P577 ?? []).filter((claim) => !isEarlyAccess(claim));
  const years = released.map((claim) => yearOf(claim.mainsnak.datavalue?.value.time)).filter(Boolean);
  return years.length ? Math.min(...years) : null;
}

// Steam da la fecha en que el juego llegó a Steam; Wikidata sabe cuándo salió de verdad.
async function originalYear(steamId) {
  try {
    const found = await wikiJson('www.wikidata', { action: 'query', list: 'search', srsearch: `haswbstatement:P1733=${steamId}`, srlimit: 1 });
    const id = found.query.search[0]?.title;
    if (!id) return null;
    return firstYear((await wikiJson('www.wikidata', { action: 'wbgetentities', ids: id, props: 'claims' })).entities[id]);
  } catch (error) {
    console.warn('Zettel Doto: Wikidata no responde', error);
    return null;
  }
}

function steamCard({ id, name, tiny_image: small }) {
  return {
    title: name,
    detail: 'Steam',
    url: steamAsset(id, 'library_600x900.jpg'),
    thumb: steamAsset(id, 'library_600x900.jpg'),
    spareThumb: small,
    variants: null,
    info: async () => {
      const [{ json }, original] = await Promise.all([
        requestUrl({ url: `https://store.steampowered.com/api/appdetails?appids=${id}&l=spanish&cc=ES` }),
        originalYear(id),
      ]);
      const data = json[id]?.data ?? {};
      return {
        creator: (data.developers ?? []).join(', '),
        year: Math.min(original ?? Infinity, yearOf(data.release_date?.date) ?? Infinity) || null,
        genres: (data.genres ?? []).slice(0, 3).map((genre) => genre.description),
        link: `https://store.steampowered.com/app/${id}`,
        spareUrl: data.header_image,
      };
    },
  };
}

// Primero los títulos exactos; fuera bandas sonoras y demos, salvo que se pidan.
async function steamGames(title) {
  const { json } = await requestUrl({ url: `https://store.steampowered.com/api/storesearch/?${new URLSearchParams({ term: title, l: 'spanish', cc: 'ES' })}` });
  const wanted = gameWords(title);
  const extras = /soundtrack|banda sonora|\bdemo\b/i;
  const exact = (game) => gameWords(game.name).join(' ') === wanted.join(' ');
  return (json.items ?? [])
    .filter((game) => game.type === 'app' && (extras.test(title) || !extras.test(game.name)))
    .map((game) => ({ game, matches: wanted.every((word) => gameWords(game.name).includes(word)) }))
    .sort((a, b) => b.matches - a.matches || exact(b.game) - exact(a.game));
}

async function wikiGames(title, offset = 0) {
  const { query } = await wikiJson('en.wikipedia', {
    action: 'query',
    generator: 'search',
    gsrsearch: `${title} video game`,
    gsrlimit: 10,
    gsroffset: offset,
    prop: 'pageimages|pageprops',
    piprop: 'thumbnail',
    pithumbsize: 500,
    pilicense: 'any',
    pilimit: 10,
    ppprop: 'wikibase_item',
  });
  const pages = (query?.pages ?? []).filter((page) => page.pageprops?.wikibase_item).sort((a, b) => a.index - b.index);
  if (!pages.length) return [];
  const { entities } = await wikiJson('www.wikidata', { action: 'wbgetentities', ids: pages.map((page) => page.pageprops.wikibase_item).join('|'), props: 'claims' });
  return pages.flatMap((page) => {
    const entity = entities[page.pageprops.wikibase_item];
    const year = firstYear(entity);
    // Un juego tiene plataforma y fecha; así quedan fuera sagas, estudios y personajes.
    if (!year || !claimValues(entity, 'P400').length) return [];
    return [
      {
        title: page.title.replace(/ \([^)]*video game\)$/, ''),
        detail: joined([year, 'Wikipedia']),
        url: page.thumbnail?.source ?? null,
        thumb: page.thumbnail?.source ?? null,
        info: () => wikiGameInfo(entity, year),
        variants: null,
      },
    ];
  });
}

async function wikiGameInfo(entity, year) {
  const studios = claimValues(entity, 'P178').map((value) => value.id);
  const genres = claimValues(entity, 'P136').map((value) => value.id).slice(0, 3);
  const ids = [...new Set([...studios, ...genres])];
  if (!ids.length) return { year };
  const { entities } = await wikiJson('www.wikidata', { action: 'wbgetentities', ids: ids.join('|'), props: 'labels', languages: 'es|en|mul' });
  const label = (id) => {
    const { es, en, mul } = entities[id]?.labels ?? {};
    return (es ?? en ?? mul)?.value;
  };
  const genreName = (id) => label(id)?.replace(/^videojuegos? (de )?/i, '').replace(/^\p{L}/u, (letter) => letter.toUpperCase());
  return { creator: joined(studios.map(label), ', '), year, genres: genres.map(genreName).filter(Boolean) };
}

const games = {
  name: 'Steam',

  async resolve(raw) {
    const { title } = parseTitleYear(raw);
    const best = (await steamGames(title))[0];
    if (best?.matches) return steamCard(best.game);
    const wiki = await wikiGames(title);
    const exact = (card) => gameWords(card.title).join(' ') === gameWords(title).join(' ');
    return wiki.find((card) => card.url && exact(card)) ?? wiki.find((card) => card.url) ?? wiki[0] ?? null;
  },

  // La primera página es de Steam; «Cargar más» sigue con Wikipedia.
  async search(query, page) {
    const { title } = parseTitleYear(query);
    if (page > 1) return (await wikiGames(title, (page - 2) * 10)).filter((card) => card.url);
    const found = await steamGames(title);
    const wiki = found[0]?.matches ? [] : await wikiGames(title);
    return [...wiki.filter((card) => card.url), ...found.map(({ game }) => steamCard(game))];
  },
};

/* Números sueltos de cómic: Comic Vine */

// "Autor - Serie #7 (2012)": en el nombre de la nota no cabe «#», así que también vale «nº 7».
function parseIssue(raw) {
  const { year } = parseTitleYear(raw);
  const { creator, title } = parseCreatorTitle(raw);
  const match = /^(.+?)\s*(?:#|\bn\.?\s?[º°]|\bn[uú]m\.?)\s*(\d+(?:\.\d+)?)$/iu.exec(title);
  return match && { creator, series: match[1].trim(), number: match[2], year };
}

async function comicVine(path, params, key) {
  const query = new URLSearchParams({ api_key: key, format: 'json', ...params });
  const { json } = await requestUrl({ url: `https://comicvine.gamespot.com/api/${path}/?${query}`, headers: { 'User-Agent': USER_AGENT } });
  if (json.status_code !== 1) throw Object.assign(new Error(json.error), { status: json.status_code === 100 ? 401 : null });
  return json.results;
}

const seriesWords = (text) => gameWords(text).filter((word) => word !== 'the').join(' ');

function issueCard(issue, volume, key) {
  return {
    title: `${volume.name} #${issue.issue_number}`,
    detail: joined([yearOf(issue.cover_date), volume.publisher?.name, volume.start_year && `serie de ${volume.start_year}`]),
    url: issue.image?.super_url ?? issue.image?.original_url ?? null,
    thumb: issue.image?.small_url ?? issue.image?.super_url ?? null,
    info: async () => {
      const { person_credits: people } = await comicVine(`issue/4000-${issue.id}`, { field_list: 'person_credits' }, key);
      const named = (job) => (people ?? []).filter(({ role }) => job.test(role ?? '')).map(({ name }) => name);
      const authors = [...named(/\bwriter\b/i), ...named(/\b(artist|penciler|penciller)\b/i)];
      return {
        creator: [...new Set(authors)].join(', '),
        year: yearOf(issue.store_date) ?? yearOf(issue.cover_date),
        series: volume.name,
        number: Number(issue.issue_number) || issue.issue_number,
        link: issue.site_detail_url,
      };
    },
    variants: null,
  };
}

// Ese número en cada serie que se llame así; primero el nombre exacto y las series más largas.
async function findIssues({ series, number, year }, page, key) {
  const volumes = await comicVine('search', { resources: 'volume', query: series, limit: 100, page, field_list: 'id,name,start_year,publisher,count_of_issues' }, key);
  if (!volumes.length) return [];
  const byId = new Map(volumes.map((volume) => [volume.id, volume]));
  const issues = await comicVine('issues', {
    filter: `volume:${[...byId.keys()].join('|')},issue_number:${number}`,
    field_list: 'id,issue_number,cover_date,store_date,image,volume,site_detail_url',
  }, key);
  const size = ({ volume }) => volume.count_of_issues ?? 0;
  return issues
    .filter((issue) => byId.has(issue.volume.id))
    .map((issue) => {
      const volume = byId.get(issue.volume.id);
      return {
        volume,
        card: issueCard(issue, volume, key),
        exact: seriesWords(volume.name) === seriesWords(series),
        sameYear: !year || [yearOf(volume.start_year), yearOf(issue.cover_date), yearOf(issue.store_date)].includes(year),
      };
    })
    .sort((a, b) => b.exact - a.exact || b.sameYear - a.sameYear || size(b) - size(a));
}

const comicIssues = {
  name: 'Comic Vine',
  key: 'comicvine',

  // Si se dice el autor, tiene que haber trabajado en ese número; si no cuadra ninguno, se elige a mano.
  async resolve(raw, keys) {
    const wanted = parseIssue(raw);
    const found = (await findIssues(wanted, 1, keys.comicvine)).filter(({ exact, sameYear }) => exact && sameYear);
    if (!wanted.creator) return found[0]?.card ?? null;
    for (const { card } of found.slice(0, 12)) {
      const info = await card.info();
      if (plain(info.creator).includes(plain(wanted.creator))) return { ...card, info: async () => info };
    }
    return null;
  },

  async search(query, page, keys) {
    const wanted = parseIssue(query);
    if (!wanted) return comics.search(query, page, keys);
    return (await findIssues(wanted, page, keys.comicvine)).map(({ card }) => card).filter((card) => card.url);
  },
};

/* Cine y series: TMDB */

const POSTERS = 'https://image.tmdb.org/t/p';

// Las claves v3 van como parámetro; los tokens v4 llevan puntos y van en la cabecera.
async function tmdb(path, params, key) {
  const isToken = key.includes('.');
  const query = new URLSearchParams({ ...params, ...(isToken ? {} : { api_key: key }) });
  return (await requestUrl({ url: `https://api.themoviedb.org/3/${path}?${query}`, headers: isToken ? { Authorization: `Bearer ${key}` } : {} })).json;
}

function filmCard(film, key) {
  const path = `${film.type}/${film.id}`;
  const info = async () => {
    const data = await tmdb(path, { append_to_response: 'credits', language: 'es-ES' }, key);
    const people = film.type === 'tv' ? (data.created_by ?? []) : (data.credits?.crew ?? []).filter((person) => person.job === 'Director');
    return {
      creator: people.map((person) => person.name).join(', '),
      year: yearOf(data.release_date || data.first_air_date),
      genres: (data.genres ?? []).slice(0, 3).map((genre) => genre.name),
    };
  };
  return {
    title: film.title,
    detail: joined([yearOf(film.date), film.type === 'tv' ? 'Serie' : 'Cine']),
    url: film.poster && `${POSTERS}/w500${film.poster}`,
    thumb: film.poster && `${POSTERS}/w200${film.poster}`,
    info,
    // Primero en español, luego en inglés y al final los que no tienen texto.
    variants: async () => {
      const rank = (poster) => ['es', 'en'].indexOf(poster.iso_639_1) + 1 || 3;
      const { posters = [] } = await tmdb(`${path}/images`, { include_image_language: 'es,en,null' }, key);
      return posters
        .sort((a, b) => rank(a) - rank(b) || b.vote_average - a.vote_average)
        .map((poster) => ({
          title: film.title,
          detail: poster.iso_639_1?.toUpperCase() ?? 'Sin texto',
          url: `${POSTERS}/w500${poster.file_path}`,
          thumb: `${POSTERS}/w200${poster.file_path}`,
          info,
          variants: null,
        }));
    },
  };
}

// Cine y series a la vez: primero los títulos exactos y después los más populares.
async function searchFilms(title, year, page, key) {
  const search = async (type) => {
    const params = { query: title, include_adult: 'false', page };
    if (year) params[type === 'movie' ? 'year' : 'first_air_date_year'] = year;
    const { results = [] } = await tmdb(`search/${type}`, params, key);
    return results.map((raw) => ({
      id: raw.id,
      type,
      title: raw.title ?? raw.name ?? '',
      date: raw.release_date || raw.first_air_date,
      poster: raw.poster_path,
      popularity: raw.popularity ?? 0,
    }));
  };
  const found = (await Promise.all([search('movie'), search('tv')])).flat();
  return found
    .sort((a, b) => sameText(b.title, title) - sameText(a.title, title) || b.popularity - a.popularity)
    .map((film) => filmCard(film, key));
}

const films = {
  name: 'TMDB',
  variantsLabel: 'Pósteres',
  key: 'tmdb',

  async resolve(raw, keys) {
    const { title, year } = parseTitleYear(raw);
    let cards = await searchFilms(title, year, 1, keys.tmdb);
    if (!cards.length && year) cards = await searchFilms(title, null, 1, keys.tmdb);
    if (!cards.length && title.includes(' - ')) cards = await searchFilms(parseCreatorTitle(title).title, year, 1, keys.tmdb);
    return cards.find((card) => card.url) ?? cards[0] ?? null;
  },

  async search(query, page, keys) {
    const { title, year } = parseTitleYear(query);
    return (await searchFilms(title, year, page, keys.tmdb)).filter((card) => card.url);
  },
};

const KINDS = {
  libro: { label: 'Libro', source: books, example: 'Bob Doto - A System for Writing' },
  cómic: { label: 'Cómic', source: comics, example: 'Alan Moore - Watchmen, o Saga #7 para un número suelto' },
  manga: { label: 'Manga', source: manga, example: 'Akira' },
  disco: { label: 'Disco', source: albums, example: 'Radiohead - OK Computer', qobuz: true },
  canción: { label: 'Canción', source: songs, example: 'Radiohead - Karma Police', qobuz: true },
  película: { label: 'Película o serie', source: films, example: 'Blade Runner (1982)' },
  videojuego: { label: 'Videojuego', source: games, example: 'Hollow Knight' },
};

// Un cómic con número se busca como número suelto, no como libro.
const sourceFor = (kind, title) => (kind === 'cómic' && parseIssue(title) ? comicIssues : KINDS[kind].source);

const isEmpty = (value) => value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length);

// Pone la portada al principio de la nota, o cambia la que hubiera.
function placeCover(text, name, previous) {
  const embed = `![[${name}|200]]`;
  if (previous && text.includes(`![[${previous}`)) return text.replace(/!\[\[([^\]|]+)(\|[^\]]*)?\]\]/g, (all, target) => (target === previous ? embed : all));
  if (text.includes(`![[${name}`)) return text;
  const head = /^---\n[\s\S]*?\n---\n/.exec(text)?.[0] ?? '';
  return `${head}\n${embed}\n${text.slice(head.length)}`;
}
