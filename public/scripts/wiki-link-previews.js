(function () {
  const SHOW_DELAY_MS = 500;
  const targets = Array.from(document.querySelectorAll('a[data-wiki-link="true"]'));
  const inline = document.querySelector('[data-inline-wiki-preview]');
  if (!targets.length && !inline) return;

  const {
    wikiLinkPreviewEndpoint,
    wikiLinkPreviewIntroHtml,
    wikiLinkPreviewMissingLoading,
    wikiLinkPreviewToken,
    wikiLinkPreviewWikipediaAttributionHtml,
    wikiLinkPreviewWikipediaHeading,
    wikiLinkPreviewWikipediaLinkLabel,
  } = document.body.dataset;

  if (!wikiLinkPreviewEndpoint || !wikiLinkPreviewToken) return;

  const cache = new Map();
  const inflight = new Map();

  const escapeHtml = (value) =>
    value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const buildWikipediaHtml = (preview) => {
    const wikipedia = preview?.kind === 'missing' ? preview.wikipedia : null;
    if (!wikipedia?.html || !wikipedia.url) return '';

    return `<div class="wiki-link-preview-popover__extract" lang="en">${wikipedia.html}</div>
      ${
        wikiLinkPreviewWikipediaLinkLabel
          ? `<p class="wiki-link-preview-popover__more"><a href="${escapeHtml(wikipedia.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(wikiLinkPreviewWikipediaLinkLabel)}</a></p>`
          : ''
      }
      ${
        wikiLinkPreviewWikipediaAttributionHtml
          ? `<p class="wiki-link-preview-popover__attribution">${wikiLinkPreviewWikipediaAttributionHtml}</p>`
          : ''
      }`;
  };

  const loadPreview = async (slug) => {
    if (cache.has(slug)) return cache.get(slug);
    if (inflight.has(slug)) return inflight.get(slug);

    const request = fetch(`${wikiLinkPreviewEndpoint}?slug=${encodeURIComponent(slug)}`, {
      headers: {
        Accept: 'application/json',
        'X-Wiki-Link-Preview-Token': wikiLinkPreviewToken,
        'X-Wiki-Link-Preview-Page-Path': window.location.pathname,
      },
      credentials: 'same-origin',
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        const preview = payload && payload.kind ? payload : null;
        cache.set(slug, preview);
        return preview;
      })
      .catch(() => {
        cache.set(slug, null);
        return null;
      })
      .finally(() => {
        inflight.delete(slug);
      });

    inflight.set(slug, request);
    return request;
  };

  if (inline) {
    const body = inline.querySelector('[data-inline-wiki-preview-body]');
    loadPreview(inline.dataset.inlineWikiPreview).then((preview) => {
      const html = buildWikipediaHtml(preview);
      if (!body || !html) return;
      body.innerHTML = html;
      inline.hidden = false;
    });
  }

  if (!targets.length) return;

  const card = document.createElement('div');
  card.className = 'wiki-link-preview-popover';
  card.setAttribute('role', 'tooltip');
  card.setAttribute('aria-hidden', 'true');
  card.hidden = true;
  document.body.appendChild(card);

  let activeTarget = null;
  let pendingTarget = null;
  let hideTimer = 0;
  let showTimer = 0;
  let activationToken = 0;

  const buildBodyHtml = (preview, loadingText) => {
    if (preview && preview.kind === 'local' && preview.local) {
      return `<section class="wiki-link-preview-popover__local">
        <h3 class="wiki-link-preview-popover__title"><a href="${encodeURI(preview.local.url)}">${escapeHtml(preview.local.title)}</a></h3>
        ${preview.local.html || ''}
      </section>`;
    }

    const intro = wikiLinkPreviewIntroHtml
      ? `<p class="wiki-link-preview-popover__intro">${wikiLinkPreviewIntroHtml}</p>`
      : '';
    if (loadingText) {
      return `${intro}<p class="wiki-link-preview-popover__loading">${escapeHtml(loadingText)}</p>`;
    }

    const wikipedia = buildWikipediaHtml(preview);
    if (!wikipedia) return intro;

    const heading = wikiLinkPreviewWikipediaHeading
      ? `<div class="wiki-link-preview-popover__label">${escapeHtml(wikiLinkPreviewWikipediaHeading)}</div>`
      : '';
    return `${intro}<section class="wiki-link-preview-popover__wikipedia">${heading}${wikipedia}</section>`;
  };

  const positionCard = (target) => {
    const rect = target.getBoundingClientRect();
    const scrollX = window.scrollX || window.pageXOffset;
    const scrollY = window.scrollY || window.pageYOffset;
    const maxWidth = Math.min(420, window.innerWidth - 24);
    const cardWidth = Math.min(maxWidth, card.offsetWidth || maxWidth);
    const minLeft = 12;
    const maxLeft = Math.max(minLeft, window.innerWidth + scrollX - cardWidth - 12);
    const preferredLeft = rect.left + scrollX;
    card.style.maxWidth = `${maxWidth}px`;
    card.style.left = `${Math.min(Math.max(minLeft, preferredLeft), maxLeft)}px`;
    card.style.top = `${rect.bottom + scrollY + 4}px`;
  };

  const showCard = (target) => {
    activeTarget = target;
    pendingTarget = target;
    card.hidden = false;
    card.setAttribute('aria-hidden', 'false');
    card.classList.add('is-visible');
    positionCard(target);
  };

  const hideCard = () => {
    activeTarget = null;
    pendingTarget = null;
    card.classList.remove('is-visible');
    card.setAttribute('aria-hidden', 'true');
    card.hidden = true;
  };

  const scheduleHide = (nextTarget = null) => {
    if (
      nextTarget &&
      (card.contains(nextTarget) ||
        (activeTarget && activeTarget.contains(nextTarget)) ||
        (pendingTarget && pendingTarget.contains(nextTarget)))
    ) {
      window.clearTimeout(hideTimer);
      return;
    }

    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      const targetStillHot =
        (activeTarget && activeTarget.matches(':hover, :focus')) ||
        (pendingTarget && pendingTarget.matches(':hover, :focus'));

      if (!card.matches(':hover') && !targetStillHot) {
        window.clearTimeout(showTimer);
        activationToken += 1;
        hideCard();
      }
    }, 120);
  };

  const activateTarget = async (target) => {
    const normalizedSlug = target.dataset.wikiLinkSlug;
    if (!normalizedSlug) return;
    const token = ++activationToken;
    const loadingText = target.classList.contains('wiki-red-link')
      ? wikiLinkPreviewMissingLoading || ''
      : '';

    window.clearTimeout(hideTimer);
    window.clearTimeout(showTimer);
    if (activeTarget && activeTarget !== target) {
      hideCard();
    }
    pendingTarget = target;

    card.innerHTML = buildBodyHtml(null, loadingText);
    showTimer = window.setTimeout(() => {
      if (token !== activationToken || pendingTarget !== target) return;
      showCard(target);
    }, SHOW_DELAY_MS);

    const preview = await loadPreview(normalizedSlug);
    if (token !== activationToken) return;
    card.innerHTML = buildBodyHtml(preview, false);
    if (activeTarget === target && !card.hidden) {
      positionCard(target);
    }
  };

  targets.forEach((target) => {
    target.addEventListener('mouseenter', () => {
      window.clearTimeout(hideTimer);
      void activateTarget(target);
    });
    target.addEventListener('focus', () => {
      window.clearTimeout(hideTimer);
      void activateTarget(target);
    });
    target.addEventListener('mouseleave', (event) => {
      scheduleHide(event.relatedTarget);
    });
    target.addEventListener('blur', (event) => {
      scheduleHide(event.relatedTarget);
    });
  });

  card.addEventListener('mouseenter', () => {
    window.clearTimeout(hideTimer);
  });
  card.addEventListener('mouseleave', (event) => {
    scheduleHide(event.relatedTarget);
  });

  window.addEventListener('scroll', () => {
    if (activeTarget && !card.hidden) {
      positionCard(activeTarget);
    }
  });
  window.addEventListener('resize', () => {
    if (activeTarget && !card.hidden) {
      positionCard(activeTarget);
    }
  });
})();
