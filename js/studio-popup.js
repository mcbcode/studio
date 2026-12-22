// Shared, keyboard-accessible replacement for browser alert/confirm/prompt.
(() => {
  if (window.studioPopup) return;

  const dialog = document.createElement('dialog');
  dialog.id = 'studio-popup-dialog';
  dialog.className = 'studio-popup';
  dialog.setAttribute('aria-labelledby', 'studio-popup-title');
  dialog.setAttribute('aria-describedby', 'studio-popup-message');

  const form = document.createElement('form');
  form.className = 'studio-popup__form';
  form.noValidate = true;

  const eyebrow = document.createElement('div');
  eyebrow.className = 'studio-popup__eyebrow';
  eyebrow.textContent = 'mcbcode studio';

  const title = document.createElement('h2');
  title.className = 'studio-popup__title';
  title.id = 'studio-popup-title';
  title.textContent = 'studio';

  const message = document.createElement('p');
  message.className = 'studio-popup__message';
  message.id = 'studio-popup-message';

  const promptLabel = document.createElement('label');
  promptLabel.className = 'studio-popup__label';
  promptLabel.htmlFor = 'studio-popup-input';
  promptLabel.textContent = 'value';

  const input = document.createElement('input');
  input.className = 'studio-popup__input';
  input.id = 'studio-popup-input';
  input.type = 'text';
  input.autocomplete = 'off';

  const actions = document.createElement('div');
  actions.className = 'studio-popup__actions';

  const cancelButton = document.createElement('button');
  cancelButton.className = 'studio-popup__button studio-popup__cancel';
  cancelButton.type = 'button';

  const primaryButton = document.createElement('button');
  primaryButton.className = 'studio-popup__button studio-popup__primary';
  primaryButton.type = 'submit';

  actions.append(cancelButton, primaryButton);
  form.append(eyebrow, title, message, promptLabel, input, actions);
  dialog.appendChild(form);
  document.body.appendChild(dialog);

  const pending = [];
  let active = null;
  let restoreFocusTarget = null;

  function close(result) {
    if (!active) return;
    const request = active;
    active = null;
    if (dialog.open) dialog.close();
    request.resolve(result);
    if (pending.length) {
      queueMicrotask(showNext);
    } else {
      const target = restoreFocusTarget;
      restoreFocusTarget = null;
      if (target?.isConnected) {
        requestAnimationFrame(() => {
          if (!active && !pending.length) target.focus({ preventScroll: true });
        });
      }
    }
  }

  function cancelCurrent() {
    if (!active) return;
    close(active.type === 'confirm' ? false : active.type === 'prompt' ? null : undefined);
  }

  function showNext() {
    if (active || !pending.length) return;
    active = pending.shift();
    const request = active;
    message.textContent = String(request.message ?? '');
    title.textContent = request.title || 'studio';
    const isPrompt = request.type === 'prompt';
    const isConfirm = request.type === 'confirm';

    promptLabel.hidden = !isPrompt;
    input.hidden = !isPrompt;
    input.value = isPrompt ? String(request.defaultValue ?? '') : '';
    input.setAttribute('aria-label', String(request.message || 'enter a value'));
    cancelButton.hidden = request.type === 'alert';
    cancelButton.textContent = isConfirm ? 'no' : 'cancel';
    primaryButton.textContent = isConfirm ? 'yes' : isPrompt ? 'okay' : 'okay';

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');

    if (isPrompt) {
      input.focus({ preventScroll: true });
      input.select();
    } else {
      primaryButton.focus({ preventScroll: true });
    }
    requestAnimationFrame(() => {
      if (active !== request) return;
      // Confirm dialogs deliberately focus yes, so Enter accepts immediately.
      if (isPrompt) input.focus({ preventScroll: true });
      else primaryButton.focus({ preventScroll: true });
      if (isPrompt) input.select();
    });
  }

  function request(options) {
    return new Promise(resolve => {
      if (!active && pending.length === 0) restoreFocusTarget = document.activeElement;
      pending.push({ ...options, resolve });
      showNext();
    });
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!active) return;
    close(active.type === 'confirm' ? true : active.type === 'prompt' ? input.value : undefined);
  });
  cancelButton.addEventListener('click', cancelCurrent);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    cancelCurrent();
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) cancelCurrent();
  });

  window.studioPopup = Object.freeze({
    alert(messageText, options = {}) {
      return request({ type: 'alert', message: messageText, title: options.title });
    },
    confirm(messageText, options = {}) {
      return request({ type: 'confirm', message: messageText, title: options.title });
    },
    prompt(messageText, defaultValue = '', options = {}) {
      return request({ type: 'prompt', message: messageText, defaultValue, title: options.title });
    }
  });
})();
