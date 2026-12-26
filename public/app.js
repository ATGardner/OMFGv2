import {createTrailMap} from './map.js';
import {
  describeDuration,
  describePosition,
  describeSize,
  describeTimeLeft,
  pollDelay,
} from './progress.js';
import {readTrail} from './trail.js';
import {formatView, parseView} from './view.js';
import {coverRanges, limitRange} from './zooms.js';

const RETRY_DELAY = 10_000;
const WAITING_DELAY = 5000;

const $ = (id) => document.getElementById(id);
const form = $('form');
const minZoom = $('minZoom');
const maxZoom = $('maxZoom');

const startView = parseView(location.search);
const trailMap = createTrailMap($('map'), $('panel'), startView);

let sources = [];
// What was asked for, also while the selected source does not have all of it
let wantedZooms = startView.zooms ?? {minZoom: 10, maxZoom: 15};
// Tells the files that are selected now from those before them
let latestTrail = 0;
let timer = null;
// Tells an answer to an earlier poll from one that is still wanted
let latestPoll = 0;

/*
 * Keeps the address up to date, so that a reload, a bookmark or another computer
 * gets the same view. Replaced rather than added to the history, or the back
 * button would go through every move of the map.
 */
function showView() {
  const view = trailMap.getView();
  $('shownZoom').textContent = view.zoom;
  const source = getSource();
  if (source) {
    const search = formatView({
      ...view,
      zooms: {minZoom: minZoom.value, maxZoom: maxZoom.value},
      source: source.name,
    });
    history.replaceState(history.state, '', search + location.hash);
  }
}

function showFormError(message) {
  $('formError').textContent = message;
  $('formError').hidden = !message;
}

function getSource() {
  return sources.find(({name}) => name === $('source').value);
}

function describeZooms({minZoom: from, maxZoom: to}) {
  return from === to ? `${from}` : `${from} to ${to}`;
}

function showZooms(zooms) {
  minZoom.value = zooms.minZoom;
  maxZoom.value = zooms.maxZoom;
  $('zooms').textContent = describeZooms(zooms);
  const source = getSource();
  const lowest = Number(minZoom.min);
  const span = Number(minZoom.max) - lowest || 1;
  for (const [name, zoom] of [
    ['--low', source.minZoom],
    ['--from', zooms.minZoom],
    ['--to', zooms.maxZoom],
    ['--high', source.maxZoom],
  ]) {
    $('range').style.setProperty(name, (zoom - lowest) / span);
  }

  // When both thumbs are at the far end, only the lower one can still move.
  minZoom.style.zIndex = zooms.minZoom - lowest > span / 2 ? 1 : 0;
}

/*
 * The scale is the same for every source, so the thumbs can be dragged to
 * levels that this one does not have. They are put back at its nearest one.
 */
function moveZoom(input) {
  const isMin = input === minZoom;
  const zoom = Number(input.value);
  wantedZooms = limitRange(
    {
      minZoom: isMin
        ? Math.min(zoom, Number(maxZoom.value))
        : Number(minZoom.value),
      maxZoom: isMin
        ? Number(maxZoom.value)
        : Math.max(zoom, Number(minZoom.value)),
    },
    getSource(),
  );
  showZooms(wantedZooms);
  showView();
}

function showSource() {
  const source = getSource();
  if (!source) {
    return;
  }

  $('limits').textContent = describeZooms(source);
  showZooms(limitRange(wantedZooms, source));
  trailMap.showSource(source);
  showView();
}

async function showTrail(goThere) {
  const files = [...$('files').files];
  latestTrail += 1;
  const thisTrail = latestTrail;
  const problems = [];
  const shapes = await Promise.all(
    files.map((file) =>
      readTrail(file).catch((error) => {
        problems.push(`Could not read "${file.name}": ${error.message}.`);
        return null;
      }),
    ),
  );
  if (thisTrail !== latestTrail) {
    return;
  }

  try {
    trailMap.showTrail(shapes.filter(Boolean), goThere);
  } catch {
    problems.push('The trail has a location that cannot be shown.');
  }

  $('trailError').textContent = problems.join(' ');
  $('trailError').hidden = problems.length === 0;
}

async function loadSources() {
  try {
    const response = await fetch('sources');
    if (!response.ok) {
      throw new Error(await response.text());
    }

    sources = await response.json();
  } catch {
    showFormError('Could not load the list of maps. Reload to try again.');
    $('submit').disabled = true;
    return;
  }

  if (sources.length === 0) {
    showFormError('The server has no maps to choose from.');
    $('submit').disabled = true;
    return;
  }

  const scale = coverRanges(sources);
  for (const input of [minZoom, maxZoom]) {
    input.min = scale.minZoom;
    input.max = scale.maxZoom;
  }

  $('lowest').textContent = scale.minZoom;
  $('highest').textContent = scale.maxZoom;
  $('source').replaceChildren(...sources.map(({name}) => new Option(name)));
  if (sources.some(({name}) => name === startView.source)) {
    $('source').value = startView.source;
  }

  showSource();
}

function describeRefusal(status, message) {
  if (status === 429) {
    return 'Too many maps are waiting already. Try again later.';
  }

  if (status === 413) {
    return 'The files are too large. Up to 25 MB together is allowed.';
  }

  return message;
}

// Answers with the server's JSON, or shows why there is none.
async function send(path, data) {
  try {
    const response = await fetch(path, {method: 'POST', body: data});
    if (response.ok) {
      return await response.json();
    }

    showFormError(describeRefusal(response.status, await response.text()));
  } catch {
    showFormError('Could not reach the server. Try again.');
  }

  return null;
}

/*
 * Shows what is about to be sent, rather than the form, which can have changed
 * in the meantime.
 */
