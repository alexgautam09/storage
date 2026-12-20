(() => {
  'use strict';

  const STORAGE_KEY = 'problem-vault-data-v1';
  const $ = (id) => document.getElementById(id);
  let problems = loadProblems();
  let activeProblemId = null;
  let activeHintId = null;
  let hintIdToOpenAfterSave = null;
  let toastTimer = null;
  let pendingAsyFiles = [];
  let asyEnginePromise = null;
  let asyEngineVersion = '';
  const MAX_ASY_FILE_BYTES = 300000;
  const MAX_DIFFICULTY = 12;
  // Problems bundled with the site (problems-data.json). They are loaded on
  // every visit, so they never disappear when the browser forgets its storage.
  const SEED_URL = 'problems-data.json';
  const SEED_ID_PREFIX = 'combi-';
  const DELETED_KEY = 'problem-vault-deleted-v1';

  // Extra per-problem fields (beyond the original archive format).
  const EXTRA_FIELDS = [
    { key: 'answer', label: 'Answer', rows: 2, placeholder: 'Final answer, if there is one.' },
    { key: 'discussion', label: 'Discussion', rows: 5, placeholder: 'Discussion notes about the problem.' },
    { key: 'solutionLinks', label: 'Other solution links', rows: 3, placeholder: 'One link per line.' },
    { key: 'curator', label: 'Curator', rows: 0, placeholder: 'Who added this problem.' }
  ];

  const elements = {
    home: $('homeView'), list: $('problemList'), empty: $('emptyState'), noResults: $('noResults'),
    resultCount: $('resultCount'), search: $('searchInput'), status: $('statusFilter'),
    topic: $('topicFilter'), sort: $('sortSelect'), picker: $('problemPicker'),
    newPuid: $('newPuidInput'), newHyperlink: $('newHyperlinkInput'),
    editor: $('editorOverlay'), detail: $('detailOverlay'), hintDetail: $('hintDetailView'), form: $('problemForm'),
    importFile: $('importFile'), hintsEditor: $('hintsEditor'),
    asyFilesInput: $('asyFilesInput'), asyFilesList: $('asyFilesList'),
    difficultyMin: null, difficultyMax: null
  };

  function makeId() {
    return (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : `p-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function hasDifficulty(problem) {
    return problem.difficulty !== '' && problem.difficulty != null && !Number.isNaN(Number(problem.difficulty));
  }

  function difficultyValue(problem) {
    return hasDifficulty(problem) ? Number(problem.difficulty) : null;
  }

  function normalizeHint(hint, index) {
    if (typeof hint === 'string') {
      return { id: makeId(), title: `Hint ${index + 1}`, keywords: '', content: hint };
    }
    return {
      id: typeof hint?.id === 'string' ? hint.id : makeId(),
      title: typeof hint?.title === 'string' ? hint.title : `Hint ${index + 1}`,
      keywords: typeof hint?.keywords === 'string' ? hint.keywords : '',
      content: typeof hint?.content === 'string' ? hint.content : (typeof hint?.text === 'string' ? hint.text : '')
    };
  }

  function normalizeProblem(problem) {
    const hints = Array.isArray(problem.hints)
      ? problem.hints.map(normalizeHint)
      : (typeof problem.hints === 'string' && problem.hints.trim()
        ? [normalizeHint(problem.hints, 0)]
        : []);
    const extras = Object.fromEntries(EXTRA_FIELDS.map((field) => [field.key, typeof problem[field.key] === 'string' ? problem[field.key] : '']));
    return {
      ...problem,
      ...extras,
      status: problem.status === 'Working' ? 'Trying' : (['To solve', 'Trying', 'Solved', 'Archived'].includes(problem.status) ? problem.status : 'To solve'),
      topics: Array.isArray(problem.topics) ? problem.topics.filter((topic) => typeof topic === 'string') : [],
      hints,
      asyFiles: Array.isArray(problem.asyFiles)
        ? problem.asyFiles.filter((file) => file && typeof file.name === 'string' && typeof file.content === 'string' && /^[\w.-]+\.asy$/i.test(file.name))
            .map((file) => ({ name: file.name, content: file.content }))
        : []
    };
  }

  function loadProblems() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (!stored) return [];
      const parsed = JSON.parse(stored);
      return Array.isArray(parsed) ? parsed.filter(isValidProblem).map(normalizeProblem) : [];
    } catch (error) {
      console.error('Could not load the archive:', error);
      return [];
    }
  }

  function isValidProblem(item) {
    return item && typeof item === 'object' && typeof item.id === 'string' &&
      typeof item.title === 'string' && typeof item.statement === 'string';
  }

  function loadDeletedIds() {
    try { return new Set(JSON.parse(localStorage.getItem(DELETED_KEY) || '[]')); } catch (_error) { return new Set(); }
  }

  function rememberDeleted(id) {
    const deleted = loadDeletedIds();
    deleted.add(id);
    try { localStorage.setItem(DELETED_KEY, JSON.stringify([...deleted])); } catch (_error) { /* ignore */ }
  }

  async function loadSeedProblems() {
    try {
      const response = await fetch(`${SEED_URL}?v=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) return;
      const parsed = await response.json();
      const incoming = Array.isArray(parsed) ? parsed : parsed.problems;
      if (!Array.isArray(incoming)) return;
      const seeds = incoming.filter(isValidProblem).map(normalizeProblem);
      const seedIds = new Set(seeds.map((problem) => problem.id));
      const deleted = loadDeletedIds();
      // Drop bundled problems that are no longer in the data file (unless edited).
      const kept = problems.filter((problem) => !(problem.id.startsWith(SEED_ID_PREFIX) && !problem.userEdited && !seedIds.has(problem.id)));
      const byId = new Map(kept.map((problem) => [problem.id, problem]));
      seeds.forEach((seed) => {
        if (deleted.has(seed.id)) return;
        const existing = byId.get(seed.id);
        if (!existing || !existing.userEdited) byId.set(seed.id, seed);
      });
      problems = [...byId.values()];
      saveProblems();
      render();
    } catch (error) {
      console.warn('Could not load the bundled problems:', error);
    }
  }

  function saveProblems() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(problems));
      return true;
    } catch (error) {
      console.error('Could not save the archive:', error);
      showToast('Could not save. Browser storage may be full. Export a backup.');
      return false;
    }
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  // Evan-style theorem environments are parsed as real text blocks. MathJax
  // then renders the math inside each block, just as a TeX document would.
  const EVAN_ENVIRONMENTS = {
    theorem: { label: 'Theorem', style: 'blue' },
    lemma: { label: 'Lemma', style: 'blue' },
    proposition: { label: 'Proposition', style: 'blue' },
    corollary: { label: 'Corollary', style: 'blue' },
    assume: { label: 'Assumption', style: 'blue' },
    algorithm: { label: 'Algorithm', style: 'green' },
    claim: { label: 'Claim', style: 'green' },
    example: { label: 'Example', style: 'red' },
    remark: { label: 'Remark', style: 'black' },
    answer: { label: 'Answer', style: 'inline' },
    conjecture: { label: 'Conjecture', style: 'inline' },
    definition: { label: 'Definition', style: 'inline' },
    exercise: { label: 'Exercise', style: 'inline' },
    fact: { label: 'Fact', style: 'inline' },
    problem: { label: 'Problem', style: 'inline' },
    ques: { label: 'Question', style: 'inline' }
  };
  const PROOF_ENVIRONMENTS = new Set(['proof', 'soln', 'subproof', 'solution']);

  function findMatchingEnvironment(source, envName, fromIndex) {
    const marker = /\\(begin|end)\{([A-Za-z]+\*?)\}/g;
    marker.lastIndex = fromIndex;
    let depth = 1;
    let match;
    while ((match = marker.exec(source))) {
      if (match[2] !== envName) continue;
      if (match[1] === 'begin') depth += 1;
      else depth -= 1;
      if (depth === 0) return { index: match.index, end: marker.lastIndex };
    }
    return null;
  }

  function evanEnvironmentHtml(envName, optionalTitle, body, context, problemId) {
    const starred = envName.endsWith('*');
    const baseName = starred ? envName.slice(0, -1) : envName;
    const title = (optionalTitle || '').trim();

    if (PROOF_ENVIRONMENTS.has(baseName)) {
      const defaultLabel = ['soln', 'solution'].includes(baseName) ? 'Solution' : 'Proof';
      const label = title || defaultLabel;
      const subproofClass = baseName === 'subproof' ? ' evan-proof-sub' : '';
      const qed = baseName === 'proof' || baseName === 'soln' || baseName === 'subproof'
        ? '<span class="evan-qed" aria-label="End of proof">□</span>' : '';
      const bodyHtml = renderMarkdown(body, context, problemId);
      return `<section class="evan-env evan-env-proof${subproofClass}"><div class="evan-env-head">${escapeHtml(label)}.</div><div class="evan-env-body">${bodyHtml}</div>${qed}</section>`;
    }

    const config = EVAN_ENVIRONMENTS[baseName];
    if (!config) return renderMarkdown(body, context, problemId);
    const numbered = !starred;
    const number = numbered ? ++context.theoremCounter : null;
    const heading = `${config.label}${number === null ? '' : ` ${number}`}${title ? ` <span class="evan-env-note">(${escapeHtml(title)})</span>` : ''}`;
    const numberAttr = number === null ? ' unnumbered' : '';
    const bodyHtml = renderMarkdown(body, context, problemId);
    return `<section class="evan-env evan-env-${config.style}${numberAttr}"><div class="evan-env-head">${heading}${config.style === 'green' ? ' <span class="evan-env-dash">—</span>' : ''}</div><div class="evan-env-body">${bodyHtml}</div></section>`;
  }

  function extractEvanEnvironments(source, context, problemId, envTokens) {
    const recognised = [...Object.keys(EVAN_ENVIRONMENTS), ...PROOF_ENVIRONMENTS]
      .flatMap((name) => [name, `${name}*`]);
    const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const alternatives = recognised.map(escapeRegex).join('|');
    const pattern = new RegExp('\\\\begin\\{(' + alternatives + ')\\}(?:\\s*\\[([^\\]]*)\\])?', 'g');
    let cursor = 0;
    let output = '';
    let match;
    while ((match = pattern.exec(source))) {
      const envName = match[1];
      const closing = findMatchingEnvironment(source, envName, pattern.lastIndex);
      if (!closing) continue;
      output += source.slice(cursor, match.index);
      const body = source.slice(pattern.lastIndex, closing.index);
      const html = evanEnvironmentHtml(envName, match[2] || '', body, context, problemId);
      const token = `EVANENVARCHIVETOKEN${envTokens.length}END`;
      envTokens.push(html);
      output += token;
      cursor = closing.end;
      pattern.lastIndex = closing.end;
    }
    output += source.slice(cursor);
    return output;
  }

  function asyFigureHtml(code, problemId) {
    return `<figure class="asy-figure" data-asy-source="${escapeHtml(code)}" data-problem-id="${escapeHtml(problemId || '')}">
      <div class="asy-output"><div class="asy-render-status">Asymptote figure will render here.</div></div>
      <details class="asy-source-details"><summary>Show Asymptote source</summary><pre><code>${escapeHtml(code.trim())}</code></pre></details>
    </figure>`;
  }

  // A compact Markdown/LaTeX renderer. Raw HTML is escaped. Asy and theorem
  // environments become safe, structured blocks before Markdown is parsed.
  function renderMarkdown(source, context = { theoremCounter: 0 }, problemId = '') {
    if (!source || !String(source).trim()) return '<p class="muted-copy">Nothing added yet.</p>';
    let text = String(source).replace(/\r\n?/g, '\n');
    const mathTokens = [];
    const codeTokens = [];
    const asyTokens = [];
    const envTokens = [];

    const protectAsy = (code) => {
      const token = `ASYARCHIVETOKEN${asyTokens.length}END`;
      asyTokens.push(asyFigureHtml(code, problemId));
      return token;
    };
    text = text.replace(/```asy\s*\n([\s\S]*?)```/gi, (_match, code) => protectAsy(code));
    text = text.replace(/\\begin\{asy\}([\s\S]*?)\\end\{asy\}/g, (_match, code) => protectAsy(code));

    // Protect ordinary fenced code before detecting theorem environments.
    text = text.replace(/```([\w-]*)\n?([\s\S]*?)```/g, (_match, _lang, code) => {
      const token = `CODEARCHIVETOKEN${codeTokens.length}END`;
      codeTokens.push(`<pre><code>${escapeHtml(code.trimEnd())}</code></pre>`);
      return token;
    });

    text = extractEvanEnvironments(text, context, problemId, envTokens);
    text = text.replace(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\$)\$(?!\$)[^\n$]+\$(?!\$))/g, (match) => {
      const token = `MATHARCHIVETOKEN${mathTokens.length}END`;
      mathTokens.push(escapeHtml(match));
      return token;
    });
    let safe = escapeHtml(text);

    const inline = (line) => line
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>')
      .replace(/~~(.+?)~~/g, '<del>$1</del>');

    const lines = safe.split('\n');
    const output = [];
    let paragraph = [];
    let listType = null;
    const flushParagraph = () => {
      if (paragraph.length) {
        output.push(`<p>${inline(paragraph.join('<br>'))}</p>`);
        paragraph = [];
      }
    };
    const closeList = () => {
      if (listType) { output.push(`</${listType}>`); listType = null; }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      const codeMatch = trimmed.match(/^(CODEARCHIVETOKEN\d+END)$/);
      const asyMatch = trimmed.match(/^(ASYARCHIVETOKEN\d+END)$/);
      const envMatch = trimmed.match(/^(EVANENVARCHIVETOKEN\d+END)$/);
      const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
      const unordered = trimmed.match(/^[-*+]\s+(.+)$/);
      const ordered = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (!trimmed) { flushParagraph(); closeList(); continue; }
      if (codeMatch || asyMatch || envMatch) {
        flushParagraph(); closeList(); output.push(trimmed); continue;
      }
      if (heading) { flushParagraph(); closeList(); const level = heading[1].length; output.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue; }
      if (/^(---|___|\*\*\*)$/.test(trimmed)) { flushParagraph(); closeList(); output.push('<hr>'); continue; }
      if (trimmed.startsWith('&gt; ')) { flushParagraph(); closeList(); output.push(`<blockquote>${inline(trimmed.slice(5))}</blockquote>`); continue; }
      if (unordered || ordered) {
        flushParagraph();
        const nextType = unordered ? 'ul' : 'ol';
        if (listType !== nextType) { closeList(); output.push(`<${nextType}>`); listType = nextType; }
        output.push(`<li>${inline((unordered || ordered)[1])}</li>`);
        continue;
      }
      closeList(); paragraph.push(trimmed);
    }
    flushParagraph(); closeList();
    let html = output.join('');
    html = html.replace(/MATHARCHIVETOKEN(\d+)END/g, (_m, index) => mathTokens[Number(index)] || '');
    html = html.replace(/CODEARCHIVETOKEN(\d+)END/g, (_m, index) => codeTokens[Number(index)] || '');
    html = html.replace(/ASYARCHIVETOKEN(\d+)END/g, (_m, index) => asyTokens[Number(index)] || '');
    html = html.replace(/EVANENVARCHIVETOKEN(\d+)END/g, (_m, index) => envTokens[Number(index)] || '');
    return html;
  }

  // Use the documented 0.3.3 browser build. Try jsDelivr first and unpkg
  // second so a blocked or temporarily unavailable CDN does not kill Asy.
  async function importAsymptoteModule() {
    const urls = [
      'https://cdn.jsdelivr.net/npm/asymptote-web@0.3.3/dist/asymptote-web.js',
      'https://unpkg.com/asymptote-web@0.3.3/dist/asymptote-web.js'
    ];
    let lastError = null;
    for (const url of urls) {
      try {
        const module = await import(url);
        if (typeof module.createAsymptote !== 'function') {
          throw new Error(`The module loaded from ${url} does not expose createAsymptote().`);
        }
        return module;
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`Could not download the Asymptote browser module from either CDN. Check your connection or try again later. ${lastError?.message || ''}`);
  }

  function getAsyEngine() {
    if (!asyEnginePromise) {
      asyEnginePromise = importAsymptoteModule()
        .then(async (module) => {
          const assetUrls = typeof module.getAssetUrls === 'function' ? module.getAssetUrls() : undefined;
          const engine = await module.createAsymptote(assetUrls);
          if (!engine || typeof engine.render !== 'function') {
            throw new Error('The Asymptote WebAssembly engine loaded, but its render() function is unavailable.');
          }
          asyEngineVersion = typeof engine.version === 'function' ? await engine.version() : '';
          return engine;
        })
        .catch((error) => {
          asyEnginePromise = null;
          const message = error?.message || String(error);
          throw new Error(`Could not initialize Asymptote WebAssembly. ${message}`);
        });
    }
    return asyEnginePromise;
  }

  function addEvanAsyDefaults(source) {
    // Asymptote imports are collected before executable statements. Do not
    // prepend defaultpen()/size() ahead of a user's `import olympiad;` line.
    let code = String(source || '').replace(/\r\n?/g, '\n');
    const imports = [];
    code = code.replace(/^\s*import\s+([\w./-]+)\s*;[ \t]*(?:\/\/.*)?$/gm, (_match, library) => {
      const statement = `import ${library};`;
      if (!imports.includes(statement)) imports.push(statement);
      return '';
    });
    if (!imports.some((line) => /^import\s+geometry\s*;$/.test(line))) {
      imports.unshift('import geometry;');
    }
    const settings = [];
    if (!/\bdefaultpen\s*\(/m.test(code)) settings.push('defaultpen(fontsize(10pt));');
    if (!/\bsize\s*\(/m.test(code)) settings.push('size(8cm);');
    return [...imports, ...settings, code.trim()].filter(Boolean).join('\n');
  }

  function sanitizeAsySvg(svgMarkup) {
    if (typeof svgMarkup !== 'string' || !svgMarkup.trim()) throw new Error('The Asymptote compiler returned no SVG output.');
    const parsed = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
    if (parsed.querySelector('parsererror') || parsed.documentElement.localName !== 'svg') {
      throw new Error('The Asymptote compiler returned invalid SVG.');
    }
    const root = parsed.documentElement;
    root.querySelectorAll('script, foreignObject, iframe, object, embed, a').forEach((node) => node.remove());
    root.querySelectorAll('*').forEach((node) => {
      [...node.attributes].forEach((attribute) => {
        const name = attribute.name.toLowerCase();
        const value = attribute.value.trim();
        if (name.startsWith('on')) node.removeAttribute(attribute.name);
        if ((name === 'href' || name === 'xlink:href') && value && !value.startsWith('#')) node.removeAttribute(attribute.name);
        if ((name === 'style' || name === 'fill' || name === 'stroke') && /url\((?!\s*#)/i.test(value)) node.removeAttribute(attribute.name);
      });
    });
    root.setAttribute('class', `${root.getAttribute('class') || ''} asy-svg`.trim());
    root.removeAttribute('onload');
    return new XMLSerializer().serializeToString(root);
  }

  async function renderAsyFigures(root) {
    const figures = [...root.querySelectorAll('.asy-figure:not([data-asy-state="done"]):not([data-asy-state="loading"])')]
      .filter((figure) => !figure.closest('details:not([open])'));
    for (const figure of figures) {
      figure.dataset.asyState = 'loading';
      const output = figure.querySelector('.asy-output');
      if (!output) continue;
      output.innerHTML = '<div class="asy-render-status">Loading Asymptote compiler and rendering diagram…</div>';
      try {
        const engine = await getAsyEngine();
        const problem = problems.find((item) => item.id === figure.dataset.problemId);
        const files = Object.fromEntries((problem?.asyFiles || []).map((file) => [file.name, file.content]));
        const source = addEvanAsyDefaults(figure.dataset.asySource || '');
        const result = await engine.render(source, { files, format: 'svg' });
        output.innerHTML = sanitizeAsySvg(result.svg || result.output);
        const svg = output.querySelector('svg');
        if (!svg) throw new Error('No SVG diagram was produced.');
        figure.dataset.asyState = 'done';
        if (Array.isArray(result.warnings) && result.warnings.length) {
          const warning = document.createElement('p');
          warning.className = 'asy-warning';
          warning.textContent = result.warnings.join(' ');
          output.appendChild(warning);
        }
      } catch (error) {
        figure.dataset.asyState = 'failed';
        const diagnosticText = Array.isArray(error?.diagnostics)
          ? error.diagnostics.map((item) => item.message || item.raw).filter(Boolean).join('\n')
          : '';
        const message = diagnosticText || error?.stderr || error?.message || 'Unknown Asymptote error.';
        output.innerHTML = `<div class="asy-error"><strong>Could not render this Asymptote block.</strong><pre>${escapeHtml(message)}</pre><button class="button button-blue button-small" type="button" data-asy-retry>Try again</button></div>`;
      }
    }
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
  }

  function statusClass(status) {
    if (status === 'Solved') return 'solved';
    if (status === 'Trying' || status === 'Working') return 'trying';
    if (status === 'Archived') return 'archived';
    return '';
  }

  function refreshTopicFilter() {
    const current = elements.topic.value;
    const topics = [...new Set(problems.flatMap((problem) => problem.topics || []))].sort((a, b) => a.localeCompare(b));
    elements.topic.innerHTML = '<option value="all">All topics</option>' + topics.map((topic) => `<option value="${escapeHtml(topic)}">${escapeHtml(topic)}</option>`).join('');
    if (topics.includes(current)) elements.topic.value = current;
  }

  function getVisibleProblems() {
    let query = elements.search.value.trim().toLowerCase();
    const status = elements.status.value;
    const topic = elements.topic.value;
    const sort = elements.sort.value;
    let lo = elements.difficultyMin && elements.difficultyMin.value !== 'any' ? Number(elements.difficultyMin.value) : null;
    let hi = elements.difficultyMax && elements.difficultyMax.value !== 'any' ? Number(elements.difficultyMax.value) : null;
    // Search by difficulty: type d:5, d:4-7, "difficulty 6" or "diff 4 to 7".
    const rangeText = query.match(/\b(?:d|diff|difficulty)\s*[:=]?\s*(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?/);
    if (rangeText) {
      const first = Number(rangeText[1]);
      const second = rangeText[2] !== undefined ? Number(rangeText[2]) : first;
      lo = Math.min(first, second);
      hi = Math.max(first, second);
      query = query.replace(rangeText[0], ' ').trim();
    }
    const filtered = problems.filter((problem) => {
      const hintText = (problem.hints || []).map((hint) => [hint.title, hint.keywords, hint.content].join(' ')).join(' ');
      const haystack = [problem.title, problem.source, problem.year, problem.statement, problem.ideas, problem.walkthrough, problem.solution, problem.answer, problem.discussion, problem.curator, hintText, ...(problem.topics || [])].join(' ').toLowerCase();
      const level = difficultyValue(problem);
      const difficultyMatch = (lo === null && hi === null)
        || (level !== null && (lo === null || level >= lo) && (hi === null || level <= hi));
      return (!query || haystack.includes(query)) && (status === 'all' || problem.status === status) &&
        (topic === 'all' || (problem.topics || []).includes(topic)) && difficultyMatch;
    });
    filtered.sort((a, b) => {
      if (sort === 'title') return a.title.localeCompare(b.title);
      if (sort === 'difficulty' || sort === 'difficulty-asc') {
        const da = difficultyValue(a);
        const db = difficultyValue(b);
        if (da === null || db === null) return (da === null) - (db === null);
        if (da !== db) return sort === 'difficulty' ? db - da : da - db;
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      }
      if (sort === 'created') return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      return new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0);
    });
    return filtered;
  }

  function cardHtml(problem) {
    const difficultyPill = hasDifficulty(problem) ? `<span class="status-pill">Difficulty ${escapeHtml(problem.difficulty)}</span>` : '';
    return `<article class="problem-card">
      <div class="card-title"><h2>${escapeHtml(problem.title)}</h2>${difficultyPill}<span class="status-pill ${statusClass(problem.status)}">${escapeHtml(problem.status || 'To solve')}</span></div>
      <button class="card-open" type="button" data-open="${escapeHtml(problem.id)}">Open problem →</button>
    </article>`;
  }

  function updateIndexSummary() {
    if (elements.picker) {
      const previous = elements.picker.value;
      const sorted = [...problems].sort((a, b) => a.title.localeCompare(b.title));
      elements.picker.innerHTML = '<option value="">Search for a problem</option>' + sorted.map((problem) =>
        `<option value="${escapeHtml(problem.id)}">${escapeHtml(problem.title)}${hasDifficulty(problem) ? ` · D${escapeHtml(problem.difficulty)}` : ''}</option>`
      ).join('');
      if (sorted.some((problem) => problem.id === previous)) elements.picker.value = previous;
    }
    const totalHints = problems.reduce((sum, problem) => sum + (problem.hints || []).filter((hint) =>
      (hint.title || '').trim() || (hint.keywords || '').trim() || (hint.content || '').trim()
    ).length, 0);
    updateDifficultyStats();
    $('problemCount').textContent = String(problems.length);
    $('hintCount').textContent = String(totalHints);
    $('statsDate').textContent = new Date().toLocaleDateString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
    });
  }

  function updateDifficultyStats() {
    const box = $('difficultyStats');
    if (!box) return;
    const counts = Array(MAX_DIFFICULTY + 1).fill(0);
    let unrated = 0;
    let total = 0;
    let sum = 0;
    problems.forEach((problem) => {
      const level = difficultyValue(problem);
      if (level === null || level < 0 || level > MAX_DIFFICULTY) { unrated += 1; return; }
      counts[level] += 1;
      total += 1;
      sum += level;
    });
    const biggest = Math.max(1, ...counts);
    const summary = total
      ? `<p class="statistics-note">${total} rated problems, average difficulty ${(sum / total).toFixed(1)} out of ${MAX_DIFFICULTY}${unrated ? `, ${unrated} not rated` : ''}.</p>`
      : '<p class="statistics-note">No problems have a difficulty yet.</p>';
    box.innerHTML = `<p><strong>Problems by difficulty</strong> (click a row to list them)</p>${summary}` +
      counts.map((count, level) => `<button type="button" class="diff-stat-row" data-diff="${level}"><span>Difficulty ${level}</span><span class="diff-stat-bar"><span style="width:${(count / biggest * 100).toFixed(1)}%"></span></span><span class="diff-stat-count">${count}</span></button>`).join('');
  }

  function showDifficultyRange(low, high) {
    elements.difficultyMin.value = String(low);
    elements.difficultyMax.value = String(high);
    const browsePanel = document.querySelector('.archive-tools');
    if (browsePanel) browsePanel.open = true;
    render();
    elements.list.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function render() {
    refreshTopicFilter();
    updateIndexSummary();
    const visible = getVisibleProblems();
    elements.list.innerHTML = visible.map(cardHtml).join('');
    elements.empty.hidden = problems.length > 0;
    elements.list.hidden = visible.length === 0;
    elements.noResults.hidden = !(problems.length > 0 && visible.length === 0);
    elements.resultCount.textContent = `${visible.length} ${visible.length === 1 ? 'problem' : 'problems'}`;
  }

  function openOverlay(overlay) {
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    const focusable = overlay.querySelector('input:not([type=hidden]), textarea, select, button');
    if (focusable) setTimeout(() => focusable.focus(), 30);
  }

  function closeOverlay(overlay) {
    overlay.hidden = true;
    if (elements.editor.hidden) document.body.style.overflow = '';
  }

  function updateAsyFilesList() {
    if (!pendingAsyFiles.length) {
      elements.asyFilesList.innerHTML = '<p class="asy-files-empty">No custom Asymptote modules attached.</p>';
      return;
    }
    elements.asyFilesList.innerHTML = pendingAsyFiles.map((file, index) => `
      <div class="asy-file-item"><span>▧ ${escapeHtml(file.name)}</span><button type="button" data-remove-asy-file="${index}">Remove</button></div>
    `).join('');
  }

  function resetForm() {
    elements.form.reset();
    $('problemId').value = '';
    $('statusInput').value = 'To solve';
    $('editorTitle').textContent = 'Add problem';
    elements.hintsEditor.innerHTML = '';
    pendingAsyFiles = [];
    elements.asyFilesInput.value = '';
    updateAsyFilesList();
  }

  function hintEditorHtml(hint, index) {
    const normalized = normalizeHint(hint || {}, index);
    return `<div class="hint-editor" data-hint-id="${escapeHtml(normalized.id)}">
      <div class="hint-editor-head"><strong>Hint ${index + 1}</strong><button class="remove-hint" type="button" data-remove-hint>Remove</button></div>
      <div class="hint-editor-fields">
        <label>Hint label<input class="hint-label-input" type="text" maxlength="60" value="${escapeHtml(normalized.title)}" placeholder="e.g. Hint 0%"></label>
        <label>Keywords<input class="hint-keywords-input" type="text" maxlength="120" value="${escapeHtml(normalized.keywords)}" placeholder="e.g. Opening steps"></label>
        <label class="hint-editor-content">Hint content<textarea class="hint-content-input" placeholder="Write the hint here. LaTeX and Markdown are supported.">${escapeHtml(normalized.content)}</textarea></label>
      </div>
    </div>`;
  }

  function addHintEditor(hint = null) {
    const index = elements.hintsEditor.querySelectorAll('.hint-editor').length;
    let defaultTitle = `Hint ${index + 1}`;
    if (!hint) {
      const used = new Set([...elements.hintsEditor.querySelectorAll('.hint-label-input')]
        .map((input) => input.value.match(/(?:hint\s*)?(\d{1,3})\s*%/i))
        .filter(Boolean).map((match) => Number(match[1])));
      const problem = problems.find((item) => item.id === activeProblemId);
      (problem?.hints || []).forEach((item) => {
        const match = (item.title || '').match(/(?:hint\s*)?(\d{1,3})\s*%/i);
        if (match) used.add(Number(match[1]));
      });
      let percent = 0;
      while (percent <= 100 && used.has(percent)) percent += 10;
      defaultTitle = percent <= 100 ? `Hint ${percent}%` : `Hint ${index + 1}`;
    }
    elements.hintsEditor.insertAdjacentHTML('beforeend', hintEditorHtml(hint || { title: defaultTitle, keywords: '', content: '' }, index));
    updateHintEditorHeadings();
  }

  function updateHintEditorHeadings() {
    [...elements.hintsEditor.querySelectorAll('.hint-editor')].forEach((item, index) => {
      const title = item.querySelector('.hint-editor-head strong');
      if (title) title.textContent = `Hint ${index + 1}`;
    });
  }

  function openEditor(problem = null, focusHintId = null) {
    hintIdToOpenAfterSave = null;
    resetForm();
    if (problem) {
      $('editorTitle').textContent = 'Edit problem';
      $('problemId').value = problem.id;
      $('titleInput').value = problem.title || '';
      $('sourceInput').value = problem.source || '';
      $('sourceUrlInput').value = problem.sourceUrl || '';
      $('yearInput').value = problem.year || '';
      $('topicsInput').value = (problem.topics || []).join(', ');
      $('statusInput').value = problem.status === 'Working' ? 'Trying' : (problem.status || 'To solve');
      $('difficultyInput').value = hasDifficulty(problem) ? String(Number(problem.difficulty)) : '';
      $('statementInput').value = problem.statement || '';
      $('ideasInput').value = problem.ideas || '';
      $('walkthroughInput').value = problem.walkthrough || '';
      $('solutionInput').value = problem.solution || '';
      EXTRA_FIELDS.forEach((field) => { $(`extra_${field.key}`).value = problem[field.key] || ''; });
      pendingAsyFiles = Array.isArray(problem.asyFiles) ? problem.asyFiles.map((file) => ({ ...file })) : [];
      updateAsyFilesList();
      (Array.isArray(problem.hints) ? problem.hints : (problem.hints ? [normalizeHint(problem.hints, 0)] : [])).forEach((hint, index) => {
        elements.hintsEditor.insertAdjacentHTML('beforeend', hintEditorHtml(hint, index));
      });
      updateHintEditorHeadings();
    }
    // When editing from the problem page, leave that page visible beneath
    // the editor. Closing the editor then returns to the same problem.
    openOverlay(elements.editor);
    if (focusHintId) {
      setTimeout(() => {
        const target = [...elements.hintsEditor.querySelectorAll('.hint-editor')].find((item) => item.dataset.hintId === focusHintId);
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target?.querySelector('.hint-content-input')?.focus();
      }, 90);
    }
  }

  function hintSectionHtml(hint, index) {
    const title = hint.title?.trim() || `Hint ${index + 1}`;
    const keywords = hint.keywords?.trim()
      ? `<span class="hint-keywords"><i>Keywords:</i> ${escapeHtml(hint.keywords)}</span>`
      : '';
    return `<button class="hint-card" type="button" data-open-hint="${escapeHtml(hint.id)}">
      <span class="hint-title">${escapeHtml(title)}</span>${keywords}
    </button>`;
  }

  function compactSectionHtml(label, content, className, renderContext, problemId) {
    if (!content || !content.trim()) return '';
    return `<details class="compact-reveal ${className || ''}"><summary>${label}</summary><div class="compact-content markdown-content">${renderMarkdown(content, renderContext, problemId)}</div></details>`;
  }

  function safeHttpUrl(value) {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch (_error) {
      return '';
    }
  }

  function solutionLinksHtml(problem) {
    const links = String(problem.solutionLinks || '').split(/\s+/).map(safeHttpUrl).filter(Boolean);
    if (!links.length) return '';
    const items = links.map((url) => `<li><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></li>`).join('');
    return `<details class="compact-reveal"><summary>Solution links</summary><div class="compact-content markdown-content"><ul>${items}</ul></div></details>`;
  }

  function openDetail(id) {
    const problem = problems.find((item) => item.id === id);
    if (!problem) return;
    activeProblemId = id;
    activeHintId = null;
    $('detailTitle').textContent = problem.title;
    $('detailProblemTitle').textContent = problem.title;
    document.title = `ARCH hints for ${problem.title}`;
    const status = $('detailStatus');
    status.textContent = problem.status || 'To solve';
    status.className = `status-pill ${statusClass(problem.status)}`;
    elements.home.hidden = true;
    elements.hintDetail.hidden = true;
    elements.detail.hidden = false;
    document.body.style.overflow = '';

    const sourceUrl = safeHttpUrl(problem.sourceUrl || '');
    const sourceMeta = [
      problem.source, problem.year, (problem.topics || []).join(', '),
      hasDifficulty(problem) ? `Difficulty ${problem.difficulty}/${MAX_DIFFICULTY}` : '',
      problem.curator ? `Curated by ${problem.curator}` : ''
    ].filter(Boolean).map((value) => `<span>${escapeHtml(value)}</span>`).join('');
    const sourceDetails = problem.statement?.trim()
      ? `<details class="source-details"><summary><b>Show problem source</b></summary><pre class="source-code">${escapeHtml(problem.statement)}</pre>${sourceMeta ? `<div class="source-meta">${sourceMeta}</div>` : ''}</details>`
      : (sourceMeta
        ? `<details class="source-details"><summary><b>Show problem source</b></summary><div class="source-meta">${sourceMeta}</div></details>`
        : '');
    const sourceLink = sourceUrl
      ? `<div class="source-link-wrap"><a class="source-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer"><span aria-hidden="true">🌐</span><span class="source-link-text">${escapeHtml(problem.sourceUrl)}</span></a></div>`
      : '';

    const renderContext = { theoremCounter: 0 };
    const hints = Array.isArray(problem.hints) ? problem.hints : [];
    const visibleHints = hints.map((hint, index) => ({ hint, index, percent: Number((hint.title || '').match(/(?:hint\s*)?(\d{1,3})\s*%/i)?.[1]) }))
      .filter(({ hint }) => (hint.title || '').trim() || (hint.keywords || '').trim() || (hint.content || '').trim())
      .sort((a, b) => {
        const aHasPercent = Number.isFinite(a.percent) && a.percent <= 100;
        const bHasPercent = Number.isFinite(b.percent) && b.percent <= 100;
        if (aHasPercent && bHasPercent) return a.percent - b.percent || a.index - b.index;
        if (aHasPercent) return -1;
        if (bHasPercent) return 1;
        return a.index - b.index;
      }).map(({ hint }) => hint);
    const hintHtml = visibleHints.length
      ? `<section class="hint-list" aria-label="Hints">${visibleHints.map((hint, index) => hintSectionHtml(hint, index)).join('')}</section>`
      : `<p class="no-content">There aren't any hints here yet. You can add the first one below.</p>`;

    const extraSections = [
      compactSectionHtml('Answer', problem.answer, 'answer-reveal', renderContext, problem.id),
      compactSectionHtml('Discussion', problem.discussion, 'discussion-reveal', renderContext, problem.id),
      compactSectionHtml('Walkthrough', problem.walkthrough, 'walkthrough-reveal', renderContext, problem.id),
      compactSectionHtml('Ideas', problem.ideas, 'ideas-reveal', renderContext, problem.id),
      compactSectionHtml('Solution (TeX)', problem.solution, 'solution-reveal', renderContext, problem.id),
      solutionLinksHtml(problem)
    ].filter(Boolean).join('');

    const statementHtml = problem.statement?.trim()
      ? renderMarkdown(problem.statement, renderContext, problem.id)
      : '<p class="statement-placeholder">Problem statement not added yet. Choose Edit to paste the statement.</p>';
    $('detailBody').innerHTML = `
      <div class="problem-statement markdown-content">${statementHtml}</div>
      ${sourceDetails}
      ${sourceLink}
      ${hintHtml}
      ${extraSections ? `<div class="reveal-actions">${extraSections}</div>` : ''}
      ${!sourceUrl && !visibleHints.length && !extraSections ? '<p class="no-content">Choose Edit to add the problem statement, hints, ideas, walkthrough, or solution.</p>' : ''}`;
    $('hintDisclaimer').hidden = visibleHints.length === 0;
    renderMarkdownMathAndAsy($('detailBody'));
  }

  function renderMarkdownMathAndAsy(root) {
    root.querySelectorAll('details').forEach((disclosure) => {
      disclosure.addEventListener('toggle', () => {
        if (!disclosure.open) return;
        if (window.MathJax?.typesetPromise) window.MathJax.typesetPromise([disclosure]).catch(() => {});
        renderAsyFigures(root);
      });
    });
    if (window.MathJax?.startup?.promise) {
      window.MathJax.startup.promise.then(() => window.MathJax.typesetPromise?.([root])).catch(() => {});
    } else if (window.MathJax?.typesetPromise) {
      window.MathJax.typesetPromise([root]).catch(() => {});
    }
    renderAsyFigures(root);
  }

  function openHintDetail(problemId, hintId) {
    const problem = problems.find((item) => item.id === problemId);
    const hint = problem?.hints?.find((item) => item.id === hintId);
    if (!problem || !hint) return;
    activeProblemId = problemId;
    activeHintId = hintId;
    const title = hint.title?.trim() || 'Hint';
    $('hintPageTitle').textContent = `${title} for ${problem.title}`;
    document.title = `${title} for ${problem.title}`;
    $('hintBackPuid').textContent = problem.title;
    $('hintRenderedContent').innerHTML = renderMarkdown(hint.content || '', { theoremCounter: 0 }, problem.id);
    $('hintPlainTextContent').textContent = hint.content || '';
    elements.home.hidden = true;
    elements.detail.hidden = true;
    elements.hintDetail.hidden = false;
    document.body.style.overflow = '';
    renderMarkdownMathAndAsy($('hintRenderedContent'));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function collectFormData() {
    const now = new Date().toISOString();
    const id = $('problemId').value || makeId();
    const existing = problems.find((problem) => problem.id === id);
    const topics = $('topicsInput').value.split(',').map((topic) => topic.trim()).filter(Boolean);
    const hints = [...elements.hintsEditor.querySelectorAll('.hint-editor')].map((item) => ({
      id: item.dataset.hintId || makeId(),
      title: item.querySelector('.hint-label-input').value.trim(),
      keywords: item.querySelector('.hint-keywords-input').value.trim(),
      content: item.querySelector('.hint-content-input').value.trim()
    })).filter((hint) => hint.title || hint.keywords || hint.content);
    const extras = Object.fromEntries(EXTRA_FIELDS.map((field) => [field.key, $(`extra_${field.key}`).value.trim()]));
    return {
      ...existing,
      ...extras,
      userEdited: true,
      id,
      title: $('titleInput').value.trim(),
      source: $('sourceInput').value.trim(),
      sourceUrl: $('sourceUrlInput').value.trim(),
      year: $('yearInput').value.trim(),
      topics: [...new Set(topics)],
      status: $('statusInput').value,
      difficulty: $('difficultyInput').value,
      statement: $('statementInput').value.trim(),
      hints,
      ideas: $('ideasInput').value.trim(),
      walkthrough: $('walkthroughInput').value.trim(),
      solution: $('solutionInput').value.trim(),
      asyFiles: pendingAsyFiles.map((file) => ({ name: file.name, content: file.content })),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
  }

  function exportBackup() {
    const backup = {
      app: 'Math Problem Archive',
      schemaVersion: 3,
      exportedAt: new Date().toISOString(),
      problems
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `math-problem-archive-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    showToast('Backup exported. Keep the JSON file somewhere safe.');
  }

  async function importBackup(file) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = Array.isArray(parsed) ? parsed : parsed.problems;
      if (!Array.isArray(incoming) || !incoming.every(isValidProblem)) {
        throw new Error('This file does not look like a problem archive backup.');
      }
      const mode = problems.length
        ? window.prompt('Type MERGE to add these problems, or REPLACE to overwrite this archive. Cancel to do nothing.', 'MERGE')
        : 'REPLACE';
      if (!mode) return;
      const normalizedMode = mode.trim().toUpperCase();
      if (!['MERGE', 'REPLACE'].includes(normalizedMode)) {
        showToast('Import cancelled. Enter MERGE or REPLACE next time.');
        return;
      }
      if (normalizedMode === 'REPLACE' && !window.confirm('Replace your current archive with this backup? Export a backup first if you need the current entries.')) return;
      const cleanIncoming = incoming.map(normalizeProblem);
      if (normalizedMode === 'REPLACE') problems = cleanIncoming;
      else {
        const byId = new Map(problems.map((problem) => [problem.id, problem]));
        cleanIncoming.forEach((problem) => byId.set(problem.id, problem));
        problems = [...byId.values()];
      }
      if (saveProblems()) {
        render();
        showToast(`${cleanIncoming.length} problem${cleanIncoming.length === 1 ? '' : 's'} imported.`);
      }
    } catch (error) {
      showToast(error.message || 'Could not read that backup file.');
    } finally {
      elements.importFile.value = '';
    }
  }

  // Adds the difficulty filter, the extra editor fields and the 0-12
  // difficulty scale without needing changes to index.html.
  function injectUi() {
    const levels = Array.from({ length: MAX_DIFFICULTY + 1 }, (_, level) => level);

    const makeRange = (id, word, label) => {
      const select = document.createElement('select');
      select.id = id;
      select.className = 'filter-select';
      select.setAttribute('aria-label', label);
      select.innerHTML = `<option value="any">${word}: any</option>` +
        levels.map((level) => `<option value="${level}">${word}: ${level}</option>`).join('');
      ['input', 'change'].forEach((eventName) => select.addEventListener(eventName, render));
      return select;
    };
    elements.difficultyMin = makeRange('difficultyMin', 'Min difficulty', 'Minimum difficulty');
    elements.difficultyMax = makeRange('difficultyMax', 'Max difficulty', 'Maximum difficulty');
    elements.topic.insertAdjacentElement('afterend', elements.difficultyMax);
    elements.topic.insertAdjacentElement('afterend', elements.difficultyMin);
    elements.search.placeholder = 'Search… (try d:4-7 for difficulty)';
    const browse = document.querySelector('.archive-tools');
    if (browse) browse.open = true;

    document.head.insertAdjacentHTML('beforeend', `<style>
      .diff-stat-row{display:grid;grid-template-columns:110px 1fr 48px;align-items:center;gap:10px;width:100%;padding:4px 8px;border:0;border-radius:5px;background:transparent;color:inherit;text-align:left;font-size:14px;cursor:pointer}
      .diff-stat-row:hover{background:#eef5ff}
      .diff-stat-bar{display:block;height:10px;border-radius:5px;background:#e3e8ee;overflow:hidden}
      .diff-stat-bar>span{display:block;height:100%;background:#1475e8}
      .diff-stat-count{text-align:right;font-variant-numeric:tabular-nums}
      .difficulty-search .toolbar{align-items:center}
    </style>`);

    const statsSection = document.querySelector('.statistics-section');
    if (statsSection) {
      const options = (selected) => levels.map((level) => `<option value="${level}"${level === selected ? ' selected' : ''}>${level}</option>`).join('');
      const panel = document.createElement('section');
      panel.className = 'statistics-section difficulty-search';
      panel.innerHTML = `<h2>Search by difficulty</h2>
        <p>List every problem between two difficulty levels (0 is easiest, ${MAX_DIFFICULTY} is hardest).</p>
        <div class="toolbar">
          <label>From <select id="diffSearchMin" class="filter-select">${options(4)}</select></label>
          <label>to <select id="diffSearchMax" class="filter-select">${options(7)}</select></label>
          <button class="button button-blue" id="diffSearchBtn" type="button">Search</button>
        </div>`;
      statsSection.insertAdjacentElement('beforebegin', panel);
      panel.insertAdjacentHTML('afterend', '<hr>');
      $('diffSearchBtn').addEventListener('click', () => {
        const a = Number($('diffSearchMin').value);
        const b = Number($('diffSearchMax').value);
        showDifficultyRange(Math.min(a, b), Math.max(a, b));
      });
      const countList = statsSection.querySelector('ul');
      const box = document.createElement('div');
      box.id = 'difficultyStats';
      (countList || statsSection).insertAdjacentElement(countList ? 'afterend' : 'beforeend', box);
      box.addEventListener('click', (event) => {
        const row = event.target.closest('[data-diff]');
        if (row) showDifficultyRange(Number(row.dataset.diff), Number(row.dataset.diff));
      });
    }

    elements.sort.insertAdjacentHTML('afterbegin', '<option value="difficulty-asc">Difficulty: easiest first</option>');
    const hardest = elements.sort.querySelector('option[value="difficulty"]');
    if (hardest) hardest.textContent = 'Difficulty: hardest first';
    elements.sort.value = 'difficulty-asc';

    $('difficultyInput').innerHTML = '<option value="">Not rated</option>' +
      levels.map((level) => `<option value="${level}">${level}</option>`).join('');

    const anchor = $('solutionInput').closest('label');
    anchor.insertAdjacentHTML('beforebegin', EXTRA_FIELDS.map((field) => {
      const control = field.rows
        ? `<textarea id="extra_${field.key}" rows="${field.rows}" placeholder="${escapeHtml(field.placeholder)}"></textarea>`
        : `<input id="extra_${field.key}" type="text" placeholder="${escapeHtml(field.placeholder)}">`;
      return `<label class="field section-field"><span>${escapeHtml(field.label)}</span>${control}</label>`;
    }).join(''));
  }

  // Main interactions
  $('newProblemBtn').addEventListener('click', () => {
    elements.newPuid.focus();
    elements.newPuid.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('createProblemBtn').addEventListener('click', () => {
    const puid = elements.newPuid.value.trim();
    if (!puid) {
      showToast('Enter a PUID first.');
      elements.newPuid.focus();
      return;
    }
    if (!/^[A-Za-z0-9]+$/.test(puid)) {
      showToast('Use only letters and digits in the PUID, as in the ARCH index.');
      elements.newPuid.focus();
      return;
    }
    const duplicate = problems.find((problem) => problem.title.toLowerCase() === puid.toLowerCase());
    if (duplicate) {
      showToast(`The problem ${puid} already exists. Use Find problem to open it.`);
      openDetail(duplicate.id);
      return;
    }
    const hyperlink = elements.newHyperlink.value.trim();
    if (hyperlink && !safeHttpUrl(hyperlink)) {
      showToast('Enter a valid http:// or https:// hyperlink.');
      elements.newHyperlink.focus();
      return;
    }
    const now = new Date().toISOString();
    const problem = {
      id: makeId(), title: puid, source: '', sourceUrl: hyperlink, year: '',
      topics: [], status: 'To solve', difficulty: '', statement: '', hints: [],
      ideas: '', walkthrough: '', solution: '', answer: '', discussion: '', solutionLinks: '', curator: '',
      asyFiles: [], createdAt: now, updatedAt: now
    };
    problems.unshift(problem);
    if (saveProblems()) {
      elements.newPuid.value = '';
      elements.newHyperlink.value = '';
      render();
      openDetail(problem.id);
      showToast('Problem created. Choose Edit to add its statement and notes.');
    }
  });
  $('lookupBtn').addEventListener('click', () => {
    const id = elements.picker.value;
    if (!id) {
      showToast('Choose a problem to look up.');
      elements.picker.focus();
      return;
    }
    openDetail(id);
  });
  elements.picker.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && elements.picker.value) openDetail(elements.picker.value);
  });
  $('backToIndex').addEventListener('click', () => {
    elements.detail.hidden = true;
    elements.hintDetail.hidden = true;
    elements.home.hidden = false;
    document.title = 'ARCH — Math Problem Archive';
    activeProblemId = null;
    activeHintId = null;
    hintIdToOpenAfterSave = null;
    document.body.style.overflow = '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('hintBackToProblem').addEventListener('click', () => {
    if (activeProblemId) openDetail(activeProblemId);
  });
  $('hintAddAnother').addEventListener('click', () => {
    const problem = problems.find((item) => item.id === activeProblemId);
    if (!problem) return;
    openEditor(problem);
    addHintEditor();
    const lastHint = elements.hintsEditor.querySelector('.hint-editor:last-child');
    hintIdToOpenAfterSave = lastHint?.dataset.hintId || null;
    setTimeout(() => { lastHint?.scrollIntoView({ behavior: 'smooth', block: 'center' }); lastHint?.querySelector('.hint-label-input')?.focus(); }, 100);
  });
  $('hintUpdate').addEventListener('click', () => {
    const problem = problems.find((item) => item.id === activeProblemId);
    if (problem && activeHintId) openEditor(problem, activeHintId);
  });
  $('hintDelete').addEventListener('click', () => {
    const problem = problems.find((item) => item.id === activeProblemId);
    const hint = problem?.hints?.find((item) => item.id === activeHintId);
    if (!problem || !hint || !window.confirm(`Delete “${hint.title || 'this hint'}”? This cannot be undone unless you have a backup.`)) return;
    problem.hints = problem.hints.filter((item) => item.id !== activeHintId);
    problem.userEdited = true;
    problem.updatedAt = new Date().toISOString();
    if (saveProblems()) { render(); openDetail(problem.id); showToast('Hint deleted.'); }
  });
  $('addHintDetailBtn').addEventListener('click', () => {
    const problem = problems.find((item) => item.id === activeProblemId);
    if (!problem) return;
    openEditor(problem);
    addHintEditor();
    const newHint = elements.hintsEditor.querySelector('.hint-editor:last-child');
    hintIdToOpenAfterSave = newHint?.dataset.hintId || null;
    setTimeout(() => {
      const lastHint = elements.hintsEditor.querySelector('.hint-editor:last-child');
      lastHint?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      lastHint?.querySelector('.hint-label-input')?.focus();
    }, 80);
  });
  $('exportBtn').addEventListener('click', exportBackup);
  $('backupExportBtn').addEventListener('click', exportBackup);
  $('importBtn').addEventListener('click', () => elements.importFile.click());
  $('backupImportBtn').addEventListener('click', () => elements.importFile.click());
  elements.importFile.addEventListener('change', (event) => importBackup(event.target.files?.[0]));
  $('addHintBtn').addEventListener('click', () => addHintEditor());
  $('testAsyBtn').addEventListener('click', async () => {
    const button = $('testAsyBtn');
    const status = $('asyEngineStatus');
    const output = $('asyTestOutput');
    button.disabled = true;
    status.textContent = 'Loading the WebAssembly compiler…';
    output.hidden = false;
    output.innerHTML = '<div class="asy-render-status">Compiling a small test diagram…</div>';
    try {
      const engine = await getAsyEngine();
      const version = asyEngineVersion || '';
      const files = Object.fromEntries(pendingAsyFiles.map((file) => [file.name, file.content]));
      const testSource = addEvanAsyDefaults('draw(unitcircle, blue+1.2bp);\ndot("O", origin, S);');
      const result = await engine.render(testSource, { files, format: 'svg' });
      output.innerHTML = sanitizeAsySvg(result.svg || result.output);
      status.textContent = `Compiler ready${version ? ` · ${version}` : ''}.`;
      if (Array.isArray(result.warnings) && result.warnings.length) {
        const warning = document.createElement('p');
        warning.className = 'asy-warning';
        warning.textContent = result.warnings.join(' ');
        output.appendChild(warning);
      }
    } catch (error) {
      const diagnosticText = Array.isArray(error?.diagnostics)
        ? error.diagnostics.map((item) => item.message || item.raw).filter(Boolean).join('\n')
        : '';
      const message = diagnosticText || error?.stderr || error?.message || 'Unknown Asymptote error.';
      status.textContent = 'Compiler test failed. See the error below.';
      output.innerHTML = `<div class="asy-error"><pre>${escapeHtml(message)}</pre></div>`;
    } finally {
      button.disabled = false;
    }
  });
  elements.asyFilesInput.addEventListener('change', async (event) => {
    const selected = [...(event.target.files || [])];
    for (const file of selected) {
      if (!/\.asy$/i.test(file.name)) {
        showToast(`${file.name}: only .asy files can be added.`);
        continue;
      }
      if (file.size > MAX_ASY_FILE_BYTES) {
        showToast(`${file.name} is too large. Keep each module below 300 KB.`);
        continue;
      }
      try {
        const content = await file.text();
        const name = file.name.replace(/[^\w.-]/g, '_');
        const existingIndex = pendingAsyFiles.findIndex((item) => item.name === name);
        const entry = { name, content };
        if (existingIndex >= 0) pendingAsyFiles[existingIndex] = entry;
        else pendingAsyFiles.push(entry);
      } catch (_error) {
        showToast(`Could not read ${file.name}.`);
      }
    }
    elements.asyFilesInput.value = '';
    updateAsyFilesList();
  });
  elements.asyFilesList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-asy-file]');
    if (!button) return;
    pendingAsyFiles.splice(Number(button.dataset.removeAsyFile), 1);
    updateAsyFilesList();
  });
  $('detailBody').addEventListener('click', (event) => {
    const hintButton = event.target.closest('[data-open-hint]');
    if (hintButton) { openHintDetail(activeProblemId, hintButton.dataset.openHint); return; }
    const retry = event.target.closest('[data-asy-retry]');
    if (!retry) return;
    const figure = retry.closest('.asy-figure');
    if (figure) {
      figure.dataset.asyState = '';
      renderAsyFigures($('detailBody'));
    }
  });
  elements.hintsEditor.addEventListener('click', (event) => {
    const removeButton = event.target.closest('[data-remove-hint]');
    if (!removeButton) return;
    removeButton.closest('.hint-editor')?.remove();
    updateHintEditorHeadings();
  });

  ['input', 'change'].forEach((eventName) => {
    elements.search.addEventListener(eventName, render);
    elements.status.addEventListener(eventName, render);
    elements.topic.addEventListener(eventName, render);
    elements.sort.addEventListener(eventName, render);
  });

  elements.list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-open]');
    if (button) openDetail(button.dataset.open);
  });

  elements.form.addEventListener('submit', (event) => {
    event.preventDefault();
    const wasHintPage = !elements.hintDetail.hidden && Boolean(activeHintId);
    const hintToReopen = hintIdToOpenAfterSave || activeHintId;
    const item = collectFormData();
    const index = problems.findIndex((problem) => problem.id === item.id);
    if (index >= 0) problems[index] = item;
    else problems.unshift(item);
    if (saveProblems()) {
      closeOverlay(elements.editor);
      render();
      showToast(index >= 0 ? 'Problem updated.' : 'Problem added.');
      if (((wasHintPage || hintIdToOpenAfterSave) && hintToReopen) && item.hints.some((hint) => hint.id === hintToReopen)) {
        openHintDetail(item.id, hintToReopen);
      } else {
        openDetail(item.id);
      }
      hintIdToOpenAfterSave = null;
    }
  });

  $('editProblemBtn').addEventListener('click', () => {
    const problem = problems.find((item) => item.id === activeProblemId);
    if (problem) openEditor(problem);
  });

  $('deleteProblemBtn').addEventListener('click', () => {
    const problem = problems.find((item) => item.id === activeProblemId);
    if (!problem || !window.confirm(`Delete “${problem.title}”? This cannot be undone unless you have a backup.`)) return;
    rememberDeleted(activeProblemId);
    problems = problems.filter((item) => item.id !== activeProblemId);
    saveProblems();
    elements.detail.hidden = true;
    elements.hintDetail.hidden = true;
    elements.home.hidden = false;
    document.title = 'ARCH — Math Problem Archive';
    activeProblemId = null;
    activeHintId = null;
    render();
    showToast('Problem deleted.');
  });

  document.querySelectorAll('[data-close]').forEach((button) => {
    button.addEventListener('click', () => closeOverlay($(button.dataset.close)));
  });
  elements.editor.addEventListener('click', (event) => {
    if (event.target === elements.editor) closeOverlay(elements.editor);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !elements.editor.hidden) closeOverlay(elements.editor);
    else if (event.key === 'Escape' && !elements.hintDetail.hidden && activeProblemId) openDetail(activeProblemId);
    if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && elements.editor.hidden && elements.detail.hidden) {
      event.preventDefault(); elements.search.focus();
    }
  });

  injectUi();
  render();
  loadSeedProblems();
})();
