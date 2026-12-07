// Round icon buttons for the top bars, shared by the tools.
//   iconBtn(button, 'mix', 'Mixer')  sets the symbol, spoken label and tooltip.
//   linkPanel(button, panel)         marks the button as open while the panel is open.

const S = (body) => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const SPEAKER = '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z" fill="currentColor" stroke-width="1.4"/>';

export const ICONS = {
  play: S('<path d="M8 5.5v13l10.5-6.5L8 5.5z" fill="currentColor" stroke-width="1.4"/>'),
  pause: S('<rect x="6.5" y="5.5" width="4" height="13" rx="1.2" fill="currentColor" stroke-width="1.4"/><rect x="13.5" y="5.5" width="4" height="13" rx="1.2" fill="currentColor" stroke-width="1.4"/>'),
  stop: S('<rect x="6.5" y="6.5" width="11" height="11" rx="1.6" fill="currentColor" stroke-width="1.4"/>'),
  sound: S(`${SPEAKER}<path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>`),
  muted: S(`${SPEAKER}<path d="M16 9.5l5 5M21 9.5l-5 5"/>`),
  mix: S('<path d="M6 4v16M12 4v16M18 4v16"/><rect x="3.5" y="12.5" width="5" height="3.2" rx="1" fill="currentColor"/><rect x="9.5" y="7" width="5" height="3.2" rx="1" fill="currentColor"/><rect x="15.5" y="14.5" width="5" height="3.2" rx="1" fill="currentColor"/>'),
  fx: S('<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M15 3.5v17M3.5 9h17" stroke-width="1" opacity=".55"/><circle cx="15" cy="9" r="2.6" fill="currentColor" stroke="none"/>'),
  chords: S('<path d="M3.5 6h17M3.5 10.5h17M3.5 15h17" stroke-width="1" opacity=".5"/><ellipse cx="9" cy="17.2" rx="2.9" ry="2.2" fill="currentColor" stroke="none"/><ellipse cx="13.6" cy="12.8" rx="2.9" ry="2.2" fill="currentColor" stroke="none"/><ellipse cx="9" cy="8.4" rx="2.9" ry="2.2" fill="currentColor" stroke="none"/><path d="M11.9 17V3.5M16.5 12.6V3.5" stroke-width="1.5"/>'),
  sounds: S('<path d="M2.5 12c1.6 0 1.6-5 3.2-5s1.6 10 3.2 10 1.6-13 3.1-13 1.6 16 3.1 16 1.6-10 3.2-10 1.6 4 3.2 4h1"/>'),
  perc: S('<path d="M12 4.5c2.2 3 3.3 5 3.3 6.4a3.3 3.3 0 0 1-6.6 0c0-1.4 1.1-3.4 3.3-6.4z" fill="currentColor" stroke-width="1.2"/><path d="M4.5 17.5c2.2 1.6 4.7 2.4 7.5 2.4s5.3-.8 7.5-2.4" opacity=".85"/><path d="M7.5 15.3c1.4.8 2.9 1.2 4.5 1.2s3.1-.4 4.5-1.2" opacity=".55"/>'),
  settings: S('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
};

const CSS = `
.ib{width:44px;height:44px;min-height:44px;min-width:0;padding:0;display:grid;place-items:center;border-radius:50%;transition:background .15s,color .15s,border-color .15s}
.ib svg{display:block}
.ib[aria-pressed=true],.ib[aria-expanded=true]{background:var(--acc);color:var(--on-acc);border-color:var(--acc)}
.ib:disabled{opacity:.4}
.btns{display:flex;align-items:center;gap:6px}
.btns .sep{width:6px}
`;

export function iconBtn(btn, icon, label) {
  if (!document.getElementById('icons-css')) {
    const st = document.createElement('style'); st.id = 'icons-css'; st.textContent = CSS; document.head.appendChild(st);
  }
  btn.classList.add('ib');
  btn.innerHTML = ICONS[icon];
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

export function linkPanel(btn, panel) {
  const sync = () => btn.setAttribute('aria-expanded', String(panel.classList.contains('open')));
  new MutationObserver(sync).observe(panel, { attributes: true, attributeFilter: ['class'] });
  sync();
}
