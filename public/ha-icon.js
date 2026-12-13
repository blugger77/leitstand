// Ersatz für das Home-Assistant-Element <ha-icon icon="mdi:…">, damit Karten aus
// Home Assistant (calendar-popup.js) unverändert in Leitstand laufen.
// Größe über --mdc-icon-size (wie in HA), Farbe über color.
(function () {
  if (customElements.get('ha-icon')) return;
  const css = document.createElement('style');
  css.textContent = `
    ha-icon { display: inline-flex; width: var(--mdc-icon-size, 24px); height: var(--mdc-icon-size, 24px); flex-shrink: 0; vertical-align: middle; }
    ha-icon > span { display: block; width: 100%; height: 100%; background: currentColor;
      -webkit-mask: var(--hai-src) center / contain no-repeat; mask: var(--hai-src) center / contain no-repeat; }`;
  document.head.appendChild(css);

  customElements.define('ha-icon', class extends HTMLElement {
    static get observedAttributes() { return ['icon']; }
    connectedCallback() { this.paint(); }
    attributeChangedCallback() { this.paint(); }
    paint() {
      const name = String(this.getAttribute('icon') || '').replace(/^mdi:/, '').replace(/[^a-z0-9-]/g, '');
      if (!this.firstElementChild) this.appendChild(document.createElement('span'));
      this.firstElementChild.style.setProperty('--hai-src', name ? `url("https://cdn.jsdelivr.net/npm/@mdi/svg/svg/${name}.svg")` : 'none');
    }
  });
})();
