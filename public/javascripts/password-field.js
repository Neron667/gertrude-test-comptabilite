/* Champs mot de passe des pages de compte : un seul code pour l'œil, les règles et la confirmation.
   Balisage :
     <button type="button" class="reg-eye" data-password-toggle="idDuChamp" aria-label="Afficher"></button>
     <div class="pwd-rules" data-password-rules="idDuChamp"> <span class="pwd-rule" data-rule="len|upper|digit">…</span> </div>
     <input type="password" data-password-match="idDuChampDeRéférence">
     <form data-check-required> : secoue les champs obligatoires vides au lieu d'envoyer
   API : gfPasswordField.shake(élément) ; gfPasswordField.init(racine) après un rendu dynamique. */
(function () {
  'use strict';

  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const EYE_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

  const RULES = {
    len: value => value.length >= 8,
    upper: value => /[A-Z]/.test(value),
    digit: value => /\d/.test(value)
  };

  function shake(el) {
    el.classList.remove('cgv-shake');
    void el.offsetWidth;
    el.classList.add('cgv-shake');
    setTimeout(() => el.classList.remove('cgv-shake'), 600);
  }

  function initToggle(button) {
    const input = document.getElementById(button.dataset.passwordToggle);
    if (!input || button.dataset.ready) return;
    button.dataset.ready = '1';
    button.innerHTML = EYE_OFF;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => {
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.innerHTML = visible ? EYE_ON : EYE_OFF;
      button.setAttribute('aria-pressed', String(visible));
    });
  }

  function initRules(box) {
    const input = document.getElementById(box.dataset.passwordRules);
    if (!input || box.dataset.ready) return;
    box.dataset.ready = '1';
    input.addEventListener('input', () => {
      const value = input.value;
      box.classList.toggle('visible', value.length > 0);
      box.querySelectorAll('[data-rule]').forEach(rule => {
        const ok = RULES[rule.dataset.rule] ? RULES[rule.dataset.rule](value) : true;
        rule.classList.toggle('ok', ok);
        rule.classList.toggle('ko', value.length > 0 && !ok);
      });
    });
  }

  function initForm(form) {
    if (form.dataset.ready) return;
    form.dataset.ready = '1';
    form.addEventListener('submit', event => {
      let valid = true;
      form.querySelectorAll('input[required]').forEach(input => {
        const empty = input.type === 'checkbox' ? !input.checked : !input.value.trim();
        if (empty) { shake(input.closest('[data-shake-target]') || input); valid = false; }
      });
      form.querySelectorAll('[data-password-match]').forEach(confirm => {
        const reference = document.getElementById(confirm.dataset.passwordMatch);
        if (reference && reference.value !== confirm.value) { shake(confirm); valid = false; }
      });
      if (!valid) event.preventDefault();
    });
  }

  function init(root) {
    const scope = root || document;
    scope.querySelectorAll('[data-password-toggle]').forEach(initToggle);
    scope.querySelectorAll('[data-password-rules]').forEach(initRules);
    scope.querySelectorAll('form[data-check-required]').forEach(initForm);
  }

  window.gfPasswordField = { init, shake };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init());
  else init();
})();
