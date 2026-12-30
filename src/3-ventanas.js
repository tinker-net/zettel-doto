/* ---------- Ventanas ---------- */

class PromptModal extends Modal {
  constructor(app, { title, hint, placeholder }) {
    super(app);
    this.options = { title, hint, placeholder };
    this.result = new Promise((resolve) => (this.resolve = resolve));
  }

  onOpen() {
    const { title, hint, placeholder } = this.options;
    this.titleEl.setText(title);
    if (hint) this.contentEl.createEl('p', { text: hint, cls: 'setting-item-description' });
    const input = this.contentEl.createEl('input', { type: 'text', placeholder: placeholder ?? '' });
    input.style.width = '100%';
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      this.resolve(input.value.trim());
      this.close();
    });
    input.focus();
  }

  onClose() {
    this.contentEl.empty();
    this.resolve(null);
  }
}

class PickerModal extends SuggestModal {
  constructor(app, { placeholder, items, instructions }) {
    super(app);
    this.items = items;
    this.limit = 200;
    this.setPlaceholder(placeholder);
    if (instructions) this.setInstructions(instructions);
    this.scope.register(['Shift'], 'Enter', (event) => {
      this.chooser.useSelectedItem(event);
      return false;
    });
    this.result = new Promise((resolve) => (this.resolve = resolve));
  }

  getSuggestions(query) {
    const words = plain(query).split(/\s+/).filter(Boolean);
    return this.items.filter((item) => {
      const text = plain(`${item.label} ${item.detail ?? ''}`);
      return words.every((word) => text.includes(word));
    });
  }

  renderSuggestion(item, el) {
    el.createDiv({ text: item.label });
    if (item.detail) el.createEl('small', { text: item.detail, cls: 'setting-item-description' });
  }

  onChooseSuggestion(item, event) {
    this.resolve({ item, shift: Boolean(event?.shiftKey) });
  }

  onClose() {
    super.onClose?.();
    setTimeout(() => this.resolve(null), 0); // Obsidian cierra la ventana antes de avisar de la elección
  }
}

// Cuadrícula de portadas: buscar a mano, cargar más y ver las ediciones de una obra.
class CoverModal extends Modal {
  constructor(app, { source, query, keys, onPick }) {
    super(app);
    Object.assign(this, { source, query, keys, onPick, page: 1, turn: 0 });
  }

  onOpen() {
    this.titleEl.setText('Elige la ficha');
    new Setting(this.contentEl)
      .setName(`Buscar en ${this.source.name}`)
      .addText((text) => {
        text.setValue(this.query).onChange((value) => (this.query = value));
        text.inputEl.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && !event.isComposing) this.search();
        });
      })
      .addButton((button) => button.setButtonText('Buscar').setCta().onClick(() => this.search()));
    this.status = this.contentEl.createEl('p', { cls: 'setting-item-description' });
    this.grid = this.contentEl.createDiv();
    Object.assign(this.grid.style, { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: '0.75rem' });
    new Setting(this.contentEl).addButton((button) => {
      this.more = button.setButtonText('Cargar más').onClick(() => this.load(++this.page));
    });
    this.search();
  }

  onClose() {
    this.turn++;
    this.contentEl.empty();
  }

  search() {
    if (!this.query.trim()) return;
    this.page = 1;
    this.load(1);
  }

  load(page) {
    return this.show(() => this.source.search(this.query.trim(), page, this.keys), page === 1, true);
  }

  // Si mientras carga se pide otra cosa, el resultado antiguo se descarta.
  async show(fetchCards, clear, canLoadMore) {
    const turn = ++this.turn;
    if (clear) {
      this.grid.empty();
      this.shown = new Set();
    }
    this.status.setText('Buscando…');
    this.more.setDisabled(true);
    try {
      const cards = await fetchCards();
      if (turn !== this.turn) return;
      cards.forEach((card) => this.addCard(card));
      this.status.setText(cards.length ? '' : 'No hay resultados. Prueba con el título original o con menos palabras.');
      this.more.setDisabled(!canLoadMore || !cards.length);
    } catch (error) {
      if (turn === this.turn) this.status.setText(`No he podido buscar: ${error.message}`);
    }
  }

  addCard(card) {
    if (this.shown.has(card.thumb)) return;
    this.shown.add(card.thumb);
    const cell = this.grid.createDiv();
    cell.style.textAlign = 'center';
    const image = cell.createEl('img', { attr: { src: card.thumb, alt: card.title } });
    Object.assign(image.style, { width: '100%', borderRadius: '4px', cursor: 'pointer' });
    image.addEventListener('error', () => {
      if (card.spareThumb && image.src !== card.spareThumb) image.src = card.spareThumb;
      else cell.remove(); // la fuente no tiene esa portada
    });
    image.addEventListener('click', () => {
      this.close();
      this.onPick(card);
    });
    cell.createEl('small', { text: joined([card.title, card.detail], ' — '), cls: 'setting-item-description' });
    if (!card.variants) return;
    const link = cell.createEl('a', { text: this.source.variantsLabel, href: '#' });
    Object.assign(link.style, { display: 'block', fontSize: 'var(--font-ui-smaller)' });
    link.addEventListener('click', (event) => {
      event.preventDefault();
      this.show(card.variants, true, false);
    });
  }
}

