import {describePosition, describeTimeLeft, pollDelay} from './progress.js';

const DEFAULT_MIN_ZOOM = 10;
const DEFAULT_MAX_ZOOM = 15;
const RETRY_DELAY = 10_000;
const WAITING_DELAY = 5000;

const $ = (id) => document.getElementById(id);
const form = $('form');
const minZoom = $('minZoom');
const maxZoom = $('maxZoom');

let sources = [];
let timer = null;
// Tells an answer to an earlier poll from one that is still wanted
let latestPoll = 0;

function showFormError(message) {
  $('formError').textContent = message;
  $('formError').hidden = !message;
}

function showZooms() {
  const lowest = Number(minZoom.min);
  const span = Number(minZoom.max) - lowest || 1;
  const from = Number(minZoom.value);
  const to = Number(maxZoom.value);
  const position = (zoom) => `${((zoom - lowest) / span) * 100}%`;
  $('zooms').textContent = from === to ? `${from}` : `${from} to ${to}`;
  $('range').style.setProperty('--from', position(from));
  $('range').style.setProperty('--to', position(to));
  // When both thumbs are at the far end, only the lower one can still move.
  minZoom.style.zIndex = from - lowest > span / 2 ? 1 : 0;
}

// Every address in brackets becomes a link that shows only its host.
function showAttribution(text) {
  const parts = text.split(/\((https?:\/\/[^)\s]+)\)/);
  $('attribution').replaceChildren(
    ...parts.map((part, index) => {
      if (index % 2 === 0) {
        return part;
      }

      const link = document.createElement('a');
      link.href = part;
      link.textContent = `(${new URL(part).host})`;
      return link;
    }),
  );
}

function showSource() {
  const source = sources.find(({name}) => name === $('source').value);
  if (!source) {
    return;
  }

  for (const input of [minZoom, maxZoom]) {
    // The browser moves a value that is out of range to the nearest end.
    input.min = source.minZoom;
    input.max = source.maxZoom;
  }

  $('lowest').textContent = source.minZoom;
  $('highest').textContent = source.maxZoom;
  showAttribution(source.attribution ?? '');
  showZooms();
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

  $('source').replaceChildren(...sources.map(({name}) => new Option(name)));
  showSource();
  minZoom.value = DEFAULT_MIN_ZOOM;
  maxZoom.value = DEFAULT_MAX_ZOOM;
  showZooms();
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

async function submit(event) {
  event.preventDefault();
  showFormError('');
  $('submit').disabled = true;
  try {
    const response = await fetch('downloadTiles', {
      method: 'POST',
      body: new FormData(form),
    });
    if (response.ok) {
      const {id} = await response.json();
      // In the address, so that a reload or a bookmark comes back to the job
      location.hash = id;
    } else {
      showFormError(describeRefusal(response.status, await response.text()));
    }
  } catch {
    showFormError('Could not reach the server. Try again.');
  } finally {
    $('submit').disabled = false;
  }
}

function showJob({title, text = '', hint = '', busy = false, downloads = []}) {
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
    ...downloads.map((path) => {
      const link = document.createElement('a');
      link.href = path;
      link.textContent = decodeURIComponent(path.split('/').at(-1));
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
function showStatus({status, result, tiles, position, downloads}) {
  if (status === 'Done') {
    showJob({
      title: 'Your map is ready',
      text: describeMissing(tiles),
      hint: 'The server deletes old maps, so download it soon.',
      downloads,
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
minZoom.addEventListener('input', () => {
  minZoom.value = Math.min(minZoom.value, maxZoom.value);
  showZooms();
});
maxZoom.addEventListener('input', () => {
  maxZoom.value = Math.max(minZoom.value, maxZoom.value);
  showZooms();
});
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

showPage();
loadSources();
