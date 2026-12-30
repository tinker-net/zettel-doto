const { Plugin, ItemView, PluginSettingTab, Setting, Modal, SuggestModal, Notice, MarkdownView, normalizePath, requestUrl, debounce } = require('obsidian');

const DIARY = '_diario'; // si las notas diarias ya tienen carpeta, se usa esa
const RESOURCES = '_recursos';
const TEMPLATES = RESOURCES + '/Plantillas';
const INDEX = 'Índice';
const REVIEW_DAYS = 7;
const SLEEP_DAYS = 90;
const PREFIX = { referencia: 'Ref - ', hub: 'Hub - ', estructura: 'Estructura - ', proyecto: 'Proyecto - ' };

// Plantillas de partida. Se copian a _recursos/Plantillas y desde ahí se pueden editar.
const DEFAULT_TEMPLATES = {
  principal: '{{cursor}}\n\nViene de: {{viene}}\n\n## Ver también\n\n## Fuente\n\n{{fuente}}\n\n## Usada en\n',
  referencia: '---\ntipo: {{tipo}}\nautor:\naño:\n---\n\n## Apuntes\n\n%% Página o minuto · qué dice · tema. Marca con ZK lo que quieras convertir en idea. %%\n\n- {{cursor}}\n',
  hub: '## Por dónde entrar\n\n{{cursor}}\n',
  estructura: '{{cursor}}\n\n## Ideas en orden\n',
  proyecto: '**Para otros:** {{cursor}}\n\n**Para mí:** \n\n**Fecha límite:** \n\n## Qué falta\n\n- [ ] \n\n## Registro\n\n### {{fecha}}\n\n- \n',
  diario: '## Cierre del día\n\n\n\n## Registro\n\n- \n',
};

/* ---------- Códigos (folgezettel) ---------- */

const ID_PATTERN = /^(\d+\.\d+(?:[a-z]+(?:\d+[a-z]+)*\d*)?)(?= )/;

const getId = (basename) => ID_PATTERN.exec(basename)?.[1] ?? null;

function lettersToNumber(letters) {
  return [...letters].reduce((total, char) => total * 26 + char.charCodeAt(0) - 96, 0);
}