function readCulturetaKeys(json) {
  let saved;
  try {
    saved = JSON.parse(json).apiKeys ?? {};
  } catch {
    throw new Error('ese archivo no es un data.json válido.');
  }
  const keys = { tmdb: saved.tmdbApiKey, google: saved.googleBooksApiKey };
  return Object.fromEntries(Object.entries(keys).filter(([, value]) => value));
}

const AGENDA = 'zettel-doto-agenda';

// Reparte las tareas como las mira Doto: lo de hoy (y lo atrasado), lo que viene y lo que no tiene día.
function agendaSections(tasks, today) {
  return [
    { title: 'Hoy', tasks: tasks.filter(({ day }) => day && day <= today), empty: 'Nada para hoy.' },
    { title: 'Próximos días', tasks: tasks.filter(({ day }) => day > today) },
    { title: 'Sin fecha', tasks: tasks.filter(({ day }) => !day) },
  ];
}

const shortDay = (day) => new Date(day + 'T12:00').toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' });

class AgendaView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.turn = 0;
  }

  getViewType() {
    return AGENDA;
  }

  getDisplayText() {
    return 'Agenda';
  }

  getIcon() {
    return 'calendar-check';
  }

  async onOpen() {
    const later = debounce(() => this.plugin.run(() => this.refresh()), 500, true);
    for (const event of ['modify', 'delete', 'rename']) {
      this.registerEvent(this.app.vault.on(event, (file) => (this.plugin.hasTasks(file) || event !== 'modify') && later()));
    }
    await this.refresh();
  }

  async refresh() {
    const turn = ++this.turn;
    const [tasks, closing] = await Promise.all([this.plugin.findTasks(), this.plugin.lastClosing()]);
    if (turn !== this.turn) return;
    const today = isoDay(new Date());
    this.contentEl.empty();
    if (closing) {
      this.addHeading('Al cerrar el ' + shortDay(closing.file.basename));
      this.addLink(this.contentEl.createEl('p'), closing.text, () => this.plugin.openNote(closing.file));
    }
    for (const section of agendaSections(tasks, today)) {
      if (!section.tasks.length && !section.empty) continue;
      this.addHeading(section.title);
      if (!section.tasks.length) this.contentEl.createEl('p', { text: section.empty, cls: 'setting-item-description' });
      section.tasks.forEach((task) => this.addTask(task, today));
    }
  }

  addHeading(text) {
    const heading = this.contentEl.createEl('h6', { text });
    heading.style.margin = '1.2em 0 0.5em';
  }

  addLink(parent, text, action) {
    const link = parent.createEl('a', { text, href: '#' });
    Object.assign(link.style, { color: 'inherit', textDecoration: 'none' });
    link.addEventListener('click', (event) => {
      event.preventDefault();
      this.plugin.run(action);
    });
    return link;
  }

  addTask(task, today) {
    const { plugin } = this;
    const row = this.contentEl.createDiv();
    Object.assign(row.style, { display: 'flex', gap: '0.5em', alignItems: 'baseline', marginBottom: '0.5em' });
    const box = row.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Hecha' } });
    box.style.flexShrink = '0';
    box.addEventListener('change', () => plugin.run(async () => { await plugin.finishTask(task); await this.refresh(); }));
    const body = row.createDiv();
    this.addLink(body, joined([task.time, task.text], ' '), () => plugin.goToTask(task));
    const detail = body.createEl('small', { cls: 'setting-item-description' });
    detail.style.display = 'block';
    if (!plugin.isDiary(task.file)) detail.createSpan({ text: task.file.basename.slice(PREFIX.proyecto.length) + ' · ' });
    const label = !task.day ? 'poner día' : task.day === today ? 'hoy' : shortDay(task.day);
    const day = this.addLink(detail, label, async () => { await plugin.moveTask(task); await this.refresh(); });
    if (task.day && task.day < today) day.style.color = 'var(--text-error)';
    day.setAttribute('aria-label', 'Cambiar de día');
  }
}

