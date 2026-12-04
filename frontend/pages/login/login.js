import { loadStylesheet } from '../../utils/stylesheet.js';
import { languagePicker } from '../../utils/i18n.js';
import {
  loginUser,
  loginWithGoogle,
  registerUser,
  requestPasswordReset,
  resetPassword,
} from '../../services/auth.js';
import { saveToken } from '../../utils/storage.js';
import { escapeHtml } from '../../utils/html.js';
import { brandImage, icon } from '../../ui/icons.js';

let mode = 'login';
let googleIdentityScript;
let nextAuthMessage = '';
let enteringMarketplace = false;
let marketplaceArrivalRevision = 0;
let authModeSwitching = false;
let authSwitchRevision = 0;
let queuedAuthMode = null;
let enterTimer;

// Kept in step with --auth-slide in styles/pages/auth.css.
const SLIDE_MS = 780;
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
const EASE_IN = 'cubic-bezier(0.55, 0, 0.75, 0.2)';
const EYE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6.2 9.5-6.2 9.5 6.2 9.5 6.2-3.4 6.2-9.5 6.2S2.5 12 2.5 12Z"/><circle class="auth-eye-pupil" cx="12" cy="12" r="2.7"/><path class="auth-eye-slash" d="M4 4l16 16"/></svg>';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const desktopLayout = () => window.matchMedia('(min-width: 901px)').matches;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = (animations) =>
  Promise.allSettled(animations.map((animation) => animation.finished));

function contentItems(wrap) {
  return [...(wrap.querySelector('.auth-form-content')?.children ?? [])];
}

/** Old content leaves in a quick cascade; `dx` nudges it sideways, otherwise it lifts. */
function animateContentOut(wrap, dx = 0) {
  const items = contentItems(wrap);
  return settle(
    items.map((item, index) =>
      item.animate(
        [
          { opacity: 1, transform: 'none' },
          { opacity: 0, transform: dx ? `translateX(${dx}px)` : 'translateY(-8px)' },
        ],
        { duration: 180, delay: Math.min(index, 4) * 10, easing: EASE_IN, fill: 'forwards' },
      ),
    ),
  );
}

/** New content settles in one line after another, sharpening out of a light blur. */
function animateContentIn(wrap, { dx = 0, delay = 0 } = {}) {
  const items = contentItems(wrap);
  return settle(
    items.map((item, index) =>
      item.animate(
        [
          {
            opacity: 0,
            transform: dx ? `translateX(${dx}px)` : 'translateY(14px)',
            filter: 'blur(5px)',
          },
          { opacity: 1, transform: 'none', filter: 'blur(0)' },
        ],
        {
          duration: 560,
          delay: delay + Math.min(index, 10) * 32,
          easing: EASE_OUT,
          fill: 'backwards',
        },
      ),
    ),
  );
}

/**
 * Swap what the card shows while its height glides to the new size.
 * Used for forgot/reset steps everywhere and for login/register on mobile.
 */
async function morphCard(wrap, update, { dx = 0 } = {}) {
  if (reducedMotion() || !wrap.isConnected) {
    update();
    return;
  }
  const startHeight = wrap.getBoundingClientRect().height;
  wrap.style.overflow = 'clip';
  await animateContentOut(wrap, -dx);
  if (!wrap.isConnected) return;
  update();
  const endHeight = wrap.getBoundingClientRect().height;
  const resize = wrap.animate([{ height: `${startHeight}px` }, { height: `${endHeight}px` }], {
    duration: 520,
    easing: EASE_OUT,
  });
  // The card unlocks once its size settles; the last lines finish arriving on their own.
  animateContentIn(wrap, { dx, delay: 60 });
  await settle([resize]);
  wrap.style.removeProperty('overflow');
}

function setAuthHash(nextMode) {
  const hash = nextMode === 'register' ? '#daftar' : '#login';
  if (location.hash !== hash) location.hash = hash;
}

