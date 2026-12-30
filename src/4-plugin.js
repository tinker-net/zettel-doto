/* ---------- Plugin ---------- */

module.exports = class ZettelDotoPlugin extends Plugin {
  async onload() {
    const saved = await this.loadData();
    // Las versiones anteriores a la 1.6 ocultaban siempre las dos carpetas.
    this.data = Object.assign({ lastReview: 0, lastSleepReview: 0, keys: {}, hidden: saved ? [DIARY, RESOURCES] : [], configured: false }, saved);
    this.hideSupportFolders();
    this.register(() => this.folderStyle?.remove());

    this.addButton('lightbulb', 'principal', 'Nota principal', () => this.newMain());
    this.addButton('link', 'conectar', 'Conectar con otra idea', () => this.connect());
    this.addButton('book-open', 'referencia', 'Nota de referencia', () => this.newReference());
    this.addButton('signpost', 'hub', 'Hub', () => this.openGroup('hub'));
    this.addButton('list-tree', 'estructura', 'Nota de estructura', () => this.openGroup('estructura'));
    this.addButton('key-round', 'indice', 'Índice de palabras clave', () => this.openIndex());
    this.addButton('target', 'proyecto', 'Proyecto', () => this.openProject());
    this.addButton('inbox', 'repasar', 'Repasar notas fugaces (ZK)', () => this.review(false));
    this.registerView(AGENDA, (leaf) => new AgendaView(leaf, this));
    this.addButton('calendar-check', 'agenda', 'Agenda', () => this.openAgenda());
    this.addCommand({ id: 'dormidas', name: 'Repasar notas dormidas', callback: () => this.run(() => this.review(true)) });

    this.addCommand({ id: 'completar-ficha', name: 'Completar ficha de la referencia', callback: () => this.run(() => this.enrichActive(false)) });
    this.addCommand({ id: 'elegir-ficha', name: 'Elegir otra ficha para la referencia', callback: () => this.run(() => this.enrichActive(true)) });
    this.addSettingTab(new ZettelSettingTab(this.app, this));

    this.registerEvent(this.app.workspace.on('editor-change', (editor, view) => this.fixDays(editor, view.file)));
    this.app.workspace.onLayoutReady(() => this.run(() => this.prepare()));
  }

  // Oculta en el explorador las carpetas de apoyo. Va aquí y no en un snippet para que funcione en todos los dispositivos.
  hideSupportFolders() {
    this.folderStyle?.remove();
    const style = (this.folderStyle = document.createElement('style'));
    style.id = 'zettel-doto-carpetas';
    style.textContent = this.data.hidden.map((folder) => {
      const title = `.nav-folder-title[data-path="${folder}"]`;
      // Dos reglas separadas: si el móvil no entiende :has(), se aplica al menos la primera.
      return `${title}, ${title} + .nav-folder-children { display: none !important; }\n.nav-folder:has(> ${title}) { display: none !important; }`;
    }).join('\n');
    document.head.appendChild(style);
  }

  addButton(icon, id, name, action) {
    this.addRibbonIcon(icon, name, () => this.run(action));
    this.addCommand({ id, name, callback: () => this.run(action) });
  }

  async run(action) {
    try {
      await action();
    } catch (error) {
      console.error('Zettel Doto', error);
      new Notice(`Zettel Doto: ${error.message}`);
    }
  }

  async prepare() {
    if (!this.data.configured) await this.configure(false);
    else await this.createSupport();
    await this.remind();
  }

  dailyNotes() {
    return this.app.internalPlugins?.getPluginById?.('daily-notes');
  }

  // La carpeta de las notas diarias de Obsidian, sea la de este plugin o la que ya usara cada cual.
  diary() {
    return (this.dailyNotes()?.instance?.options?.folder ?? '').replace(/^\/+|\/+$/g, '') || DIARY;
  }

  isDiary(file) {
    return file.path.startsWith(this.diary() + '/');
  }

  // Deja Obsidian listo la primera vez. Solo rellena lo que está vacío: lo que ya se eligió se respeta.
  async configure(asked) {
    const { vault } = this.app;
    const exists = (path) => Boolean(vault.getAbstractFileByPath(path));
    const ours = exists(`${TEMPLATES}/principal.md`);
    const before = { [DIARY]: exists(DIARY), [RESOURCES]: exists(RESOURCES) };
    const done = [];
    const pending = [];

    const daily = await this.configureDaily();
    (daily.ok ? done : pending).push(daily.text);
    await this.createSupport();
    // Una carpeta que ya estaba y no es del plugin se queda a la vista.
    if (!asked && !this.data.hidden.length) {
      this.data.hidden = [DIARY, RESOURCES].filter((folder) => exists(folder) && (ours || !before[folder]));
      this.hideSupportFolders();
    }
    const attachments = vault.getConfig?.('attachmentFolderPath');
    if (vault.setConfig && (!attachments || attachments === '/')) {
      vault.setConfig('attachmentFolderPath', RESOURCES);
      done.push(`Los adjuntos irán a ${RESOURCES}.`);
    }
    const first = !this.data.configured;
    this.data.configured = true;
    await this.saveData(this.data);
    if (asked || (first && !ours) || pending.length) new Notice(['Zettel Doto está listo.', ...done, ...pending].join('\n'), 15000);
  }

  async configureDaily() {
    const manual = { ok: false, text: `Falta un paso: en Ajustes > Notas diarias elige la carpeta ${DIARY} y la plantilla ${TEMPLATES}/diario.` };
    const daily = this.dailyNotes();
    if (!daily?.enable || !daily.saveData) return manual;
    if (!daily.enabled) await daily.enable(true);
    const options = daily.instance?.options;
    if (!options) return manual;
    // Quien ya tenga notas diarias sueltas en la raíz decide si quiere moverlas.
    if (!options.folder && this.rootNotes().some((file) => /^\d{4}-\d{2}-\d{2}$/.test(file.basename))) {
      return { ok: false, text: `Ya tienes notas diarias en la raíz. Para que Zettel Doto las lea, muévelas a ${DIARY} y elige esa carpeta en Ajustes > Notas diarias.` };
    }
    const wanted = { folder: options.folder || DIARY, template: options.template || `${TEMPLATES}/diario` };
    if (wanted.folder !== options.folder || wanted.template !== options.template) {
      Object.assign(options, wanted);
      await daily.saveData(options);
    }
    if (options.format && options.format !== 'YYYY-MM-DD') {
      return { ok: false, text: 'Tus notas diarias no usan el formato AAAA-MM-DD: la Agenda no mostrará el cierre del día anterior.' };
    }
    return { ok: true, text: `Las notas diarias irán a ${this.diary()}.` };
  }

  async createSupport() {
    for (const folder of [this.diary(), RESOURCES, TEMPLATES]) {
      if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
    }
    for (const [kind, text] of Object.entries(DEFAULT_TEMPLATES)) {
      const path = `${TEMPLATES}/${kind}.md`;
      if (!this.app.vault.getAbstractFileByPath(path)) await this.app.vault.create(path, text);
    }
  }

  // Las marcadas con ZK, cada semana; las dormidas, cada tres meses.
  async remind() {
    const daysSince = (time) => (Date.now() - time) / 86400000;
    if (daysSince(this.data.lastReview) >= REVIEW_DAYS) {
      const pending = await this.findCaptures(false);
      if (pending.length) new Notice('Ideas marcadas con ZK por repasar: ' + pending.length + '.', 10000);
    }
    if (daysSince(this.data.lastSleepReview) >= SLEEP_DAYS) {
      const old = (await this.findCaptures(true)).filter(({ file }) => daysSince(Date.parse(file.basename) || (file.stat?.mtime ?? 0)) >= SLEEP_DAYS);
      if (old.length) new Notice('Notas dormidas desde hace meses: ' + old.length + '. Míralas con «Repasar notas dormidas».', 10000);
    }
  }

  /* --- Consultas --- */

  rootNotes() {
    return this.app.vault.getMarkdownFiles().filter((file) => !file.path.includes('/'));
  }

  mainNotes() {
    return this.rootNotes()
      .filter((file) => getId(file.basename))
      .sort((a, b) => a.basename.localeCompare(b.basename, 'es', { numeric: true }));
  }

  activeMain() {
    const file = this.app.workspace.getActiveFile();
    return file && !file.path.includes('/') && getId(file.basename) ? file : null;
  }

  ask(options) {
    const modal = new PromptModal(this.app, options);
    modal.open();
    return modal.result;
  }

  pick(options) {
    const modal = new PickerModal(this.app, options);
    modal.open();
    return modal.result;
  }

  // Guarda lo que haya en pantalla antes de leer o modificar archivos.
  async saveOpenNotes() {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) await leaf.view.save?.();
  }

  /* --- Crear --- */

  async template(kind) {
    const file = this.app.vault.getAbstractFileByPath(`${TEMPLATES}/${kind}.md`);
    return file ? this.app.vault.read(file) : DEFAULT_TEMPLATES[kind];
  }

  async createNote(kind, basename, values = {}) {
    const path = normalizePath(`${basename}.md`);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing) {
      new Notice('Ya existe una nota con ese título. La abro.');
      await this.openNote(existing);
      return null;
    }
    let text = await this.template(kind);
    const all = { fecha: window.moment().format('YYYY-MM-DD'), viene: '', fuente: '', tipo: '', ...values };
    for (const [key, value] of Object.entries(all)) text = text.split(`{{${key}}}`).join(value);
    const cursor = text.indexOf('{{cursor}}');
    text = text.split('{{cursor}}').join('');
    const file = await this.app.vault.create(path, text);
    await this.openNote(file, cursor === -1 ? 0 : cursor);
    return file;
  }

  async openNote(file, offset) {
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file, offset === undefined ? undefined : { state: { mode: 'source' } });
    if (offset === undefined || !(leaf.view instanceof MarkdownView)) return;
    const { editor } = leaf.view;
    editor.setCursor(editor.offsetToPos(offset));
    editor.focus();
  }

  async newMain(capture) {
    const source = capture ?? (await this.captureFromSelection());
    const position = await this.choosePosition();
    if (!position) return;
    const title = cleanTitle(
      (await this.ask({
        title: `${position.id} · ¿Cuál es la idea?`,
        hint: source ? `Captura: ${source.text}` : 'Escríbela como una afirmación completa, no como un tema.',
        placeholder: 'No todas las manzanas son comestibles',
      })) ?? ''
    );
    if (!title) return;
    const note = await this.createNote('principal', `${position.id} ${title}`, {
      viene: position.from ? `[[${position.from.basename}]]` : 'idea nueva',
      fuente: source ? `[[${source.file.basename}]]: «${source.text}»` : '',
    });
    if (note && source) await this.updateCapture(source, (line) => `${withoutMark(line)} → [[${note.basename}]]`);
  }

  async choosePosition() {
    const notes = this.mainNotes();
    const ids = notes.map((file) => getId(file.basename));
    const active = this.activeMain();
    const follow = (file) => {
      const id = nextBranch(getId(file.basename), ids);
      return { label: `Sigue a: ${file.basename}`, detail: `Código ${id}`, id, from: file };
    };
    // La zona se nombra por su primera idea: los títulos de sección no deben decidir dónde va una nota (5.5).
    const sections = [...new Set(ids.map(sectionOf))].map((section) => {
      const id = nextInSection(section, ids);
      const first = notes.find((file) => sectionOf(getId(file.basename)) === section).basename;
      return { label: 'Otra idea de la zona que empieza en: ' + first, detail: 'Código ' + id, id, from: null };
    });
    const fresh = { label: 'No tiene que ver con nada anterior', detail: 'Código ' + nextSection(ids), id: nextSection(ids), from: null };
    // Primero lo que ya hay, empezando por lo más reciente; dejarla suelta es lo último (3.5).
    const recent = notes.filter((file) => file !== active).sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0));
    const items = [...(active ? [follow(active)] : []), ...recent.map(follow), ...sections, fresh];
    if (!notes.length) return fresh;
    return (await this.pick({ placeholder: '¿De qué idea viene?', items, instructions: [{ command: '«nada»', purpose: 'escríbelo si no tiene que ver con ninguna' }] }))?.item ?? null;
  }

  async newReference() {
    const kinds = Object.entries(KINDS).map(([kind, { label }]) => ({ label, kind }));
    const choice = await this.pick({ placeholder: '¿Qué es?', items: [...kinds, { label: 'Otra cosa', detail: 'Vídeo, artículo, conversación… sin ficha automática', kind: '' }] });
    if (!choice) return;
    const { kind } = choice.item;
    const raw = await this.ask({
      title: 'Nota de referencia',
      hint: kind ? `Se rellena sola. Mejor así: ${KINDS[kind].example}` : 'Una sola nota por obra o conversación.',
      placeholder: 'Título',
    });
    // Obsidian no admite «#» en el nombre de una nota.
    const title = cleanTitle(kind === 'cómic' ? (raw ?? '').replace(/\s*#\s*(?=\d)/, ' nº ') : (raw ?? ''));
    if (!title) return;
    const file = await this.createNote('referencia', PREFIX.referencia + title, { tipo: kind });
    if (file && kind) await this.enrich(file, kind, raw);
  }

  /* --- Fichas de las notas de referencia --- */

  isReference(file) {
    return Boolean(file && !file.path.includes('/') && file.basename.startsWith(PREFIX.referencia));
  }

  async enrichActive(choose) {
    const file = this.app.workspace.getActiveFile();
    if (!this.isReference(file)) return void new Notice('Abre primero una nota de referencia.');
    let kind = this.app.metadataCache.getFileCache(file)?.frontmatter?.tipo;
    if (!Object.hasOwn(KINDS, kind ?? '')) {
      const items = Object.entries(KINDS).map(([id, { label }]) => ({ label, kind: id }));
      kind = (await this.pick({ placeholder: '¿Qué es?', items }))?.item.kind;
      if (!kind) return;
    }
    const title = file.basename.slice(PREFIX.referencia.length);
    return choose ? this.chooseCard(file, kind, title) : this.enrich(file, kind, title);
  }

  hasKey(source) {
    if (!source.key || this.data.keys[source.key]) return true;
    new Notice(`Para completar esta ficha hace falta la clave de ${source.name}. Se pone en Ajustes → Zettel Doto.`, 10000);
    return false;
  }

  // Rellena solo los huecos con la mejor coincidencia; si no hay ninguna, deja elegir.
  async enrich(file, kind, title) {
    const source = sourceFor(kind, title);
    if (!this.hasKey(source)) return;
    const notice = new Notice(`Buscando en ${source.name}…`, 0);
    try {
      const card = await source.resolve(title, this.data.keys);
      if (!card) return this.chooseCard(file, kind, title);
      await this.applyCard(file, kind, title, card, false);
      new Notice(`Ficha: ${joined([card.title, card.detail])}. Si no es esa, usa «Elegir otra ficha».`, 8000);
    } catch (error) {
      console.error('Zettel Doto', error);
      if (error.status === 401) return void new Notice(`La nota está creada, pero ${source.name} no acepta tu clave. Revísala en Ajustes → Zettel Doto.`, 10000);
      new Notice(`${source.name} no responde ahora. La nota está creada: prueba luego con «Completar ficha de la referencia».`, 10000);
    } finally {
      notice.hide();
    }
  }

  chooseCard(file, kind, title) {
    const source = sourceFor(kind, title);
    if (!this.hasKey(source)) return;
    const onPick = (card) => this.run(() => this.applyCard(file, kind, title, card, true));
    new CoverModal(this.app, { source, query: title, keys: this.data.keys, onPick }).open();
  }

  async applyCard(file, kind, title, card, overwrite) {
    const info = await card.info();
    const current = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
    const wants = (name) => overwrite || isEmpty(current[name]);
    const values = {
      tipo: kind,
      autor: info.creator,
      año: info.year,
      género: info.genres,
      álbum: info.album,
      pista: info.track,
      duración: info.duration,
      serie: info.series,
      número: info.number,
    };
    if (info.link) values.enlace = info.link;
    else if (KINDS[kind].qobuz && wants('enlace')) values.enlace = await qobuzUrl(info.creator, parseCreatorTitle(title).title, kind === 'canción');
    const cover = wants('portada') ? ((await this.saveCover(card.url, file)) ?? (await this.saveCover(info.spareUrl, file))) : null;
    if (cover) values.portada = `[[${cover}]]`;

    await this.saveOpenNotes();
    let previous = null;
    await this.app.fileManager.processFrontMatter(file, (front) => {
      previous = /\[\[([^\]|]+)/.exec(front.portada ?? '')?.[1] ?? null;
      for (const [name, value] of Object.entries(values)) {
        if (!isEmpty(value) && (overwrite || isEmpty(front[name]))) front[name] = value;
      }
    });
    if (cover) await this.app.vault.process(file, (text) => placeCover(text, cover, previous));
  }

  // Descarga la portada a _recursos. Si falla, la ficha se completa igual sin ella.
  async saveCover(url, file) {
    if (!url) return null;
    try {
      const { arrayBuffer, headers } = await requestUrl({ url });
      const type = /image\/(jpeg|png|gif|webp)/.exec(headers['content-type'] ?? '')?.[1] ?? 'jpeg';
      const name = `${file.basename}.${type.replace('jpeg', 'jpg')}`;
      const existing = this.app.vault.getAbstractFileByPath(`${RESOURCES}/${name}`);
      if (existing) await this.app.vault.modifyBinary(existing, arrayBuffer);
      else await this.app.vault.createBinary(`${RESOURCES}/${name}`, arrayBuffer);
      return name;
    } catch (error) {
      console.warn('Zettel Doto: portada no descargada', error);
      return null;
    }
  }

  /* --- Conectar y orientarse --- */

  async connect() {
    const note = this.activeMain();
    if (!note) return void new Notice('Abre primero una nota principal.');
    const items = this.mainNotes().filter((file) => file !== note).map((file) => ({ label: file.basename, file }));
    if (!items.length) return void new Notice('Todavía no hay otra nota principal con la que conectar.');
    const choice = await this.pick({ placeholder: '¿Con qué otra idea habla?', items });
    if (!choice) return;
    const reason = await this.ask({ title: '¿Por qué se conectan?', hint: choice.item.label });
    if (reason === null) return;
    if (!reason) return void new Notice('Sin un porqué no la conecto: en unos meses no recordarías el motivo.');
    await this.saveOpenNotes();
    await this.app.vault.process(note, (text) => addUnder(text, '## Ver también', `- [[${choice.item.file.basename}]]: ${reason}`));
  }

  async openGroup(kind) {
    const active = this.activeMain();
    const existing = this.rootNotes().filter((file) => file.basename.startsWith(PREFIX[kind]));
    const verb = active ? 'Añadir a' : 'Abrir';
    const fresh = { label: kind === 'hub' ? 'Nuevo hub' : 'Nueva nota de estructura' };
    let target = null;
    if (existing.length) {
      const choice = await this.pick({
        placeholder: active ? `¿Dónde pongo «${active.basename}»?` : 'Abrir o crear',
        items: [...existing.map((file) => ({ label: `${verb} ${file.basename}`, file })), fresh],
      });
      if (!choice) return;
      target = choice.item.file ?? null;
    }
    if (!target) {
      const title = cleanTitle((await this.ask({ title: fresh.label, hint: 'Ponle el nombre del asunto.' })) ?? '');
      if (!title) return;
      target = await this.createNote(kind, PREFIX[kind] + title);
      if (!target) return;
    } else if (!active) {
      return this.openNote(target);
    }
    if (!active) return;
    const question = kind === 'hub' ? '¿Hacia dónde lleva este hilo?' : '¿Qué aporta aquí esta idea?';
    const reason = await this.ask({ title: question, hint: active.basename });
    if (reason === null) return;
    if (kind === 'hub' && !reason) return void new Notice('Sin decir a dónde lleva no la añado: el hub dejaría de orientarte.');
    const line = `- [[${active.basename}]]${reason ? `: ${reason}` : ''}`;
    await this.saveOpenNotes();
    await this.app.vault.process(target, (text) => (kind === 'hub' ? addToHub(text, getId(active.basename), line) : addUnder(text, '## Ideas en orden', line)));
    new Notice(`Añadida a ${target.basename}.`);
  }

  async openIndex() {
    const active = this.activeMain();
    const path = `${INDEX}.md`;
    const keyword = active
      ? await this.ask({ title: 'Palabra clave para el índice', hint: active.basename, placeholder: 'Vacío para abrir el índice' })
      : '';
    if (keyword === null) return;
    const index = this.app.vault.getAbstractFileByPath(path) ?? (await this.app.vault.create(path, ''));
    if (!keyword) return this.openNote(index);
    await this.saveOpenNotes();
    await this.app.vault.process(index, (text) => addToIndex(text, keyword, `[[${active.basename}]]`));
    new Notice(`«${keyword}» está en el índice.`);
  }

  async openProject() {
    const existing = this.rootNotes().filter((file) => file.basename.startsWith(PREFIX.proyecto));
    if (existing.length) {
      const choice = await this.pick({
        placeholder: 'Abre un proyecto para apuntar en su registro, o crea uno',
        items: [...existing.map((file) => ({ label: file.basename, file })), { label: 'Nuevo proyecto' }],
      });
      if (!choice) return;
      if (choice.item.file) return this.logProject(choice.item.file);
    }
    const title = cleanTitle((await this.ask({ title: 'Proyecto', hint: 'Escríbelo como algo que se puede terminar.', placeholder: 'Montar el rig para tocar en casa' })) ?? '');
    if (title) await this.createNote('proyecto', PREFIX.proyecto + title);
  }

  // Abre el proyecto con la entrada de hoy arriba del registro.
  async logProject(file) {
    const today = `### ${window.moment().format('YYYY-MM-DD')}`;
    await this.saveOpenNotes();
    let offset = 0;
    await this.app.vault.process(file, (text) => {
      let content = text;
      if (!content.includes('## Registro')) content = `${content.trimEnd()}\n\n## Registro\n`;
      if (!content.includes(today)) {
        const at = content.indexOf('## Registro') + '## Registro'.length;
        content = `${content.slice(0, at)}\n\n${today}\n\n- ${content.slice(at)}`;
      }
      const start = content.indexOf(today) + today.length;
      const line = /\n- [^\n]*/.exec(content.slice(start));
      offset = line ? start + line.index + line[0].length : start;
      return content;
    });
    await this.openNote(file, offset);
  }

  /* --- Notas fugaces --- */

  async captureFromSelection() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const text = view?.editor.getSelection().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const number = view.editor.getCursor('to').line;
    return { file: view.file, number, line: view.editor.getLine(number), text: captureText(text) || text };
  }

  async findCaptures(sleeping) {
    await this.saveOpenNotes();
    const matches = sleeping ? isSleeping : isPending;
    const files = this.app.vault.getMarkdownFiles().filter((file) => this.isDiary(file) || this.isReference(file));
    files.sort((a, b) => b.basename.localeCompare(a.basename));
    const captures = [];
    for (const file of files) {
      (await this.app.vault.cachedRead(file)).split('\n').forEach((line, number) => {
        if (matches(line)) captures.push({ file, number, line, text: captureText(line) });
      });
    }
    return captures;
  }

  /* --- Tareas --- */

  hasTasks(file) {
    return Boolean(file) && (this.isDiary(file) || (!file.path.includes('/') && file.basename.startsWith(PREFIX.proyecto)));
  }

  // Mientras se escribe: @viernes pasa a ser la fecha al pulsar espacio o Intro.
  fixDays(editor, file) {
    if (!this.hasTasks(file)) return;
    const cursor = editor.getCursor();
    for (const number of [cursor.line - 1, cursor.line]) {
      if (number < 0) continue;
      const line = editor.getLine(number);
      if (!isTask(line)) continue;
      const done = number === cursor.line ? line.slice(0, cursor.ch).replace(/\S+$/, '') : line;
      const fixed = withRealDays(done, new Date());
      if (fixed !== done) editor.replaceRange(fixed, { line: number, ch: 0 }, { line: number, ch: done.length });
    }
  }

  // Todas las tareas pendientes de los proyectos y las notas del día, por fecha y hora.
  async findTasks() {
    const tasks = [];
    for (const file of this.app.vault.getMarkdownFiles().filter((note) => this.hasTasks(note))) {
      const base = new Date(file.stat?.mtime ?? Date.now());
      (await this.app.vault.cachedRead(file)).split('\n').forEach((line, number) => {
        const task = parseTask(withRealDays(line, base));
        if (task) tasks.push({ ...task, file, number, line });
      });
    }
    return tasks.sort((a, b) => a.day.localeCompare(b.day) || (a.time || '99').localeCompare(b.time || '99'));
  }

  // Lo que se dejó escrito al cerrar el último día.
  async lastClosing() {
    const today = isoDay(new Date());
    const days = this.app.vault.getMarkdownFiles().filter((file) => this.isDiary(file) && /^\d{4}-\d{2}-\d{2}$/.test(file.basename) && file.basename < today);
    const file = days.sort((a, b) => b.basename.localeCompare(a.basename))[0];
    const text = file && closingOf(await this.app.vault.cachedRead(file));
    return text ? { text, file } : null;
  }

  async openAgenda() {
    await this.saveOpenNotes();
    const { workspace } = this.app;
    let [leaf] = workspace.getLeavesOfType(AGENDA);
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: AGENDA, active: true });
    }
    await workspace.revealLeaf(leaf);
    await leaf.view.refresh();
  }

  async goToTask(task) {
    const lines = (await this.app.vault.read(task.file)).split('\n');
    const number = lines[task.number] === task.line ? task.number : lines.indexOf(task.line);
    await this.openNote(task.file, lines.slice(0, number + 1).join('\n').length);
  }

  finishTask(task) {
    return this.updateCapture(task, (line) => line.replace('[ ]', '[x]'));
  }

  async moveTask(task) {
    const answer = await this.ask({ title: '¿Qué día?', hint: task.text, placeholder: 'mañana, viernes, 15/1' });
    if (!answer) return;
    const day = resolveDay(answer.replace(/^@/, ''), new Date());
    if (!day) return void new Notice('No entiendo ese día. Prueba con «viernes» o «15/1».');
    const base = new Date(task.file.stat?.mtime ?? Date.now());
    await this.updateCapture(task, (line) => (task.day ? withRealDays(line, base).replace('@' + task.day, '@' + day) : line.trimEnd() + ' @' + day));
  }
  async updateCapture(capture, change) {
    await this.saveOpenNotes();
    await this.app.vault.process(capture.file, (text) => {
      const lines = text.split('\n');
      const number = lines[capture.number] === capture.line ? capture.number : lines.indexOf(capture.line);
      if (number !== -1) lines[number] = change(lines[number]);
      return lines.join('\n');
    });
  }

  async review(sleeping) {
    const captures = await this.findCaptures(sleeping);
    this.data[sleeping ? 'lastSleepReview' : 'lastReview'] = Date.now();
    await this.saveData(this.data);
    if (!captures.length) {
      new Notice(sleeping ? 'No hay notas dormidas.' : 'No hay ideas marcadas con ZK.');
      return;
    }
    const choice = await this.pick({
      placeholder: `${captures.length} por repasar`,
      items: captures.map((capture) => ({ label: capture.text || '(vacía)', detail: capture.file.basename, capture })),
      instructions: [
        { command: 'Intro', purpose: 'convertir en nota principal' },
        { command: 'Mayús+Intro', purpose: sleeping ? 'descartar' : 'dejar dormida' },
      ],
    });
    if (!choice) return;
    const { capture } = choice.item;
    if (!choice.shift) return this.newMain(capture);
    await this.updateCapture(capture, (line) => (sleeping ? withoutMark(line) : line.replace(/(^|\s)ZK/, '$1ZK-dormida')));
    return this.review(sleeping);
  }
};

module.exports.internals = { addToHub, agendaSections, resolveDay, withRealDays, parseTask, closingOf, parseIssue, sourceFor, getId, nextBranch, nextInSection, nextSection, cleanTitle, addUnder, addToIndex, isPending, isSleeping, withoutMark, captureText, DEFAULT_TEMPLATES, KINDS, placeCover, qobuzUrl, readCulturetaKeys };