class ZettelSettingTab extends PluginSettingTab {
  display() {
    this.containerEl.empty();
    this.addSetup();
    if (this.app.plugins?.manifests?.cultureta) this.addImport();
    this.addKey('tmdb', 'Clave de TMDB', 'Necesaria para películas y series. Vale la clave v3 o el token v4.');
    this.addKey('google', 'Clave de Google Books', 'Opcional. Mejora los libros en español; sin ella se usa Open Library.');
    this.addKey('comicvine', 'Clave de Comic Vine', 'Necesaria para números sueltos de cómic, como «Saga #7». Los tomos no la usan.');
  }

  addSetup() {
    new Setting(this.containerEl)
      .setName('Configuración automática')
      .setDesc('Prepara carpetas, plantillas, notas diarias y adjuntos. No cambia lo que ya tengas elegido.')
      .addButton((button) => button.setButtonText('Configurar').onClick(() => this.plugin.run(() => this.plugin.configure(true))));
    new Setting(this.containerEl)
      .setName('Ocultar las carpetas de apoyo')
      .setDesc(`Quita ${DIARY} y ${RESOURCES} del explorador. Las notas siguen ahí.`)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.data.hidden.length > 0).onChange(async (value) => {
          this.plugin.data.hidden = value ? [DIARY, RESOURCES] : [];
          this.plugin.hideSupportFolders();
          await this.plugin.saveData(this.plugin.data);
        })
      );
  }

  // Copia solo las claves que usa este plugin del data.json de Cultureta.
  addImport() {
    const setting = new Setting(this.containerEl)
      .setName('Importar claves de Cultureta')
      .setDesc('Elige el archivo data.json de la carpeta del plugin Cultureta.');
    const input = setting.controlEl.createEl('input', { type: 'file', attr: { accept: '.json' } });
    input.addEventListener('change', () =>
      this.plugin.run(async () => {
        const found = readCulturetaKeys(await input.files[0].text());
        const names = Object.keys(found);
        if (!names.length) return void new Notice('Ese archivo no tiene claves de TMDB ni de Google Books.');
        Object.assign(this.plugin.data.keys, found);
        await this.plugin.saveData(this.plugin.data);
        this.display();
        new Notice(`Claves importadas: ${names.map((id) => ({ tmdb: 'TMDB', google: 'Google Books' })[id]).join(' y ')}.`);
      })
    );
  }

  addKey(id, name, description) {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(description)
      .addText((text) => {
        text.inputEl.type = 'password';
        text.setValue(this.plugin.data.keys[id] ?? '').onChange(async (value) => {
          this.plugin.data.keys[id] = value.trim();
          await this.plugin.saveData(this.plugin.data);
        });
      });
  }
}
