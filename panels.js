// panels.js — panneaux de confirmation, de saisie et d'information.
//
// Contrairement à confirm() ou prompt(), un panneau ne fige pas l'application : une
// synchronisation peut remplacer state.db pendant qu'il est ouvert. Après un await,
// il faut donc relire la partie, le joueur ou le jeu par son id avant de le modifier.
//
// <dialog> fournit le piège à focus, la touche Échap et l'inertie du reste de la page.
// Il couvre tout l'écran et sert de voile ; pas de flou (voir l'en-tête de fx.js).

let serial = 0;

export function createPanels({ el, calm }) {
  function open({ title, text, picture, field, action, cancel, danger = false }) {
    return new Promise(resolve => {
      const id = 'panel-' + ++serial;
      let settled = false;
      const close = value => {
        if (settled) return;
        settled = true;
        dialog.classList.add('closing');
        setTimeout(() => { dialog.close(); dialog.remove(); resolve(value); }, calm() ? 0 : 160);
      };
      const accept = () => close(field ? field.value : true);
      const dismiss = () => close(field ? null : false);

      const no = cancel && el('button', { type: 'button', onclick: dismiss, autofocus: danger }, cancel);
      const yes = el('button', { type: 'submit', class: danger ? 'danger' : 'primary', autofocus: !danger && !field }, action);
      const sheet = el('form', { class: 'sheet', onsubmit: e => { e.preventDefault(); accept(); } },
        picture ? el('div', { class: 'picture' + (danger ? ' alert' : '') }, picture) : null,
        el('h2', { id }, title),
        text ? el('p', { id: id + '-text' }, text) : null,
        field || null,
        el('div', { class: 'sheet-actions' }, no || null, yes));
      const dialog = el('dialog', {
        class: 'overlay' + (field ? ' with-field' : ''),
        'aria-labelledby': id, 'aria-describedby': text ? id + '-text' : null,
        onclick: e => { if (e.target === dialog) dismiss(); },
        oncancel: e => { e.preventDefault(); dismiss(); },
        // Filet de sécurité : le navigateur peut fermer le dialogue sans passer par cancel.
        onclose: () => { if (!settled) { settled = true; dialog.remove(); resolve(field ? null : false); } },
      }, sheet);
      document.body.append(dialog);
      dialog.showModal();
      if (field) { field.focus(); field.select(); }
    });
  }

  return {
    // → true si l'action est confirmée, false sinon.
    ask: options => open({ cancel: 'Annuler', ...options }),
    // → le texte saisi, ou null si la personne annule.
    askText: ({ value = '', label, ...options }) => open({
      cancel: 'Annuler', ...options,
      field: el('input', { type: 'text', value, 'aria-label': label, autocomplete: 'off', enterkeyhint: 'done' }),
    }),
    tell: options => open({ action: 'Compris', ...options }),
    // Texte à copier à la main quand le presse-papiers est refusé.
    showText: ({ value, label, ...options }) => {
      const field = el('textarea', { readonly: true, rows: 6, 'aria-label': label });
      field.value = value;
      return open({ action: 'Fermer', ...options, field });
    },
  };
}