function numberToLetters(number) {
  let letters = '';
  for (let n = number; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(97 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

// Siguiente rama libre: 1.2 -> 1.2a, 1.2a -> 1.2a1, 1.2a1 -> 1.2a1a
function nextBranch(id, ids) {
  const addLetter = /\d$/.test(id);
  const suffix = addLetter ? /^[a-z]+$/ : /^\d+$/;
  const used = ids
    .filter((other) => other.startsWith(id) && suffix.test(other.slice(id.length)))
    .map((other) => (addLetter ? lettersToNumber(other.slice(id.length)) : Number(other.slice(id.length))));
  const next = Math.max(0, ...used) + 1;
  return id + (addLetter ? numberToLetters(next) : next);
}

const sectionOf = (id) => Number(id.split('.')[0]);

function nextInSection(section, ids) {
  const used = ids.filter((id) => sectionOf(id) === section).map((id) => parseInt(id.split('.')[1], 10));
  return `${section}.${Math.max(0, ...used) + 1}`;
}

const nextSection = (ids) => `${Math.max(0, ...ids.map(sectionOf)) + 1}.1`;

/* ---------- Texto ---------- */

const plain = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const cleanTitle = (text) =>
  text.replace(/[\\/:*?"<>|#^[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 150).replace(/[. ]+$/, '');

const isPending = (line) => /(^|\s)ZK(?=\s|$|[.,:;])/.test(line);
const isSleeping = (line) => /(^|\s)ZK-dormida(?=\s|$)/.test(line);
const withoutMark = (line) => line.replace(/(^|\s)ZK(-dormida)?(?=\s|$|[.,:;])[.,:;]?/, '$1').replace(/\s+$/, '');
const captureText = (line) => withoutMark(line).replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[.\]\s+)?/, '').trim();

// Añade una línea al final de una sección; si la sección no existe, la crea.
function addUnder(content, heading, line) {
  const lines = content.split('\n');
  const start = lines.findIndex((text) => text.trim() === heading);
  if (start === -1) return `${content.trimEnd()}\n\n${heading}\n\n${line}\n`;
  let end = lines.findIndex((text, i) => i > start && /^#{1,2} /.test(text));
  if (end === -1) end = lines.length;
  let last = end - 1;
  while (last > start && !lines[last].trim()) last--;
  const added = last === start ? ['', line] : [line];
  if (end < lines.length && lines[last + 1]?.trim()) added.push('');
  lines.splice(last + 1, 0, ...added);
  return lines.join('\n').trimEnd() + '\n';
}

// En un hub las entradas van en el orden de sus códigos y cada una dice a dónde lleva (6.3).
function addToHub(content, id, line) {
  const lines = content.split('\n');
  const at = lines.findIndex((text) => {
    const other = getId(/^- \[\[([^\]|]+)/.exec(text)?.[1] ?? '');
    return other && other.localeCompare(id, 'es', { numeric: true }) > 0;
  });
  if (at === -1) return addUnder(content, '## Por dónde entrar', line);
  lines.splice(at, 0, line);
  return lines.join('\n');
}

function addToIndex(content, keyword, link) {
  const entries = content.split('\n').filter((line) => line.startsWith('- '));
  const rest = content.split('\n').filter((line) => !line.startsWith('- ')).join('\n').trimEnd();
  const position = entries.findIndex((line) => plain(line).startsWith(`- ${plain(keyword)}: `));
  if (position === -1) entries.push(`- ${keyword}: ${link}`);
  else if (!entries[position].includes(link)) entries[position] += `; ${link}`;
  entries.sort((a, b) => a.localeCompare(b, 'es'));
  return `${rest ? rest + '\n\n' : ''}${entries.join('\n')}\n`;
}

/* ---------- Tareas (capítulo 9) ----------
 *
 * Una tarea es una casilla en la nota del día o en un proyecto, con el día en que se piensa hacer:
 *   - [ ] Dentista @2027-01-15 17:00
 */

const CLOSING = '## Cierre del día';
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const DAY_WORD = /(^|\s)@(\p{L}+|\d{1,2}\/\d{1,2}(?:\/\d{4}|\/\d{2})?)(?=\s|$)/gu;

const isTask = (line) => /^\s*(?:[-*+]|\d+\.)\s+\[ \]\s+\S/.test(line);
const isoDay = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');

// "viernes", "mañana" o "15/1" -> 2027-01-15, contando desde el día base. Si no es un día, null.
function resolveDay(word, base) {
  const inDays = (days) => isoDay(new Date(base.getFullYear(), base.getMonth(), base.getDate() + days));
  const name = plain(word);
  const near = ['hoy', 'manana', 'pasado'].indexOf(name);
  if (near !== -1) return inDays(near);
  const weekday = WEEKDAYS.indexOf(name);
  if (weekday !== -1) return inDays((weekday - base.getDay() + 7) % 7 || 7);
  const [day, month, year] = word.split('/').map(Number);
  if (!month) return null;
  const build = (fullYear) => new Date(fullYear, month - 1, day);
  let date = build(year ? (year < 100 ? 2000 + year : year) : base.getFullYear());
  if (date.getDate() !== day || date.getMonth() !== month - 1) return null;
  if (!year && isoDay(date) < isoDay(base)) date = build(base.getFullYear() + 1);
  return isoDay(date);
}

const withRealDays = (line, base) =>
  isTask(line) ? line.replace(DAY_WORD, (all, before, word) => { const day = resolveDay(word, base); return day ? before + '@' + day : all; }) : line;

function parseTask(line) {
  if (!isTask(line)) return null;
  const match = /(?:^|\s)@(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?(?=\s|$)/.exec(line);
  if (!match) return { day: '', time: '', text: captureText(line) };
  return { day: match[1], time: match[2]?.padStart(5, '0') ?? '', text: captureText(line.replace(match[0], '')) };
}

function closingOf(content) {
  const after = content.split(CLOSING + '\n')[1];
  return after ? after.split(/^#{1,2} /m)[0].replace(/\s+/g, ' ').trim() : '';
}