export function renderLogin(initialMode = 'login', { force = false } = {}) {
  const app = document.getElementById('app');
  const existing = app.querySelector('.auth-page');
  if (existing && !force) {
    // Back/forward and in-page links slide the existing page instead of rebuilding it.
    if (existing.dataset.authMode !== initialMode || authModeSwitching) {
      switchAuthMode(initialMode);
    } else if (mode === 'forgot') {
      mode = initialMode;
      morphCard(existing.querySelector('.auth-form-wrap'), () => renderAuthForm());
    }
    return;
  }
  authSwitchRevision += 1;
  authModeSwitching = false;
  queuedAuthMode = null;
  mode = initialMode;
  app.innerHTML = `
    <main class="auth-page auth-enter" data-auth-mode="${initialMode}">
      <section class="auth-hero" aria-label="Tentang Food Ilee">
        <div class="auth-hero-media" aria-hidden="true"></div>
        <div class="auth-hero-header"><a class="auth-brand" href="#" aria-label="Food Ilee">${brandImage()}</a>${languagePicker()}</div>
        <div class="auth-hero-copy"><p class="auth-kicker">PANGAN LEBIH BAIK, BUMI LEBIH SEHAT</p><h1>Membangun Masa<br>Depan Sirkular.</h1><p>Bersama Food Ilee, setiap langkah kecil Anda dalam pengelolaan limbah berkontribusi pada ekosistem pangan yang lebih cerdas dan hijau.</p><div class="auth-community"><span class="auth-community-icon">${icon('community')}</span><span>Dipercaya komunitas pangan berkelanjutan</span></div></div>
        <span class="auth-hero-caption">Dari sisa menjadi sumber daya.</span>
      </section>
      <section class="auth-panel"><div class="auth-form-wrap" id="auth-form-wrap"></div><p class="auth-copyright">© 2026 Food Ilee · Memberdayakan sirkularitas untuk Indonesia.</p></section>
    </main>`;
  renderAuthForm(nextAuthMessage);
  nextAuthMessage = '';

  const page = app.querySelector('.auth-page');
  const wrap = page.querySelector('.auth-form-wrap');
  const revision = authSwitchRevision;
  // Until the page stylesheet arrives the slider has no position yet; showing it
  // early would flash unstyled content and then slide into place.
  page.style.visibility = 'hidden';
  page.classList.add('auth-no-transition');
  injectStyle().then(() => {
    if (!page.isConnected || revision !== authSwitchRevision) return;
    page.style.removeProperty('visibility');
    if (!reducedMotion()) animateContentIn(wrap, { delay: 280 });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => page.classList.remove('auth-no-transition')),
    );
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => page.classList.remove('auth-enter'), 1700);
  });
}

