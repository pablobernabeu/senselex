// Atlas front end. It talks to the same-origin API, lists languages and norms,
// and submits a single rating. It is written as a small module with no build
// step and no third-party code, which keeps it auditable and lets the content
// security policy stay strict.

// Labels as worded on the Lancaster Sensorimotor Norms' rating screens (Lynott et
// al., 2020), the same as in the browser edition and the jsPsych plugin. "Head
// excluding mouth" keeps speaking and eating under mouth, where the published
// norms put them.
const DIMENSIONS = [
  ['touch', 'By feeling through touch'],
  ['hearing', 'By hearing'],
  ['smell', 'By smelling'],
  ['taste', 'By tasting'],
  ['vision', 'By seeing'],
  ['interoception', 'By sensations inside your body'],
  ['mouth_throat', 'Mouth / throat'],
  ['hand_arm', 'Hand / arm'],
  ['foot_leg', 'Foot / leg'],
  ['head', 'Head excluding mouth'],
  ['torso', 'Torso'],
];

const select = document.querySelector('#language-select');
const normsBody = document.querySelector('#norms-body');
const normsStatus = document.querySelector('#norms-status');
const downloadCsv = document.querySelector('#download-csv');
const downloadMeta = document.querySelector('#download-meta');
const ratingGrid = document.querySelector('#rating-grid');
const ratingForm = document.querySelector('#rating-form');
const formStatus = document.querySelector('#form-status');
const submitButton = ratingForm.querySelector('button[type="submit"]');

function buildRatingGrid() {
  for (const [key, label] of DIMENSIONS) {
    const row = document.createElement('div');
    row.className = 'rating-row';
    const id = `rating-${key}`;
    const labelEl = document.createElement('label');
    labelEl.setAttribute('for', id);
    labelEl.textContent = label;
    const input = document.createElement('input');
    input.type = 'number';
    input.id = id;
    input.name = key;
    input.min = '0';
    input.max = '5';
    input.step = '0.5';
    input.inputMode = 'decimal';
    row.append(labelEl, input);
    ratingGrid.append(row);
  }
}

// The server lets norms be cached for a minute. The page asks for them afresh, so
// that a rating just contributed shows in the table.
async function getJson(url) {
  const response = await fetch(url, { cache: 'no-cache', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Request failed: ${response.status}`);
  return response.json();
}

async function loadLanguages() {
  try {
    const data = await getJson('/v1/languages?limit=200');
    select.replaceChildren();
    if (data.rows.length === 0) {
      const option = document.createElement('option');
      option.textContent = 'No languages yet';
      option.value = '';
      select.append(option);
      return;
    }
    for (const language of [...data.rows].sort((a, b) => a.name.localeCompare(b.name))) {
      const option = document.createElement('option');
      option.value = language.code;
      option.textContent = `${language.name} (${language.code})`;
      select.append(option);
    }
    await loadNorms(select.value);
  } catch (error) {
    normsStatus.textContent = `Could not load languages: ${error.message}`;
  }
}

async function loadNorms(language) {
  if (!language) return;
  normsStatus.textContent = 'Loading norms…';
  normsBody.replaceChildren();
  try {
    const data = await getJson(`/v1/norms/sensorimotor?language=${encodeURIComponent(language)}&limit=200`);
    if (data.rows.length === 0) {
      normsStatus.textContent = 'No norms recorded for this language yet.';
    } else {
      normsStatus.textContent = `${data.total} word${data.total === 1 ? '' : 's'} with ratings.`;
      for (const row of data.rows) {
        const tr = document.createElement('tr');
        tr.append(
          cell(row.conceptId),
          cell(row.word, 'word', true),
          cell(row.nRecords),
          cell(row.dominantModality ?? ''),
          cell(format(row.maximumPerceptualStrength)),
          cell(format(row.modalityExclusivity)),
        );
        normsBody.append(tr);
      }
    }
    downloadCsv.href = `/v1/export/sensorimotor.csv?language=${encodeURIComponent(language)}`;
    downloadMeta.href = `/v1/export/metadata.json?language=${encodeURIComponent(language)}`;
  } catch (error) {
    normsStatus.textContent = `Could not load norms: ${error.message}`;
  }
}

function cell(value, className, autoDir) {
  const td = document.createElement('td');
  td.textContent = value;
  if (className) td.className = className;
  if (autoDir) td.setAttribute('dir', 'auto');
  return td;
}

function format(value) {
  return typeof value === 'number' ? value.toFixed(2) : '';
}

// The rating last sent and its id, kept until the server confirms it. Pressing
// the button again after a lost answer sends the same id, which the server
// stores once. A rating changed in the meantime is a new one and gets a new id.
let unconfirmed = null;

async function submitRating(event) {
  event.preventDefault();
  if (submitButton.disabled) return;
  formStatus.textContent = 'Submitting…';
  const form = new FormData(ratingForm);
  const ratings = {};
  for (const [key] of DIMENSIONS) {
    const raw = form.get(key);
    if (raw !== null && raw !== '') ratings[key] = Number(raw);
  }
  const rating = {
    languageCode: form.get('languageCode'),
    conceptId: form.get('conceptId'),
    word: form.get('word'),
    ratings,
  };
  const content = JSON.stringify(rating);
  if (unconfirmed?.content !== content) unconfirmed = { content, clientId: crypto.randomUUID() };
  const body = { clientId: unconfirmed.clientId, ...rating };
  const token = form.get('token');
  submitButton.disabled = true;
  try {
    const response = await fetch('/v1/ratings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) {
      const detail = Array.isArray(result.detail) ? result.detail.join('; ') : (result.error || 'request failed');
      formStatus.textContent = `Not accepted: ${detail}`;
      return;
    }
    unconfirmed = null;
    formStatus.textContent = 'Thank you. Your rating was recorded.';
    ratingForm.reset();
    if (body.languageCode === select.value) await loadNorms(select.value);
  } catch (error) {
    formStatus.textContent = `Could not submit: ${error.message}`;
  } finally {
    submitButton.disabled = false;
  }
}

buildRatingGrid();
select.addEventListener('change', () => loadNorms(select.value));
ratingForm.addEventListener('submit', submitRating);
loadLanguages();
