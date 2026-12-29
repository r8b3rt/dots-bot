const trigger = document.querySelector('.project-access-trigger');
const dialog = document.getElementById('project-access-dialog');
const form = document.getElementById('project-access-form');
const password = document.getElementById('project-access-password');
const message = document.getElementById('project-access-message');
const submit = document.getElementById('project-access-submit');
const cancel = document.getElementById('project-access-cancel');

function showMessage(text) {
  message.textContent = text;
  message.hidden = !text;
}

function setBusy(busy) {
  trigger.disabled = busy;
  if (dialog) submit.disabled = cancel.disabled = busy;
}

function request(path, body = {}) {
  return fetch(path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
  });
}

async function openProject() {
  const response = await request('/api/project-link');
  if (response.status === 401) return false;
  if (!response.ok) throw new Error('Project access unavailable');
  const { url } = await response.json();
  location.assign(url);
  return true;
}

function showDialog(text = '') {
  password.value = '';
  showMessage(text);
  if (!dialog.open) dialog.showModal();
  password.focus();
}

trigger.addEventListener('click', async event => {
  // Native keyboard activation also has button 0; auxiliary mouse actions do not.
  if (event.button !== 0 || trigger.disabled) return;
  setBusy(true);
  try {
    if (!await openProject()) {
      if (dialog) showDialog();
      else location.assign('/developer');
    }
  } catch {
    const text = 'Не удалось проверить доступ. Попробуйте ещё раз.';
    if (dialog) showDialog(text);
    else document.getElementById('copy-message').textContent = text;
  } finally { setBusy(false); }
});
trigger.addEventListener('auxclick', event => event.preventDefault());
if (dialog) {
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (submit.disabled) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    password.value = '';
    showMessage('');
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const value = password.value;
    password.value = '';
    setBusy(true);
    showMessage('Проверяем доступ…');
    try {
      const response = await request('/api/dashboard-session', { password: value });
      if (response.ok) {
        if (!await openProject()) showMessage('Сессия истекла. Введите пароль ещё раз.');
      } else if (response.status === 401) {
        showMessage('Неверный пароль.');
      } else if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After'));
        const minutes = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : 1;
        showMessage('Слишком много попыток. Повторите вход через ' + minutes + ' мин.');
      } else {
        showMessage('Вход сейчас недоступен.');
      }
    } catch {
      showMessage('Не удалось связаться с сервером.');
    } finally {
      setBusy(false);
      if (dialog.open) password.focus();
    }
  });
}