function renderAuthForm(message = '') {
  const wrap = document.getElementById('auth-form-wrap');
  if (!wrap) return;
  if (mode === 'forgot') {
    renderForgotPasswordForm(wrap, message);
    return;
  }
  const registering = mode === 'register';
  const keptEmail = wrap.querySelector('input[name="email"]')?.value || '';
  wrap.innerHTML = `
    <div class="auth-form-content">
    <a class="auth-wordmark" href="#" aria-label="Food Ilee">${brandImage({ tone: 'dark' })}</a>
    <p class="auth-overline">${registering ? 'MULAI PERJALANAN ANDA' : 'SELAMAT DATANG KEMBALI'}</p>
    <h2 tabindex="-1">${registering ? 'Buat akun Anda' : 'Masuk ke akun Anda'}</h2>
    <p class="auth-intro">${registering ? 'Bergabung untuk mengubah limbah pangan menjadi peluang.' : 'Masuk untuk melanjutkan perjalanan ekonomi sirkular Anda.'}</p>
    ${message ? `<div class="auth-message" role="status">${escapeHtml(message)}</div>` : ''}
    <form class="auth-form" id="auth-form">
      ${registering ? '<label for="auth-name">Nama lengkap</label><input id="auth-name" name="name" type="text" placeholder="Nama Anda" autocomplete="name" minlength="3" required>' : ''}
      <label for="auth-email">Email</label><input id="auth-email" name="email" type="email" placeholder="nama@email.com" autocomplete="email" required>
      <div class="auth-password-label"><label for="auth-password">Kata sandi</label>${registering ? '' : '<button type="button" class="auth-text-button" id="auth-forgot">Lupa kata sandi?</button>'}</div>
      <div class="auth-password-wrap"><input id="auth-password" name="password" type="password" placeholder="${registering ? 'Minimal 8 karakter' : 'Masukkan kata sandi'}" autocomplete="${registering ? 'new-password' : 'current-password'}" minlength="${registering ? '8' : '1'}" required><button type="button" id="auth-toggle-password" aria-label="Tampilkan kata sandi" aria-pressed="false" aria-controls="auth-password">${EYE_ICON}</button></div>
      ${registering ? '<label for="auth-confirm">Konfirmasi kata sandi</label><div class="auth-password-wrap"><input id="auth-confirm" name="confirmPassword" type="password" placeholder="Ulangi kata sandi" autocomplete="new-password" minlength="8" required></div><label class="auth-terms"><input type="checkbox" name="acceptTerms" value="yes" required><span>Saya menyetujui Syarat &amp; Ketentuan dan Kebijakan Privasi.</span></label>' : ''}
      <button class="auth-submit" type="submit">${registering ? 'Buat Akun' : 'Masuk'} <span aria-hidden="true">→</span></button>
    </form>
    <div class="auth-divider"><span>${registering ? 'ATAU DAFTAR DENGAN' : 'ATAU MASUK DENGAN'}</span></div>
    <div class="auth-google is-loading" id="auth-google" aria-live="polite">Memuat Google Sign-In…</div>
    <p class="auth-switch">${registering ? 'Sudah punya akun?' : 'Belum punya akun?'} <button type="button" id="auth-switch">${registering ? 'Masuk' : 'Daftar Sekarang'}</button></p>
    </div>`;

  // The address typed on one form carries over to the other.
  if (keptEmail) wrap.querySelector('#auth-email').value = keptEmail;
  document.getElementById('auth-form').addEventListener('submit', submitAuth);
  document.getElementById('auth-switch').addEventListener('click', () => {
    switchAuthMode(registering ? 'login' : 'register');
  });
  document.getElementById('auth-toggle-password').addEventListener('click', (event) => {
    const showing = document.getElementById('auth-password').type === 'password';
    wrap.querySelectorAll('#auth-password, #auth-confirm').forEach((input) => {
      input.type = showing ? 'text' : 'password';
    });
    event.currentTarget.setAttribute('aria-pressed', String(showing));
    event.currentTarget.setAttribute(
      'aria-label',
      showing ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi',
    );
  });
  document.getElementById('auth-forgot')?.addEventListener('click', () => {
    mode = 'forgot';
    morphCard(wrap, () => renderAuthForm()).then(() => {
      if (mode === 'forgot') wrap.querySelector('h2')?.focus({ preventScroll: true });
    });
  });
  configureGoogleButton(registering);
}

async function switchAuthMode(nextMode, message = nextAuthMessage) {
  const page = document.querySelector('#app .auth-page');
  const wrap = page?.querySelector('.auth-form-wrap');
  if (!wrap) return;
  if (authModeSwitching) {
    // Finish the slide in progress, then follow the latest request.
    queuedAuthMode = nextMode;
    return;
  }
  if (page.dataset.authMode === nextMode && mode === nextMode) return;
  nextAuthMessage = '';

  authModeSwitching = true;
  const revision = ++authSwitchRevision;
  const isCurrent = () => revision === authSwitchRevision && page.isConnected;
  const towardRegister = nextMode === 'register';
  const showNextForm = () => renderAuthForm(message);

  clearTimeout(enterTimer);
  // Settle the first entrance so it never overlaps the slide.
  page.getAnimations({ subtree: true }).forEach((animation) => {
    if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
  });
  page.classList.remove('auth-enter');
  page.classList.add('auth-switching');
  page.setAttribute('aria-busy', 'true');
  wrap.inert = true;
  page.dataset.authMode = nextMode;
  mode = nextMode;
  setAuthHash(nextMode);

  try {
    if (reducedMotion()) {
      showNextForm();
    } else if (desktopLayout()) {
      // The panels cross at the halfway point, where the hero fully covers the form:
      // the content swaps there so the change is never seen mid-slide.
      const drift = towardRegister ? 26 : -26;
      await Promise.all([animateContentOut(wrap, drift * 0.6), wait(SLIDE_MS / 2)]);
      if (!isCurrent()) return;
      showNextForm();
      animateContentIn(wrap, { dx: -drift, delay: 40 });
      await wait(SLIDE_MS / 2 + 40);
    } else {
      const formTop = wrap.getBoundingClientRect().top + window.scrollY - 20;
      if (window.scrollY > formTop)
        window.scrollTo({ top: Math.max(0, formTop), behavior: 'smooth' });
      await morphCard(wrap, showNextForm, { dx: towardRegister ? 22 : -22 });
    }
  } finally {
    if (isCurrent()) {
      page.classList.remove('auth-switching');
      page.removeAttribute('aria-busy');
      wrap.inert = false;
      authModeSwitching = false;
      const queued = queuedAuthMode;
      queuedAuthMode = null;
      if (queued && queued !== nextMode) switchAuthMode(queued);
      else wrap.querySelector('h2')?.focus({ preventScroll: true });
    }
  }
}

