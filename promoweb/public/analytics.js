import { observeMarketingPage } from './marketing-events.js';

const firebaseConfig = {
  projectId: 'phone-as-monitor-mcode',
  appId: '1:719241945117:web:15afaf27ce536c5758a6f4',
  apiKey: 'AIzaSyAr09J5qa2euEulOMfkqDI3Lg5wPb2XAqQ',
  measurementId: 'G-6CFXSBG6F5'
};

const productionHosts = ['phoneasasecondmonitor.app', 'www.phoneasasecondmonitor.app',
  'phone-as-monitor-mcode.web.app', 'phone-as-monitor-mcode.firebaseapp.com'];
const isProduction = location.protocol === 'https:' && productionHosts.includes(location.hostname);
const preferenceKey = 'pasm.analytics.v1';
const disableFlag = 'ga-disable-' + firebaseConfig.measurementId;
const denied = { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
let choice = readChoice();
let analyticsSDK;
let measurement;
let pageObservers;

function readChoice() {
  try {
    const saved = localStorage.getItem(preferenceKey);
    return saved === 'granted' || saved === 'denied' ? saved : null;
  } catch {
    return null;
  }
}

function pageConfig() {
  const page = new URL(document.querySelector('link[rel="canonical"]').href);
  const params = new URLSearchParams(location.search);
  for (const name of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_id', 'utm_term', 'utm_content']) {
    const value = params.get(name);
    if (value && /^[a-z0-9][a-z0-9 ._-]{0,79}$/i.test(value)) page.searchParams.set(name, value);
  }
  return {
    page_location: page.href,
    page_referrer: document.referrer ? new URL(document.referrer).origin : '',
    cookie_domain: 'none',
    cookie_expires: 60 * 60 * 24 * 180,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    send_page_view: false
  };
}

async function startMeasurement(signal) {
  const [appSDK, sdk] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/13.4.0/firebase-analytics.js')
  ]);
  if (!await sdk.isSupported() || signal.aborted) return;
  analyticsSDK = sdk;
  const config = pageConfig();
  // Apply these before Firebase inserts the Google tag, including its first automatic hit.
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  gtag('consent', 'default', denied);
  gtag('consent', 'update', { ...denied, analytics_storage: 'granted' });
  gtag('set', { ...config });
  const analytics = sdk.initializeAnalytics(appSDK.initializeApp(firebaseConfig), { config });
  sdk.logEvent(analytics, 'page_view');
  return analytics;
}

function track(name, params) {
  // Keep opt-in clicks that happen while the SDK loads. Never replay a revoked visit.
  const signal = pageObservers?.signal;
  if (!signal || signal.aborted) return;
  measurement.then(analytics => {
    if (analytics && !signal.aborted) analyticsSDK.logEvent(analytics, name, params);
  });
}

function clearAnalyticsCookies() {
  const streamCookie = '_ga_' + firebaseConfig.measurementId.slice(2);
  for (const name of ['_ga', streamCookie]) {
    document.cookie = name + '=; Path=/; Max-Age=0; SameSite=Lax';
  }
}

function applyChoice(next) {
  choice = next;
  window[disableFlag] = next !== 'granted';
  if (next === 'granted' && isProduction && !pageObservers) {
    pageObservers = new AbortController();
    measurement = startMeasurement(pageObservers.signal).catch(() => {
      // A blocked SDK or unavailable network must leave every site control usable.
      console.info('Website analytics unavailable.');
    });
    observeMarketingPage(track, pageObservers.signal);
  } else if (next !== 'granted') {
    pageObservers?.abort();
    pageObservers = null;
    if (next === 'denied' || analyticsSDK) clearAnalyticsCookies();
    if (analyticsSDK) {
      analyticsSDK.setConsent(denied);
      // Unload the tag's automatic listeners as well as our own.
      location.reload();
    }
  }
}

const settings = document.querySelector('.analytics-settings');
document.querySelector('.skip').insertAdjacentHTML('afterend', `
  <section id="analytics-consent" class="analytics-consent" aria-labelledby="analytics-title" hidden>
    <h2 id="analytics-title" tabindex="-1">Website analytics</h2>
    <p>Allow Google Analytics to measure visits, downloads and page performance? You can change your choice in Cookie settings. <a href="privacy.html#website-analytics">Privacy policy</a></p>
    <p class="current-choice" hidden></p>
    <div class="consent-actions">
      <button type="button" data-choice="denied">Decline</button>
      <button type="button" data-choice="granted">Allow analytics</button>
    </div>
  </section>`);
const banner = document.querySelector('#analytics-consent');
let openedFromFooter = false;
settings.hidden = false;
settings.addEventListener('click', () => {
  openedFromFooter = true;
  const current = banner.querySelector('.current-choice');
  current.hidden = choice === null;
  current.textContent = choice === 'granted' ? 'Analytics are currently on.' : 'Analytics are currently off.';
  banner.hidden = false;
  banner.querySelector('h2').focus({ preventScroll: true });
});
banner.addEventListener('click', event => {
  const button = event.target.closest('[data-choice]');
  if (!button) return;
  const next = button.dataset.choice;
  try { localStorage.setItem(preferenceKey, next); } catch { /* Use this page's choice. */ }
  banner.hidden = true;
  if (openedFromFooter) settings.focus({ preventScroll: true });
  openedFromFooter = false;
  applyChoice(next);
});

function refreshChoice() {
  const saved = readChoice();
  if (saved === choice) return;
  banner.hidden = saved !== null;
  applyChoice(saved);
}
window.addEventListener('storage', event => {
  if (event.key === preferenceKey || event.key === null) refreshChoice();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) refreshChoice();
});
banner.hidden = choice !== null;
applyChoice(choice);
