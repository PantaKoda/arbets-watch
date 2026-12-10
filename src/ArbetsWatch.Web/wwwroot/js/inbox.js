// The inbox page: candidates by tab, the keep/drop rules and the storage screen. Ad text and everything a worker
// posted are untrusted and enter the DOM through textContent only, as on the main page.
import {
  CONCEPT_RULE_KEYS, RETENTION_FIELDS, TABS, actionLabel, actionsFor, bytesText, conceptChoices, conceptRuleName, deadlineText,
  isConceptId, linesToList, listToLines, normalizeProfile, planLines, profileFileName, profileProblems, ratingLabel, retentionProblems,
  stateLabel, toggleConcept, worktimeBits, worktimeList,
} from './inbox-logic.js';
import { WORKTIME, adLink, ageText, placeSummary, publishedText, setAllSweden, setMunicipality, setRegion, toggleWorktime } from './logic.js';

const PAGE = 50;
const STATUS_POLL_MS = 30000;

const $ = (id) => document.getElementById(id);

let regions = [];
let view = 'list';
let tab = 'review';
let offset = 0;
let pipelineStatus = null;
let listGeneration = 0;

// The rules form: what was loaded, what is being edited, and which edit the last preview covered.
let savedVersion = 0;
let draft = normalizeProfile(null);
let previewedJson = null;
let observed = {};

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined && content !== null) node.textContent = content;
  return node;
}