async function askToConfirm(data, {tiles, milliseconds, position}) {
  const app = [...$('outputType').options].find(
    ({value}) => value === data.get('outputType'),
  );
  for (const [id, value] of [
    [
      'confirmTrail',
      data
        .getAll('files')
        .map(({name}) => name)
        .join(', '),
    ],
    ['confirmSource', data.get('sourceName')],
    [
      'confirmZooms',
      describeZooms({
        minZoom: data.get('minZoom'),
        maxZoom: data.get('maxZoom'),
      }),
    ],
    ['confirmApp', app.text],
    ['confirmTiles', tiles.toLocaleString('en')],
    [
      'confirmTime',
      milliseconds === null ? 'Not known' : describeDuration(milliseconds),
    ],
    [
      'confirmHint',
      `The time is a rough guess, for downloading the tiles that the server does not have yet.${
        position
          ? ` Other maps are being created, so this one would be number ${position} in line.`
          : ''
      }`,
    ],
  ]) {
    $(id).textContent = value;
  }

  const dialog = $('confirm');
  dialog.returnValue = '';
  dialog.showModal();
  await new Promise((resolve) => {
    dialog.addEventListener('close', resolve, {once: true});
  });
  return dialog.returnValue === 'create';
}

async function submit(event) {
  event.preventDefault();
  showFormError('');
  const data = new FormData(form);
  const button = $('submit');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Counting the tiles…';
  const estimate = await send('estimate', data);
  button.textContent = label;
  if (estimate && (await askToConfirm(data, estimate))) {
    const job = await send('downloadTiles', data);
    if (job) {
      // In the address, so that a reload or a bookmark comes back to the job
      location.hash = job.id;
    }
  }

  button.disabled = false;
}

function showJob({
  title,
  text = '',
  hint = '',
  busy = false,
  downloads = [],
  sizes = [],
}) {
  document.title = `${title} - OMFG`;
  // The status is read out when it changes, so leave it alone when it doesn't.
  for (const [id, value] of [
    ['jobTitle', title],
    ['jobText', text],
    ['jobHint', hint],
  ]) {
    if ($(id).textContent !== value) {
      $(id).textContent = value;
    }
  }

  $('jobProgress').hidden = !busy;
  $('again').hidden = busy;
  $('downloads').replaceChildren(
    ...downloads.map((path, index) => {
      const link = document.createElement('a');
      link.href = path;
      link.textContent = decodeURIComponent(path.split('/').at(-1));
      if (typeof sizes[index] === 'number') {
        const size = document.createElement('span');
        size.className = 'hint';
        size.textContent = describeSize(sizes[index]);
        link.append(' ', size);
      }

      const item = document.createElement('li');
      item.append(link);
      return item;
    }),
  );
}

function describeMissing({failed, total} = {}) {
  return failed
    ? `${failed} of ${total} tiles could not be downloaded, so parts of the map are blank.`
    : '';
}

// Returns how long to wait before the next poll, or null when there is none.
function showStatus({status, result, tiles, position, downloads, sizes}) {
  if (status === 'Done') {
    showJob({
      title: 'Your map is ready',
      text: describeMissing(tiles),
      hint: 'The server deletes old maps, so download it soon.',
      downloads,
      sizes,
    });
    return null;
  }

  if (status === 'Failed') {
    showJob({title: 'The map could not be created', text: String(result)});
    return null;
  }

  if (position) {
    showJob({
      title: 'Your map is waiting',
      text: describePosition(position),
      hint: 'It starts when another map is done. You can close this page and come back to the same address later.',
      busy: true,
    });
    return WAITING_DELAY;
  }

  showJob({
    title: 'Creating your map',
    text: describeTimeLeft(result),
    hint: 'You can close this page and come back to the same address later.',
    busy: true,
  });
  return pollDelay(result);
}

async function askServer(id) {
  const response = await fetch(`queue/${encodeURIComponent(id)}`);
  if (response.status === 404) {
    return () => {
      showJob({
        title: 'This map is no longer here',
        text: 'The server deletes old maps. Create it again to get a new one.',
      });
      return null;
    };
  }

  if (!response.ok) {
    throw new Error(await response.text());
  }

  const job = await response.json();
  return () => showStatus(job);
}

function showUnreachable() {
  showJob({
    title: 'Could not reach the server',
    text: 'Trying again every few seconds.',
    busy: true,
  });
  return RETRY_DELAY;
}

async function poll() {
  clearTimeout(timer);
  timer = null;
  latestPoll += 1;
  const thisPoll = latestPoll;
  const show = await askServer(location.hash.slice(1)).catch(
    () => showUnreachable,
  );
  if (thisPoll !== latestPoll) {
    return;
  }

  const delay = show();
  if (delay !== null) {
    timer = setTimeout(poll, delay);
  }
}

function showPage() {
  const hasJob = location.hash.length > 1;
  form.hidden = hasJob;
  $('job').hidden = !hasJob;
  if (hasJob) {
    showJob({title: 'Looking up your map', busy: true});
    poll();
    return;
  }

  clearTimeout(timer);
  timer = null;
  latestPoll += 1;
  document.title = 'OMFG';
}

form.addEventListener('submit', submit);
$('source').addEventListener('change', showSource);
$('files').addEventListener('change', () => showTrail(true));
for (const input of [minZoom, maxZoom]) {
  input.addEventListener('input', () => moveZoom(input));
}

$('again').addEventListener('click', () => {
  location.hash = '';
});
addEventListener('hashchange', showPage);
// Browsers slow the timers of a hidden tab down.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && timer !== null) {
    poll();
  }
});

trailMap.onMove(showView);
showView();
showPage();
loadSources();
/*
 * A browser can keep the files of the form when the page is reloaded,
 * and the address has the place that was shown.
 */
showTrail(startView.zoom === undefined);