// Keep the user's entries intact when a request needs to be retried.
function showAuthError(form, message) {
  const content = form.parentElement;
  content.querySelector('.auth-message')?.remove();
  const feedback = document.createElement('div');
  feedback.className = 'auth-message';
  feedback.setAttribute('role', 'alert');
  feedback.tabIndex = -1;
  feedback.textContent = message;
  form.before(feedback);
  feedback.focus({ preventScroll: true });
  if (!reducedMotion()) {
    form.animate(
      [
        { transform: 'translateX(0)' },
        { transform: 'translateX(-9px)' },
        { transform: 'translateX(7px)' },
        { transform: 'translateX(-4px)' },
        { transform: 'translateX(2px)' },
        { transform: 'translateX(0)' },
      ],
      { duration: 460, easing: 'ease-out' },
    );
  }
}

function backToLogin(wrap) {
  mode = 'login';
  morphCard(wrap, () => renderAuthForm()).then(() => {
    if (mode === 'login') wrap.querySelector('h2')?.focus({ preventScroll: true });
  });
}

function renderForgotPasswordForm(wrap, message = '') {
  wrap.innerHTML = `
    <div class="auth-form-content">
    <p class="auth-overline">PEMULIHAN AKUN</p>
    <h2 tabindex="-1">Lupa password?</h2>
    <p class="auth-intro">Masukkan email akun Anda. Kami akan mengirim tautan untuk membuat password baru.</p>
    ${message ? `<div class="auth-message" role="status">${escapeHtml(message)}</div>` : ''}
    <form class="auth-form" id="auth-forgot-form">
      <label for="auth-reset-email">Email</label>
      <input id="auth-reset-email" name="email" type="email" placeholder="nama@email.com" autocomplete="email" required>
      <button class="auth-submit" type="submit">Kirim tautan reset <span aria-hidden="true">→</span></button>
    </form>
    <p class="auth-switch"><button type="button" id="auth-back-login">Kembali ke login</button></p>
    </div>`;

  wrap.querySelector('#auth-back-login').addEventListener('click', () => backToLogin(wrap));
  wrap.querySelector('#auth-forgot-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('.auth-submit');
    const previousLabel = submit.innerHTML;
    submit.disabled = true;
    submit.innerHTML = '<span class="auth-spinner"></span> Mengirim tautan…';
    try {
      const email = new FormData(form).get('email');
      const result = await requestPasswordReset(email);
      morphCard(wrap, () =>
        renderAuthForm(
          result.message || 'Jika email terdaftar, tautan reset password akan dikirim.',
        ),
      );
    } catch (error) {
      showAuthError(form, error.message || 'Permintaan belum berhasil. Coba lagi.');
      submit.disabled = false;
      submit.innerHTML = previousLabel;
    }
  });
}

