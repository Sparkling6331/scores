// panels.js — panneaux de confirmation, de saisie et d'information.
//
// Contrairement à confirm() ou prompt(), un panneau ne fige pas l'application : une
// synchronisation peut remplacer state.db pendant qu'il est ouvert. Après un await,
// il faut donc relire la partie, le joueur ou le jeu par son id avant de le modifier.
//
// <dialog> fournit le piège à focus, la touche Échap et l'inertie du reste de la page.
// Il couvre tout l'écran et sert de voile ; pas de flou (voir l'en-tête de fx.js).

const { T } = await import('./i18n.js' + new URL(import.meta.url).search);

let serial = 0;

export function createPanels({ el, calm }) {
  function open({ title, text, picture, field, options, action, cancel, danger = false }) {
    return new Promise(resolve => {
      const id = 'panel-' + ++serial;
      let settled = false;
      const nothing = field || options ? null : false;
      const close = value => {
        if (settled) return;
        settled = true;
        dialog.classList.add('closing');
        setTimeout(() => { dialog.close(); dialog.remove(); resolve(value); }, calm() ? 0 : 160);
      };
      const accept = () => close(field ? field.value : true);
      const dismiss = () => close(nothing);

      const no = cancel && el('button', { type: 'button', onclick: dismiss, autofocus: danger }, cancel);
      const yes = options ? null : el('button', { type: 'submit', class: danger ? 'danger' : 'primary', autofocus: !danger && !field }, action);
      const sheet = el('form', { class: 'sheet', onsubmit: e => { e.preventDefault(); accept(); } },
        picture ? el('div', { class: 'picture' + (danger ? ' alert' : '') }, picture) : null,
        el('h2', { id }, title),
        text ? el('p', { id: id + '-text' }, text) : null,
        field || null,
        options ? el('div', { class: 'choices' }, ...options.map(o =>
          el('button', { type: 'button', class: o.current ? 'current' : '', 'aria-current': o.current ? 'true' : null, onclick: () => close(o.value) },
            el('strong', {}, o.label), o.detail ? el('small', {}, o.detail) : null))) : null,
        el('div', { class: 'sheet-actions' }, no || null, yes || null));
      const dialog = el('dialog', {
        class: 'overlay' + (field ? ' with-field' : ''),
        'aria-labelledby': id, 'aria-describedby': text ? id + '-text' : null,
        onclick: e => { if (e.target === dialog) dismiss(); },
        oncancel: e => { e.preventDefault(); dismiss(); },
        // Filet de sécurité : le navigateur peut fermer le dialogue sans passer par cancel.
        onclose: () => { if (!settled) { settled = true; dialog.remove(); resolve(nothing); } },
      }, sheet);
      document.body.append(dialog);
      dialog.showModal();
      if (field) { field.focus(); field.select(); }
    });
  }

  return {
    // → true si l'action est confirmée, false sinon.
    ask: options => open({ cancel: T('Annuler'), ...options }),
    // → le texte saisi, ou null si la personne annule.
    askText: ({ value = '', label, ...options }) => open({
      cancel: T('Annuler'), ...options,
      field: el('input', { type: 'text', value, 'aria-label': label, autocomplete: 'off', enterkeyhint: 'done' }),
    }),
    // → la valeur du choix touché, ou null si la personne annule.
    choose: options => open({ cancel: T('Annuler'), ...options }),
    tell: options => open({ action: T('Compris'), ...options }),
    // Texte à copier à la main quand le presse-papiers est refusé.
    showText: ({ value, label, ...options }) => {
      const field = el('textarea', { readonly: true, rows: 6, 'aria-label': label });
      field.value = value;
      return open({ action: T('Fermer'), ...options, field });
    },
  };
}