function externalAnchor(href, label, className) {
  const anchor = el('a', className, label);
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function button(label, className, onClick) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function showNotice(message) {
  $('notice').textContent = message ?? '';
  $('notice').hidden = !message;
}

// ---- API ---------------------------------------------------------------------------------------------------

class ApiFailure extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = { Accept: 'application/json', 'X-ArbetsWatch': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(path, { method, signal, credentials: 'omit', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiFailure('The server could not be reached.', 0);
  }
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new ApiFailure(answer?.error ?? `The server answered ${response.status}.`, response.status);
  return answer;
}

function failed(error) {
  if (error?.name === 'AbortError') return;
  showNotice(error?.message ?? 'Something went wrong.');
}

// ---- Status and tabs ---------------------------------------------------------------------------------------

async function refreshStatus() {
  try {
    pipelineStatus = await api('/api/pipeline/status');
    renderStatus();
  } catch (error) {
    const status = $('status');
    status.dataset.kind = 'failed';
    $('status-text').textContent = error.statusCode === 404 ? 'Inbox is off on this server' : 'Server unreachable';
  }
}

function renderStatus() {
  const s = pipelineStatus;
  const status = $('status');
  if (s.lowDisk) {
    status.dataset.kind = 'warn';
    $('status-text').textContent = 'Paused: low disk';
  } else if (s.profileVersion === 0) {
    status.dataset.kind = 'warn';
    $('status-text').textContent = 'No rules yet';
  } else {
    status.dataset.kind = 'ok';
    $('status-text').textContent = `Watching · rules v${s.profileVersion}`;
  }

  const warning = $('disk-warning');
  warning.hidden = !s.lowDisk;
  warning.textContent = s.lowDisk
    ? `Free disk space is low (${bytesText(s.freeBytes)}). New ads are not taken in and downloads are paused until there is room. Open Storage to export and clear.`
    : '';

  const tabs = $('tabs');
  if (tabs.childElementCount === 0) {
    for (const t of TABS) {
      const b = button('', null, () => switchTab(t.id));
      b.setAttribute('role', 'tab');
      b.dataset.tab = t.id;
      tabs.append(b);
    }
  }
  for (const b of tabs.querySelectorAll('[data-tab]')) {
    const t = TABS.find((x) => x.id === b.dataset.tab);
    const count = s.tabs[t.id] ?? 0;
    b.textContent = count > 0 ? `${t.label} ${count}` : t.label;
    b.setAttribute('aria-selected', String(view === 'list' && tab === t.id));
  }
  $('view-rules-open').setAttribute('aria-selected', String(view === 'rules'));
  $('view-storage-open').setAttribute('aria-selected', String(view === 'storage'));
}

const TAB_HINTS = Object.freeze({
  review: 'Strongest ratings first, then the nearest deadline. Prepare papers to send an ad to the documents worker; no worker is needed to do that.',
  progress: 'Approved ads, papers being written, and papers ready.',
  applied: 'Ads you marked as applied.',
  rejected: 'Ads the rating turned down and ads you skipped.',
  filtered: 'Dropped by your rules, with the rule responsible. “Should have been kept” moves an ad to review and notes it against the rule.',
});

function switchView(next) {
  view = next;
  $('view-list').hidden = view !== 'list';
  $('view-rules').hidden = view !== 'rules';
  $('view-storage').hidden = view !== 'storage';
  showNotice(null);
  if (pipelineStatus) renderStatus();
  if (view === 'rules') loadRules();
  if (view === 'storage') loadStorage();
}

function switchTab(next) {
  tab = next;
  switchView('list');
  loadList();
}

// ---- Lists -------------------------------------------------------------------------------------------------

async function loadList({ more = false } = {}) {
  const generation = ++listGeneration;
  if (!more) offset = 0;
  $('tab-hint').textContent = TAB_HINTS[tab];
  try {
    const page = await api(`/api/pipeline/candidates?tab=${encodeURIComponent(tab)}&offset=${offset}&limit=${PAGE}`);
    if (generation !== listGeneration) return;
    const cards = $('cards');
    if (!more) cards.replaceChildren();
    for (const item of page.items) cards.append(buildCard(item));
    offset += page.items.length;
    $('more').hidden = !page.more;
    const empty = $('empty');
    empty.hidden = cards.childElementCount > 0;
    empty.textContent = pipelineStatus?.profileVersion === 0 && tab === 'review'
      ? 'No rules saved yet. Open Rules, choose places and save: ads arriving after that show up here.'
      : 'Nothing here.';
  } catch (error) {
    failed(error);
  }
}

function buildCard(item) {
  const card = $('card-template').content.firstElementChild.cloneNode(true);
  fillCard(card, item);
  return card;
}

function fillCard(card, item) {
  const now = Date.now();
  card.dataset.id = item.id;
  card.querySelector('.title').textContent = item.headline;
  card.querySelector('.employer').textContent = item.employer ?? '';
  card.querySelector('.place').textContent = item.place ?? '';
  const worktime = card.querySelector('.worktime');
  worktime.textContent = item.worktime ?? 'Hours not given';
  card.querySelector('.state').textContent = stateLabel(item.state);

  const rating = card.querySelector('.rating');
  rating.hidden = !item.rating;
  rating.textContent = ratingLabel(item.rating) ?? '';
  rating.dataset.verdict = item.rating ?? '';

  const deadline = card.querySelector('.deadline');
  const due = deadlineText(item.deadlineUtc, now);
  deadline.hidden = !due || !['new', 'triaging', 'shortlisted', 'approved', 'generating', 'ready'].includes(item.state);
  deadline.textContent = due?.text ?? '';
  deadline.classList.toggle('warn', Boolean(due?.urgent));
  card.querySelector('.gone').hidden = !item.unpublished;

  const reason = card.querySelector('.reason');
  const reasonText = item.state === 'filtered' || item.state === 'duplicate' || item.corrected
    ? joinSentences(item.corrected ? `You kept this although rule “${item.decisionRuleName}” dropped it.` : null, item.decisionReason)
    : item.ratingReason;
  reason.hidden = !reasonText;
  reason.textContent = reasonText ?? '';

  const gaps = card.querySelector('.gaps');
  gaps.replaceChildren(...(item.ratingGaps ?? []).map((g) => el('li', null, g)));
  gaps.hidden = gaps.childElementCount === 0;

  const docs = card.querySelector('.docs');
  const docText = item.docStatus === 'failed'
    ? `Papers failed${item.docNote ? `: ${item.docNote}` : ''}`
    : item.docStatus === 'ready' ? `Papers in folder “${item.docFolder}”${item.docNote ? ` (${item.docNote})` : ''}` : null;
  docs.hidden = !docText;
  docs.textContent = docText ?? '';

  const actions = card.querySelector('.card-actions');
  actions.replaceChildren();
  const available = actionsFor(item);
  available.forEach((action, index) => {
    actions.append(button(actionLabel(action), index === 0 && action !== 'undo' ? 'button primary' : 'button', () => act(card, item, action)));
  });
  actions.append(button('Details', 'button', () => showDetails(item.id)));
  const href = adLink(item.url);
  if (href) actions.append(externalAnchor(href, 'Platsbanken', 'button'));
  const when = item.publishedUtc ? publishedText(item.publishedUtc, now) : null;
  if (when) card.querySelector('.meta').append(el('time', 'when', when));
}

function joinSentences(...parts) {
  const text = parts.filter(Boolean).join(' ');
  return text || null;
}

async function act(card, item, action) {
  for (const b of card.querySelectorAll('button')) b.disabled = true;
  try {
    const answer = await api(`/api/pipeline/candidates/${encodeURIComponent(item.id)}/action`, { method: 'POST', body: { action } });
    const next = answer.item;
    const stays = next && TABS_STATES[tab].includes(next.state);
    if (stays) {
      // A fresh card: an undo comes from a card that only says where the ad went.
      card.replaceWith(buildCard(next));
    } else {
      card.classList.add('leaving');
      card.replaceChildren(el('p', 'muted small moved', `${stateLabel(next?.state ?? item.state)}: moved to ${tabOf(next?.state)}.`));
      if (next?.canUndo) card.append(button('Undo', 'button', () => act(card, next, 'undo')));
    }
    refreshStatus();
  } catch (error) {
    failed(error);
    for (const b of card.querySelectorAll('button')) b.disabled = false;
  }
}

// Mirrors the server's tab definitions (States.Tabs), only to know whether an acted-on card stays on screen.
const TABS_STATES = Object.freeze({
  review: ['new', 'triaging', 'shortlisted', 'pending'],
  progress: ['approved', 'generating', 'ready'],
  applied: ['applied'],
  rejected: ['rejected', 'skipped'],
  filtered: ['filtered', 'duplicate'],
});

function tabOf(state) {
  const id = Object.keys(TABS_STATES).find((key) => TABS_STATES[key].includes(state));
  return TABS.find((t) => t.id === id)?.label ?? 'another tab';
}

// ---- Details -----------------------------------------------------------------------------------------------

async function showDetails(id) {
  const dialog = $('details');
  const body = $('details-body');
  body.replaceChildren(el('p', 'muted', 'Loading…'));
  if (!dialog.open) dialog.showModal();
  try {
    const d = await api(`/api/pipeline/candidates/${encodeURIComponent(id)}`);
    const item = d.item;
    $('details-title').textContent = item.headline;
    $('details-subtitle').textContent = [item.employer, item.place, stateLabel(item.state)].filter(Boolean).join(' · ');
    body.replaceChildren();

    const why = section('Why it is here');
    why.append(el('p', null, item.decisionReason ?? (d.origin === 'manual' ? 'You chose to prepare papers for it from the full list.' : 'Not decided yet.')));
    if (item.rating) {
      why.append(el('p', null, `${ratingLabel(item.rating)}: ${item.ratingReason ?? ''}`));
      if (item.ratingGaps.length > 0) why.append(el('p', 'muted small', `Gaps: ${item.ratingGaps.join('; ')}`));
    }
    body.append(why);

    const facts = section('The job');
    const list = el('dl', 'facts');
    const rows = [
      ['Occupation', d.occupation?.label],
      ['Group', d.occupationGroup?.label],
      ['Field', d.occupationField?.label],
      ['Employment', [d.employmentType?.label, d.duration?.label].filter(Boolean).join(', ')],
      ['Hours', item.worktime],
      ['Org. number', d.orgNumber],
      ['Driving licence', d.drivingLicenceRequired === true ? 'Required' : d.drivingLicenceRequired === false ? 'Not required' : null],
      ['Experience', d.experienceRequired === true ? 'Required' : d.experienceRequired === false ? 'Not required' : null],
      ['Published', item.publishedUtc ? publishedText(item.publishedUtc, Date.now()) : null],
      ['Apply by', item.deadlineUtc ? publishedText(item.deadlineUtc, Date.now()) : null],
      ['Details', d.detailsStatus === 'missing' ? 'Could not be fetched from JobSearch' : d.detailsStatus === 'pending' ? 'Being fetched' : null],
      ['Ad ID', item.id],
    ];
    for (const [label, value] of rows) {
      if (value) list.append(el('dt', null, label), el('dd', null, value));
    }
    facts.append(list);
    const href = adLink(item.url);
    if (href) facts.append(externalAnchor(href, 'Open on Platsbanken', 'button primary'));
    body.append(facts);

    if (d.requirements.length > 0) {
      const part = section('Qualifications');
      const table = el('dl', 'facts');
      for (const r of d.requirements) {
        const value = el('dd', null, r.label);
        value.append(el('span', r.required ? 'tag required' : 'tag', r.required ? 'Required' : 'Merit'));
        table.append(el('dt', null, r.category), value);
      }
      part.append(table);
      body.append(part);
    }

    const text = section('About the job');
    text.append(d.description
      ? el('p', 'description', d.description)
      : el('p', 'muted', d.textDropped ? 'The text was removed by retention; open the ad on Platsbanken.' : 'No text stored.'));
    body.append(text);
  } catch (error) {
    body.replaceChildren(el('p', 'muted', error.message ?? 'Could not load the ad.'));
  }
}

function section(title) {
  const part = el('section');
  part.append(el('h3', null, title));
  return part;
}

// ---- Rules -------------------------------------------------------------------------------------------------

async function loadRules() {
  try {
    const [current, seen] = await Promise.all([api('/api/pipeline/profile'), api('/api/pipeline/occupations?days=30')]);
    observed = seen;
    savedVersion = current.version;
    draft = normalizeProfile(current.profile);
    $('rules-version').textContent = current.version === 0
      ? 'No rules saved yet. Nothing enters the inbox until rules are saved; ads already downloaded then are not taken in.'
      : `Rules version ${current.version}, saved ${publishedText(current.savedUtc, Date.now())}.`;
    previewedJson = null;
    $('preview-result').hidden = true;
    fillRules();
  } catch (error) {
    failed(error);
  }
}

function fillRules() {
  syncPlaces();
  renderWorktime();
  $('title-require').value = listToLines(draft.title.require);
  $('title-exclude').value = listToLines(draft.title.exclude);
  $('description-require').value = listToLines(draft.description.require);
  $('description-exclude').value = listToLines(draft.description.exclude);
  $('exclude-employers').value = listToLines(draft.excludeEmployers);
  $('drop-licence').checked = draft.dropIfDrivingLicenceRequired;
  $('drop-experience').checked = draft.dropIfExperienceRequired;
  $('repost-enabled').checked = draft.repost.enabled;
  $('repost-days').value = String(draft.repost.days);
  renderConceptRules();
  rulesChanged();
}

/** Reads the text fields back into the draft. Places, hours and concepts update the draft as they are clicked. */
function readRules() {
  draft = {
    ...draft,
    title: { require: linesToList($('title-require').value), exclude: linesToList($('title-exclude').value) },
    description: { require: linesToList($('description-require').value), exclude: linesToList($('description-exclude').value) },
    excludeEmployers: linesToList($('exclude-employers').value),
    dropIfDrivingLicenceRequired: $('drop-licence').checked,
    dropIfExperienceRequired: $('drop-experience').checked,
    repost: { enabled: $('repost-enabled').checked, days: Number.parseInt($('repost-days').value, 10) },
  };
  return draft;
}

function rulesChanged() {
  const profile = readRules();
  const problems = profileProblems(profile);
  const list = $('rules-problems');
  list.replaceChildren(...problems.map((p) => el('li', null, p)));
  list.hidden = problems.length === 0;
  const current = JSON.stringify(profile);
  $('save').disabled = problems.length > 0 || current !== previewedJson;
  $('preview').disabled = problems.length > 0;
  $('preview-result').classList.toggle('stale', previewedJson !== null && current !== previewedJson);
}

function renderConceptRules() {
  const box = $('concept-rules');
  for (const old of box.querySelectorAll('.concept-rule')) old.remove();
  for (const key of CONCEPT_RULE_KEYS) {
    const rule = draft[key];
    const part = el('details', 'concept-rule');
    part.open = rule.mode !== 'off';
    const summary = el('summary', null, conceptRuleName(key));
    const chosenCount = rule.mode === 'off' ? 'off' : `${rule.mode === 'keepOnly' ? 'keep only' : 'exclude'} ${rule.concepts.length}`;
    summary.append(el('span', 'muted small', ` (${chosenCount})`));
    part.append(summary);

    const mode = el('select');
    mode.setAttribute('aria-label', `${conceptRuleName(key)}: rule`);
    for (const [value, label] of [['off', 'Off'], ['keepOnly', 'Keep only these'], ['exclude', 'Drop these']]) {
      const option = el('option', null, label);
      option.value = value;
      mode.append(option);
    }
    mode.value = rule.mode;
    mode.addEventListener('change', () => {
      draft = { ...draft, [key]: { ...draft[key], mode: mode.value } };
      renderConceptRules();
      rulesChanged();
    });
    part.append(mode);

    const choices = conceptChoices(observed[key], rule.concepts);
    const chosen = new Set(rule.concepts.map((c) => c.id));
    const options = el('div', 'concepts');
    if (choices.length === 0) options.append(el('p', 'muted small', 'None seen in the last 30 days yet.'));
    for (const c of choices) {
      const row = el('label', 'check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = chosen.has(c.id);
      box.addEventListener('change', () => {
        draft = { ...draft, [key]: toggleConcept(draft[key], c, box.checked) };
        rulesChanged();
      });
      row.append(box, el('span', null, c.count > 0 ? `${c.label} (${c.count})` : `${c.label} (not seen lately)`));
      options.append(row);
    }
    part.append(options);

    const add = el('div', 'actions');
    const id = el('input');
    id.type = 'text';
    id.placeholder = 'Concept ID, e.g. apaJ_2ja_LuF';
    id.setAttribute('aria-label', `${conceptRuleName(key)}: add by concept ID`);
    id.spellcheck = false;
    add.append(id, button('Add', 'button', () => {
      const value = id.value.trim();
      if (!isConceptId(value)) {
        showNotice('A concept ID is letters, digits, “_” and “-”, as Platsbanken writes them.');
        return;
      }
      draft = { ...draft, [key]: toggleConcept(draft[key], { id: value, label: value }, true) };
      renderConceptRules();
      rulesChanged();
    }));
    part.append(add);
    box.append(part);
  }
}

async function preview() {
  const profile = readRules();
  const json = JSON.stringify(profile);
  const days = Number.parseInt($('preview-days').value, 10);
  const result = $('preview-result');
  result.hidden = false;
  result.classList.remove('stale');
  result.replaceChildren(el('p', 'muted', 'Testing…'));
  try {
    const p = await api('/api/pipeline/profile/preview', { method: 'POST', body: { profile, days } });
    previewedJson = json;
    renderPreview(p);
    rulesChanged();
  } catch (error) {
    result.replaceChildren(el('p', 'muted', error.message));
  }
}

function renderPreview(p) {
  const result = $('preview-result');
  result.replaceChildren();
  result.append(el('h3', null, `Preview: last ${p.days} days`));
  const summary = el('dl', 'facts');
  for (const [label, value] of [
    ['Ads in the inbox then', p.evaluated],
    ['Would be kept', p.kept],
    ['Would be dropped', p.dropped],
    ['Reposts', p.duplicates],
    ['Would change if re-run', p.wouldChange],
    ['Already acted on (not changed)', p.alreadyHandled],
    ['Still fetching details', p.awaitingDetails],
    ['Would be added by a re-run', p.notYetCandidates],
  ]) {
    summary.append(el('dt', null, label), el('dd', null, String(value)));
  }
  result.append(summary);

  if (p.perRule.length > 0) {
    result.append(el('h3', null, 'Dropped by rule'));
    const rules = el('dl', 'facts');
    for (const r of p.perRule) rules.append(el('dt', null, r.name), el('dd', null, String(r.count)));
    result.append(rules);
  }

  for (const [title, samples] of [['Examples kept', p.keptSamples], ['Examples dropped', p.droppedSamples]]) {
    if (samples.length === 0) continue;
    result.append(el('h3', null, title));
    const list = el('ul', 'samples');
    for (const s of samples) {
      const item = el('li');
      item.append(el('strong', null, s.headline), el('span', 'muted small', ` ${[s.employer, s.place].filter(Boolean).join(' · ')}`));
      item.append(el('p', 'small', s.reason));
      list.append(item);
    }
    result.append(list);
  }
  const e = p.earlier;
  if (e.ads > 0) {
    result.append(el('h3', null, `Earlier ads not in the inbox: ${e.ads}`));
    result.append(el('p', 'muted small',
      'An estimate on title, place, hours and employer name only: occupation, employment, licence, experience, description and repost rules need details, which a re-run fetches.'));
    const estimate = el('dl', 'facts');
    estimate.append(el('dt', null, 'Would be kept'), el('dd', null, String(e.kept)));
    for (const r of e.perRule) estimate.append(el('dt', null, `Dropped: ${r.name}`), el('dd', null, String(r.count)));
    result.append(estimate);
    if (e.droppedSamples.length > 0) {
      const list = el('ul', 'samples');
      for (const s of e.droppedSamples) {
        const item = el('li');
        item.append(el('strong', null, s.headline), el('span', 'muted small', ` ${[s.employer, s.place].filter(Boolean).join(' · ')}`));
        item.append(el('p', 'small', s.reason));
        list.append(item);
      }
      result.append(list);
    }
  }
  result.append(el('p', 'muted small', 'Nothing has changed yet. Save to use these rules for new ads; re-run to apply them to earlier ones.'));
}

async function saveRules() {
  const profile = readRules();
  if (JSON.stringify(profile) !== previewedJson) return;
  try {
    const answer = await api('/api/pipeline/profile', { method: 'POST', body: { profile, baseVersion: savedVersion } });
    showNotice(`Saved as rules version ${answer.version}. New ads are decided with them; use Re-run for earlier ones.`);
    await loadRules();
    refreshStatus();
  } catch (error) {
    failed(error);
  }
}

async function rerun() {
  const days = Number.parseInt($('rerun-days').value, 10);
  if (!window.confirm(`Decide again, with the saved rules, the untouched ads of the last ${days} days?`)) return;
  try {
    const answer = await api('/api/pipeline/profile/rerun', { method: 'POST', body: { days } });
    showNotice(`${answer.changed} ads moved, ${answer.added} earlier ads taken in (their details are being fetched).`);
    refreshStatus();
  } catch (error) {
    failed(error);
  }
}

function exportRules() {
  const blob = new Blob([JSON.stringify(readRules(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = el('a');
  link.href = url;
  link.download = profileFileName(savedVersion, Date.now());
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function importRules(file) {
  if (!file) return;
  if (file.size > 64 * 1024) {
    showNotice('That file is too big to be a rules file.');
    return;
  }
  try {
    draft = normalizeProfile(JSON.parse(await file.text()));
    previewedJson = null;
    fillRules();
    showNotice('Loaded into the form. Preview, then save to use it.');
  } catch {
    showNotice('That file is not a rules file.');
  }
}

// ---- Places (the same picker as the main page, on the draft) -------------------------------------------------

function placeFilter() {
  return { ...draft.places, worktime: worktimeBits(draft.worktime) };
}

function applyPlaceFilter(filter) {
  draft = { ...draft, places: { allSweden: filter.allSweden, regions: filter.regions, municipalities: filter.municipalities } };
  syncPlaces();
  rulesChanged();
}

function buildPlaces() {
  const tree = $('place-tree');
  tree.replaceChildren();
  for (const region of regions) {
    const group = el('details', 'region');
    group.dataset.search = region.label.toLowerCase();
    const head = el('summary');
    const label = el('label');
    const check = el('input');
    check.type = 'checkbox';
    check.dataset.region = region.id;
    check.addEventListener('change', () => applyPlaceFilter(setRegion(placeFilter(), region, check.checked)));
    check.addEventListener('click', (event) => event.stopPropagation());
    label.addEventListener('click', (event) => event.stopPropagation());
    label.append(check, el('span', null, region.label));
    head.append(label);
    group.append(head);
    const inner = el('div', 'municipalities');
    for (const municipality of region.municipalities) {
      const row = el('label', 'municipality');
      row.dataset.search = municipality.label.toLowerCase();
      const box = el('input');
      box.type = 'checkbox';
      box.dataset.municipality = municipality.id;
      box.dataset.parent = region.id;
      box.addEventListener('change', () => applyPlaceFilter(setMunicipality(placeFilter(), municipality.id, box.checked)));
      row.append(box, el('span', null, municipality.label));
      inner.append(row);
    }
    group.append(inner);
    tree.append(group);
  }
}

function syncPlaces() {
  const filter = placeFilter();
  $('place-all').checked = filter.allSweden;
  const selectedRegions = new Set(filter.regions);
  const selectedMunicipalities = new Set(filter.municipalities);
  for (const box of $('place-tree').querySelectorAll('input[data-region]')) {
    box.checked = selectedRegions.has(box.dataset.region);
    box.indeterminate = false;
  }
  for (const box of $('place-tree').querySelectorAll('input[data-municipality]')) {
    const covered = filter.allSweden || selectedRegions.has(box.dataset.parent);
    box.checked = covered || selectedMunicipalities.has(box.dataset.municipality);
    box.disabled = covered;
    if (box.checked && !covered) {
      $('place-tree').querySelector(`input[data-region="${CSS.escape(box.dataset.parent)}"]`).indeterminate = true;
    }
  }
  const any = filter.allSweden || filter.regions.length > 0 || filter.municipalities.length > 0;
  $('place-summary').textContent = any ? placeSummary(filter, regions) : 'Choose places';
}

function filterPlaces(text) {
  const needle = text.trim().toLowerCase();
  for (const group of $('place-tree').querySelectorAll('.region')) {
    let any = false;
    for (const row of group.querySelectorAll('.municipality')) {
      const show = !needle || row.dataset.search.includes(needle);
      row.hidden = !show;
      any ||= show && Boolean(needle);
    }
    const regionMatch = group.dataset.search.includes(needle);
    group.hidden = Boolean(needle) && !regionMatch && !any;
    group.open = Boolean(needle) && any;
    if (regionMatch && needle) {
      for (const row of group.querySelectorAll('.municipality')) row.hidden = false;
    }
  }
}

function renderWorktime() {
  const bits = worktimeBits(draft.worktime);
  for (const b of document.querySelectorAll('[data-worktime]')) {
    b.setAttribute('aria-pressed', String((bits & WORKTIME[b.dataset.worktime]) !== 0));
  }
}

// ---- Storage -----------------------------------------------------------------------------------------------

let storageInfo = null;

async function loadStorage() {
  try {
    storageInfo = await api('/api/pipeline/storage');
    renderStorage();
  } catch (error) {
    failed(error);
  }
}

function renderStorage() {
  const s = storageInfo;
  const now = Date.now();
  const facts = $('storage-facts');
  facts.replaceChildren();
  for (const [label, value] of [
    ['Ad cache', `${bytesText(s.cacheBytes)} · ${s.cacheAds.toLocaleString('sv-SE')} current ads`],
    ['Inbox database', `${bytesText(s.pipelineBytes)} · ${s.rows.candidates.toLocaleString('sv-SE')} ads, ${s.rows.withText} with text`],
    ['Applied log', s.rows.applied === 1 ? '1 entry' : `${s.rows.applied} entries`],
    ['Logs', bytesText(s.logBytes)],
    ['Free on the data disk', s.freeBytes === null ? 'unknown' : `${bytesText(s.freeBytes)} (intake pauses below ${bytesText(s.minFreeBytes)})`],
    ['Last export', s.lastExportUtc ? `${ageText(Date.parse(s.lastExportUtc), now)} · ${bytesText(s.lastExportBytes)}` : 'never'],
    ['Last pruning', s.lastPruneUtc ? ageText(Date.parse(s.lastPruneUtc), now) : 'not yet'],
  ]) {
    facts.append(el('dt', null, label), el('dd', null, value));
  }
  $('export-state').textContent = s.unexportedChanges
    ? 'There are changes since the last export.'
    : 'Everything is in the last export.';
  $('export-state').classList.toggle('warn-text', s.unexportedChanges);

  const retention = $('retention');
  retention.replaceChildren();
  for (const [key, label] of RETENTION_FIELDS) {
    const row = el('label', 'field');
    const input = el('input');
    input.type = 'number';
    input.min = '1';
    input.max = '3650';
    input.inputMode = 'numeric';
    input.value = String(s.retention[key]);
    input.dataset.key = key;
    row.append(el('span', null, label), input, el('span', 'muted small', 'days'));
    retention.append(row);
  }
  $('clear-preview').hidden = true;
}

async function startExport() {
  try {
    const ticket = await api('/api/pipeline/export-ticket', { method: 'POST', body: {} });
    // The link works once, for two minutes; the browser's own download takes the stream.
    window.location.assign(ticket.url);
    setTimeout(loadStorage, 5000);
  } catch (error) {
    failed(error);
  }
}

async function saveRetention() {
  const policy = {};
  for (const input of $('retention').querySelectorAll('input[data-key]')) policy[input.dataset.key] = Number.parseInt(input.value, 10);
  const problems = retentionProblems(policy);
  if (problems.length > 0) {
    showNotice(problems.join(' '));
    return;
  }
  try {
    await api('/api/pipeline/storage/retention', { method: 'POST', body: policy });
    showNotice('Retention periods saved.');
    loadStorage();
  } catch (error) {
    failed(error);
  }
}

async function showClearPlan() {
  try {
    const include = $('clear-unexported').checked;
    const plan = await api(`/api/pipeline/storage/clear-preview${include ? '?includeUnexported=1' : ''}`);
    const lines = planLines(plan);
    $('clear-lines').replaceChildren(...(lines.length > 0 ? lines : ['Nothing is old enough to delete.']).map((l) => el('li', null, l)));
    const held = plan.heldBackUnexported;
    $('clear-unexported-row').hidden = held === 0 && !include;
    $('clear-unexported-text').textContent = include
      ? 'Including rows not in an export yet'
      : `Also delete ${held} rows that are not in an export yet (download an export first to keep them)`;
    $('clear-confirm').disabled = lines.length === 0;
    $('clear-preview').hidden = false;
  } catch (error) {
    failed(error);
  }
}

async function clearNow() {
  const includeUnexported = $('clear-unexported').checked;
  try {
    const done = await api('/api/pipeline/storage/clear', { method: 'POST', body: { includeUnexported } });
    const lines = planLines(done);
    showNotice(lines.length > 0 ? `Deleted: ${lines.join('; ')}.` : 'Nothing was deleted.');
    $('clear-unexported').checked = false;
    loadStorage();
  } catch (error) {
    failed(error);
  }
}

async function clearLogs() {
  try {
    await api('/api/pipeline/storage/clear-logs', { method: 'POST', body: {} });
    showNotice('Logs cleared.');
    loadStorage();
  } catch (error) {
    failed(error);
  }
}

async function resetCache() {
  try {
    await api('/api/pipeline/storage/reset-cache', { method: 'POST', body: { confirm: 'reset' } });
    showNotice('The server is restarting and downloads all current ads again. This page reconnects by itself.');
    $('reset-confirm').value = '';
    $('reset-cache').disabled = true;
  } catch (error) {
    failed(error);
  }
}

// ---- Start -------------------------------------------------------------------------------------------------

function wire() {
  $('refresh').addEventListener('click', () => {
    refreshStatus();
    if (view === 'list') loadList();
    if (view === 'storage') loadStorage();
  });
  $('more').addEventListener('click', () => loadList({ more: true }));
  $('view-rules-open').addEventListener('click', () => switchView('rules'));
  $('view-storage-open').addEventListener('click', () => switchView('storage'));
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
    });
  }

  $('rules').addEventListener('input', rulesChanged);
  $('rules').addEventListener('submit', (event) => event.preventDefault());
  $('preview').addEventListener('click', preview);
  $('save').addEventListener('click', saveRules);
  $('rerun').addEventListener('click', rerun);
  $('export-rules').addEventListener('click', exportRules);
  $('import-rules').addEventListener('change', (event) => {
    importRules(event.target.files?.[0]);
    event.target.value = '';
  });
  $('places-open').addEventListener('click', () => $('places').showModal());
  $('place-all').addEventListener('change', (event) => applyPlaceFilter(setAllSweden(placeFilter(), event.target.checked)));
  $('place-search').addEventListener('input', (event) => filterPlaces(event.target.value));
  for (const b of document.querySelectorAll('[data-worktime]')) {
    b.addEventListener('click', () => {
      const next = toggleWorktime({ worktime: worktimeBits(draft.worktime) }, WORKTIME[b.dataset.worktime]);
      draft = { ...draft, worktime: worktimeList(next.worktime) };
      renderWorktime();
      rulesChanged();
    });
  }

  $('export').addEventListener('click', startExport);
  $('retention-save').addEventListener('click', saveRetention);
  $('clear-plan').addEventListener('click', showClearPlan);
  $('clear-unexported').addEventListener('change', showClearPlan);
  $('clear-confirm').addEventListener('click', clearNow);
  $('clear-logs').addEventListener('click', clearLogs);
  $('reset-confirm').addEventListener('input', (event) => {
    $('reset-cache').disabled = event.target.value.trim() !== 'reset';
  });
  $('reset-cache').addEventListener('click', resetCache);
}

async function start() {
  wire();
  try {
    regions = await api('/api/places');
    buildPlaces();
  } catch (error) {
    failed(error);
  }
  await refreshStatus();
  const wanted = window.location.hash.slice(1);
  if (wanted === 'rules' || wanted === 'storage') switchView(wanted);
  else switchTab(TABS.some((t) => t.id === wanted) ? wanted : 'review');
  setInterval(() => {
    if (document.visibilityState === 'visible') refreshStatus();
  }, STATUS_POLL_MS);
}

start();
