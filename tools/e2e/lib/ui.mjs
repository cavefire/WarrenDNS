export const TIMEOUT = Number(process.env.E2E_TIMEOUT_MS || 10_000);

async function waitFor(page, what, fn, ...args) {
  try {
    const h = await page.waitForFunction(fn, { timeout: TIMEOUT, polling: 100 }, ...args);
    return h.asElement() ?? h;
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error(`timed out after ${TIMEOUT / 1000} s waiting for ${what}`);
    throw e;
  }
}

export async function install(page) {
  const norm = () => {
    window.__norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  };
  await page.evaluateOnNewDocument(norm);
  await page.evaluate(norm);
}

export async function button(page, text, { scope = 'body', enabled = true, prefix = false } = {}) {
  return waitFor(
    page,
    `${enabled ? 'enabled ' : ''}button "${text}" in ${scope}`,
    (text, scope, enabled, prefix) => {
      const want = window.__norm(text);
      for (const root of document.querySelectorAll(scope)) {
        for (const b of root.querySelectorAll('button, a, [role=tab]')) {
          const t = window.__norm(b.textContent);
          if ((prefix ? !t.startsWith(want) : t !== want) || !b.offsetParent) continue;
          if (enabled && (b.disabled || b.getAttribute('aria-disabled') === 'true')) continue;
          return b;
        }
      }
      return false;
    },
    text,
    scope,
    enabled,
    prefix
  );
}

export async function click(page, text, opts) {
  await (await button(page, text, opts)).click();
}

export async function tab(page, text, { scope = 'body' } = {}) {
  const t = await waitFor(
    page,
    `tab "${text}" in ${scope}`,
    (text, scope) => [...document.querySelectorAll(`${scope} [role=tab]`)].find((t) => t.offsetParent && window.__norm(t.textContent).includes(window.__norm(text))) ?? false,
    text,
    scope
  );
  await t.click();
}

export async function field(page, label, { scope = 'body' } = {}) {
  return waitFor(
    page,
    `field "${label}" in ${scope}`,
    (label, scope) => {
      const want = window.__norm(label);
      for (const root of document.querySelectorAll(scope)) {
        for (const l of root.querySelectorAll('label')) {
          if (!window.__norm(l.textContent).startsWith(want)) continue;
          const input = l.control ?? l.parentElement.querySelector('input:not([type=file]), select, textarea');
          if (input && input.offsetParent && input.type !== 'file') return input;
        }
        // Kumo/Base UI selects, combobox button named by aria-labelledby
        for (const c of root.querySelectorAll('[role=combobox][aria-labelledby]')) {
          const name = c
            .getAttribute('aria-labelledby')
            .split(' ')
            .map((id) => document.getElementById(id)?.textContent)
            .join(' ');
          if (window.__norm(name).startsWith(want) && c.offsetParent) return c;
        }
      }
      return false;
    },
    label,
    scope
  );
}

// typing a whole PEM is way too slow
export async function fill(handle, value) {
  await handle.evaluate((el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

export async function type(page, label, value, opts) {
  const input = await field(page, label, opts);
  await fill(input, '');
  await input.type(String(value));
  return input;
}

export async function select(page, label, value, opts) {
  const s = await field(page, label, opts);
  if (await s.evaluate((el) => el.tagName === 'SELECT')) {
    await s.select(value);
    return s;
  }
  await s.click();
  const option = await waitFor(
    page,
    `option "${value}" of "${label}"`,
    (value) => {
      const opts = [...document.querySelectorAll('[role=option]')].filter((o) => o.offsetParent);
      const want = window.__norm(value);
      return opts.find((o) => window.__norm(o.textContent) === want) ?? opts.find((o) => window.__norm(o.textContent).startsWith(want)) ?? false;
    },
    value
  );
  await option.click();
  await s.evaluate((el) => new Promise((resolve) => {
    const done = () => el.getAttribute('aria-expanded') !== 'true' && resolve();
    new MutationObserver(done).observe(el, { attributes: true });
    done();
  }));
  return s;
}

export async function menuItem(page, text) {
  const item = await waitFor(
    page,
    `menu item "${text}"`,
    (text) => [...document.querySelectorAll('[role=menuitem]')].find((m) => m.offsetParent && window.__norm(m.textContent) === window.__norm(text)) ?? false,
    text
  );
  await item.click();
}


export async function seeText(page, text, { scope = 'body' } = {}) {
  return waitFor(
    page,
    `text "${text}" in ${scope}`,
    (text, scope) => [...document.querySelectorAll(scope)].some((e) => window.__norm(e.innerText).includes(window.__norm(text))),
    text,
    scope
  );
}

export async function noText(page, text, { scope = 'body' } = {}) {
  return waitFor(
    page,
    `text "${text}" to go away from ${scope}`,
    (text, scope) => ![...document.querySelectorAll(scope)].some((e) => window.__norm(e.innerText).includes(window.__norm(text))),
    text,
    scope
  );
}

export async function toast(page, text) {
  const h = await waitFor(
    page,
    `toast "${text}"`,
    (text) => {
      for (const t of document.querySelectorAll('[aria-label=Notifications] [role=dialog]')) {
        if (window.__norm(t.innerText).includes(window.__norm(text))) return { ok: true };
        if (t.querySelector('[data-kumo-part=surface]')?.className.includes('kumo-danger')) return { ok: false, text: t.innerText };
      }
      return false;
    },
    text
  );
  const r = await h.jsonValue();
  if (!r.ok) throw new Error(`expected toast "${text}", got error toast "${r.text}"`);
}

export async function row(page, texts, { scope = 'body' } = {}) {
  texts = [].concat(texts);
  return waitFor(
    page,
    `table row with ${texts.map((t) => `"${t}"`).join(', ')} in ${scope}`,
    (texts, scope) => {
      for (const root of document.querySelectorAll(scope)) {
        for (const tr of root.querySelectorAll('tbody tr')) {
          const t = window.__norm(tr.innerText);
          if (texts.every((x) => t.includes(window.__norm(x)))) return tr;
        }
      }
      return false;
    },
    texts,
    scope
  );
}

export async function card(page, title) {
  return waitFor(
    page,
    `card "${title}"`,
    (title) => {
      for (const h of document.querySelectorAll('h2')) {
        if (window.__norm(h.textContent) === window.__norm(title)) return h.closest('section, .shadow-card') ?? false;
      }
      return false;
    },
    title
  );
}

export async function goto(page, url) {
  await page.goto(url, { waitUntil: 'networkidle0' });
}