export function renderPasswordReset(token) {
  renderLogin('login', { force: true });
  const wrap = document.getElementById('auth-form-wrap');
  if (!wrap) return;
  const normalizedToken = String(token || '');
  if (!/^[a-f0-9]{64}$/i.test(normalizedToken)) {
    wrap.innerHTML = `<div class="auth-form-content"><p class="auth-overline">PEMULIHAN AKUN</p><h2 tabindex="-1">Tautan tidak valid</h2><p class="auth-intro">Minta tautan reset password yang baru dari halaman login.</p><p class="auth-switch"><button type="button" id="auth-back-login">Kembali ke login</button></p></div>`;
    wrap.querySelector('#auth-back-login').addEventListener('click', () => backToLogin(wrap));
    return;
  }

  wrap.innerHTML = `
    <div class="auth-form-content">
    <p class="auth-overline">PEMULIHAN AKUN</p>
    <h2 tabindex="-1">Buat password baru</h2>
    <p class="auth-intro">Gunakan password baru minimal 8 karakter.</p>
    <form class="auth-form" id="auth-reset-form">
      <label for="auth-new-password">Password baru</label>
      <input id="auth-new-password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
      <label for="auth-confirm-password">Konfirmasi password</label>
      <input id="auth-confirm-password" name="confirmPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
      <button class="auth-submit" type="submit">Simpan password baru <span aria-hidden="true">→</span></button>
    </form>
    </div>`;
  wrap.querySelector('#auth-reset-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    if (data.password !== data.confirmPassword) {
      showAuthError(form, 'Konfirmasi password belum cocok.');
      return;
    }
    const submit = form.querySelector('.auth-submit');
    submit.disabled = true;
    submit.innerHTML = '<span class="auth-spinner"></span> Menyimpan…';
    let message;
    try {
      const result = await resetPassword(normalizedToken, data.password);
      history.replaceState(null, '', `${location.pathname}${location.search}#login`);
      message = result.message || 'Password berhasil diperbarui. Silakan masuk.';
    } catch (error) {
      message = error.message || 'Tautan reset tidak valid atau sudah kedaluwarsa.';
    }
    mode = 'login';
    morphCard(wrap, () => renderAuthForm(message));
  });
}

async function configureGoogleButton(registering) {
  const container = document.getElementById('auth-google');
  const clientId = globalThis.FOODILEE_CONFIG?.googleClientId;
  if (!container) return;
  if (!clientId) {
    container.classList.remove('is-loading', 'is-ready');
    container.classList.add('is-unavailable');
    container.textContent = 'Google Sign-In belum dikonfigurasi.';
    container.title = 'Google Sign-In belum dikonfigurasi.';
    return;
  }

  try {
    await loadGoogleIdentity();
    if (!container.isConnected) return;
    container.replaceChildren();
    globalThis.google.accounts.id.initialize({
      client_id: clientId,
      callback: handleGoogleCredential,
    });
    container.classList.remove('is-loading', 'is-unavailable');
    container.classList.add('is-ready');
    container.removeAttribute('aria-live');
    globalThis.google.accounts.id.renderButton(container, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: registering ? 'signup_with' : 'signin_with',
      shape: 'pill',
      width: Math.min(container.clientWidth, 400),
    });
  } catch {
    if (!container.isConnected) return;
    container.classList.remove('is-loading', 'is-ready');
    container.classList.add('is-unavailable');
    container.textContent = 'Google Sign-In gagal dimuat. Coba muat ulang halaman.';
    container.title = 'Google Identity Services tidak dapat dimuat.';
  }
}

function loadGoogleIdentity() {
  if (globalThis.google?.accounts?.id) return Promise.resolve();
  if (googleIdentityScript) return googleIdentityScript;

  googleIdentityScript = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => (globalThis.google?.accounts?.id ? resolve() : reject());
    script.onerror = reject;
    document.head.appendChild(script);
  });
  return googleIdentityScript;
}

async function handleGoogleCredential(response) {
  try {
    const result = await loginWithGoogle(response.credential);
    await enterMarketplace(result.data.token, document.getElementById('auth-google'));
  } catch (error) {
    const message = error.message || 'Login dengan Google belum berhasil. Silakan coba lagi.';
    const form = document.getElementById('auth-form');
    if (form) showAuthError(form, message);
    else renderAuthForm(message);
  }
}

