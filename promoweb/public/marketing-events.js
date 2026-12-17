function trackClick(event, track) {
  const control = event.target.closest('a, button');
  if (!control || control.closest('#analytics-consent') || control.matches('.skip, .analytics-settings')) return;
  const cta_location = control.closest('[data-area]')?.dataset.area || 'article';

  if (control.matches('a')) {
    const link = new URL(control.href);
    if (link.protocol === 'mailto:') {
      track('support_contact_click', { cta_location });
      return;
    }
    if (link.hostname === 'phoneasasecondmonitor.app' && ['/get/mac', '/get/windows'].includes(link.pathname)) {
      track('download_click', { download_platform: link.pathname.slice(5), cta_location });
      return;
    }
    if (link.origin === location.origin) {
      // Only labels from the site's own navigation enter reports.
      const destination = control.getAttribute('href');
      if (/^(?:\.\/|support\.html|privacy\.html|second-monitor-(?:mac|windows)\.html)?(?:#[a-z]+)?$/.test(destination)) {
        track('navigation_click', { destination, cta_location });
      }
    } else if (link.protocol === 'https:') {
      track('outbound_link_click', { link_domain: link.hostname, cta_location });
    }
    return;
  }

  if (control.dataset.panel) {
    track('tour_select', { feature_name: control.dataset.panel });
  } else if (control.matches('.move-action')) {
    track('demo_interaction', { demo_action: 'move_window' });
  } else if (control.matches('.playback-action')) {
    track('demo_interaction', { demo_action: 'toggle_playback' });
  } else if (control.matches('.touch-action, .edge-target')) {
    track('demo_interaction', { demo_action: 'toggle_touch_menu' });
  }
}

export function observeMarketingPage(track, signal) {
  document.addEventListener('click', event => trackClick(event, track), { signal });
  document.addEventListener('auxclick', event => {
    if (event.button === 1 && event.target.closest('a')) trackClick(event, track);
  }, { signal });
  document.addEventListener('toggle', event => {
    if (event.target.open && event.target.dataset.faq) track('faq_open', { faq_topic: event.target.dataset.faq });
  }, { capture: true, signal });

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.intersectionRatio < 0.5) continue;
        track('section_view', { section_name: entry.target.closest('[data-area]').dataset.area });
        observer.unobserve(entry.target);
      }
    }, { threshold: 0.5 });
    document.querySelectorAll('section[data-area] h2').forEach(heading => observer.observe(heading));
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  const milestones = new Set([50, 90]);
  window.addEventListener('scroll', () => {
    const page = document.scrollingElement;
    if (page.scrollHeight <= page.clientHeight) return;
    const depth = 100 * (page.scrollTop + page.clientHeight) / page.scrollHeight;
    for (const percent of milestones) {
      if (depth < percent) continue;
      track('scroll_depth', { percent_scrolled: percent });
      milestones.delete(percent);
    }
  }, { passive: true, signal });

  import('./assets/web-vitals-5.1.0/web-vitals.js').then(({ onCLS, onINP, onLCP }) => {
    if (signal.aborted) return;
    const report = ({ name, value, rating, id, delta }) => {
      if (!signal.aborted) track('web_vital', {
        metric_name: name, metric_rating: rating, metric_value: value, metric_id: id, value: delta
      });
    };
    onCLS(report);
    onINP(report);
    onLCP(report);
  }).catch(() => { /* The rest of the measurement works without performance data. */ });
}