async function submitAuth(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('.auth-submit');
  const previousLabel = submit.innerHTML;
  const data = Object.fromEntries(new FormData(form));
  submit.disabled = true;
  submit.innerHTML = '<span class="auth-spinner"></span> Memproses…';
  try {
    if (mode === 'register') {
      if (data.password !== data.confirmPassword)
        throw new Error('Konfirmasi kata sandi belum cocok.');
      delete data.confirmPassword;
      delete data.acceptTerms;
      const usernameBase =
        (data.name || data.email.split('@')[0])
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, '')
          .slice(0, 20) || 'pengguna';
      data.username = `${usernameBase}_${Math.random().toString(36).slice(2, 6)}`;
    }
    const result = mode === 'register' ? await registerUser(data) : await loginUser(data);
    if (!result.success)
      throw new Error(
        result.message ||
          (mode === 'register' ? 'Pendaftaran gagal.' : 'Email atau kata sandi tidak cocok.'),
      );
    if (mode === 'register') {
      nextAuthMessage = 'Akun berhasil dibuat. Silakan masuk dengan email dan kata sandi Anda.';
      location.hash = '#login';
      return;
    }
    await enterMarketplace(result.data.token, submit);
  } catch (error) {
    if (form.isConnected) {
      showAuthError(form, error.message || 'Terjadi kendala. Silakan coba lagi.');
      submit.disabled = false;
      submit.innerHTML = previousLabel;
    }
  }
}

function waitForOverlayAnimation(overlay, timeout) {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      overlay.removeEventListener('animationend', onEnd);
      resolve();
    };
    const onEnd = (event) => {
      if (event.target === overlay) finish();
    };
    const timer = setTimeout(finish, timeout);
    overlay.addEventListener('animationend', onEnd);
  });
}

function waitForMarketplace() {
  if (document.querySelector('#app .mp-app')) return Promise.resolve();
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('#app .mp-app')) return;
      clearTimeout(timer);
      observer.disconnect();
      resolve();
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      resolve();
    }, 2500);
    observer.observe(document.getElementById('app'), { childList: true, subtree: true });
  });
}

async function enterMarketplace(token, origin) {
  if (enteringMarketplace) return;
  saveToken(token);
  enteringMarketplace = true;
  const arrivalRevision = ++marketplaceArrivalRevision;
  document.documentElement.dataset.authMarketplaceArrival = 'true';
  const finishArrival = () => {
    if (arrivalRevision !== marketplaceArrivalRevision) return;
    delete document.documentElement.dataset.authMarketplaceArrival;
    window.dispatchEvent(new Event('foodilee:auth-marketplace-ready'));
  };
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    location.hash = '#marketplace';
    enteringMarketplace = false;
    setTimeout(finishArrival, 850);
    return;
  }

  const overlay = document.createElement('div');
  overlay.className = 'auth-success-transition';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `<span class="auth-success-logo">${brandImage()}</span>`;
  // The cover grows out of the control that signed the user in.
  const rect = origin?.isConnected ? origin.getBoundingClientRect() : null;
  if (rect?.width) {
    overlay.style.setProperty('--auth-origin-x', `${rect.left + rect.width / 2}px`);
    overlay.style.setProperty('--auth-origin-y', `${rect.top + rect.height / 2}px`);
  }
  document.body.append(overlay);
  let marketplace;
  let mobileNav;
  try {
    await waitForOverlayAnimation(overlay, 760);
    location.hash = '#marketplace';
    await waitForMarketplace();
    marketplace = document.querySelector('#app .mp-app');
    mobileNav = document.querySelector('#app > .fi-mobile-nav');
    marketplace?.classList.add('auth-arriving');
    mobileNav?.classList.add('auth-arriving');
    await new Promise((resolve) => setTimeout(resolve, 100));
    overlay.classList.add('is-revealing');
    await waitForOverlayAnimation(overlay, 880);
  } finally {
    overlay.remove();
    marketplace?.classList.remove('auth-arriving');
    mobileNav?.classList.remove('auth-arriving');
    enteringMarketplace = false;
    setTimeout(finishArrival, 850);
  }
}

function injectStyle() {
  const link = loadStylesheet(
    'auth-style',
    new URL('../../styles/pages/auth.css', import.meta.url),
  );
  if (link.sheet) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    // A slow or failed stylesheet must never leave the page hidden.
    const timer = setTimeout(done, 3000);
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
  });
}
