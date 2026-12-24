const CLOSED_PATTERNS =
  /마감된\s*공고|채용이\s*마감|종료된\s*공고|no longer accepting applications|position has been filled|job (?:not found|closed)/i;
const ALREADY_APPLIED_PATTERNS =
  /이미\s*지원|지원\s*완료된\s*공고|already applied|you have already submitted/i;
const CONFIRMATION_PATTERNS =
  /지원이?\s*완료|지원서.*제출.*완료|thank you for applying|application (?:has been )?(?:submitted|received)|we received your application/i;
const LOGIN_PATTERNS = /로그인\s*후\s*이용|sign in to apply|log in to continue|please sign in/i;

/**
 * Extracts normalized interactive form fields, labels, options, required flags, and submit control.
 * @param {import('playwright').Page} page
 * @returns {Promise<{
 *   fields: Array<{
 *     fieldId: string;
 *     selector: string;
 *     name: string;
 *     label: string;
 *     type: string;
 *     required: boolean;
 *     options?: string[];
 *     placeholder: string;
 *     maxLength?: number;
 *   }>;
 *   hasResumeUpload: boolean;
 *   submitButtonText: string;
 *   submitSelector: string;
 *   pageTitle: string;
 *   finalUrl: string;
 *   jobDescriptionSnippet: string;
 *   closed: boolean;
 *   alreadyApplied: boolean;
 *   loginRequired: boolean;
 * }>}
 */
export async function inspectPageForm(page) {
  const snapshot = await page.evaluate(() => {
    const bodyText = (document.body?.innerText || '').trim();
    const esc = (value) =>
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(value)
        : String(value).replace(/["\\]/g, '\\$&');

    const getLabel = (el) => {
      if (el.id) {
        const explicit = document.querySelector(`label[for="${esc(el.id)}"]`);
        if (explicit?.textContent?.trim()) return explicit.textContent.trim();
      }
      const wrapped = el.closest('label');
      if (wrapped?.textContent?.trim()) return wrapped.textContent.trim();
      const aria = el.getAttribute('aria-label');
      if (aria?.trim()) return aria.trim();
      const container = el.closest('[class*="field"], [class*="question"], .form-group, li, tr');
      const heading = container?.querySelector('label, legend, [class*="label"], [class*="title"]');
      if (heading?.textContent?.trim()) return heading.textContent.trim();
      return el.getAttribute('placeholder') || el.getAttribute('name') || '';
    };

    const buildSelector = (el, idx) => {
      if (el.id) return `#${esc(el.id)}`;
      const name = el.getAttribute('name');
      const type = el.getAttribute('type');
      if (name) {
        const tag = el.tagName.toLowerCase();
        const candidate = type
          ? `${tag}[name="${esc(name)}"][type="${esc(type)}"]`
          : `${tag}[name="${esc(name)}"]`;
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      }
      const attrName = 'data-ats-field-idx';
      el.setAttribute(attrName, String(idx));
      return `[${attrName}="${idx}"]`;
    };

    const nodes = Array.from(document.querySelectorAll('input, textarea, select'));
    const fields = [];
    const seenFieldIds = new Set();
    const radioGroups = new Map();
    let hasResumeUpload = false;
    let idx = 0;

    const uniqueFieldId = (base) => {
      const candidate = base || `field_${idx}`;
      if (!seenFieldIds.has(candidate)) {
        seenFieldIds.add(candidate);
        return candidate;
      }
      const next = `${candidate}_${idx}`;
      seenFieldIds.add(next);
      return next;
    };

    const getRadioGroupLabel = (el) => {
      const fieldset = el.closest('fieldset');
      const legend = fieldset?.querySelector('legend');
      if (legend?.textContent?.trim()) return legend.textContent.trim();
      const container = el.closest('[class*="field"], [class*="question"], .form-group, li, tr');
      const heading = container?.querySelector('label, legend, [class*="label"], [class*="title"]');
      if (heading?.textContent?.trim()) return heading.textContent.trim();
      return el.getAttribute('aria-label') || el.getAttribute('name') || '';
    };

    for (const el of nodes) {
      const tag = el.tagName.toLowerCase();
      const rawType = (
        el.getAttribute('type') ||
        (tag === 'textarea' ? 'textarea' : tag === 'select' ? 'select' : 'text')
      ).toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'image', 'search'].includes(rawType)) continue;
      if (el.disabled) continue;

      const label = getLabel(el).replace(/\s+/g, ' ').slice(0, 180);
      const name = el.getAttribute('name') || '';
      const style = window.getComputedStyle(el);
      const isFile = rawType === 'file';
      const isCheckable = rawType === 'checkbox' || rawType === 'radio';
      if (!isFile) {
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (
          el.getAttribute('aria-hidden') === 'true' ||
          Boolean(el.closest('[aria-hidden="true"]'))
        ) {
          continue;
        }
        if (el.tabIndex === -1 && el.readOnly) continue;
        const rects = el.getClientRects();
        if (isCheckable) {
          const wrapLabel = el.closest('label');
          if (rects.length === 0 && (!wrapLabel || wrapLabel.getClientRects().length === 0)) {
            continue;
          }
        } else {
          if (rects.length === 0) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 2 && rect.height <= 2) continue;
          if (parseFloat(style.opacity || '1') === 0) continue;
        }
      }
      if (isFile) {
        if (
          /resume|cv|이력서|포트폴리오|attach|file/i.test(`${label} ${name}`) ||
          !hasResumeUpload
        ) {
          hasResumeUpload = true;
        }
      }

      if (rawType === 'radio' && name) {
        const optionLabel = (label || el.getAttribute('value') || '').trim();
        const optionValue = optionLabel || String(el.getAttribute('value') || '').trim();
        const isReq = el.required || el.getAttribute('aria-required') === 'true';
        const existingGroup = radioGroups.get(name);
        if (existingGroup) {
          if (optionValue && !existingGroup.options.includes(optionValue)) {
            existingGroup.options.push(optionValue);
          }
          existingGroup.required = existingGroup.required || isReq;
        } else {
          const groupLabel = getRadioGroupLabel(el).replace(/\s+/g, ' ').slice(0, 180);
          const groupField = {
            fieldId: uniqueFieldId(name),
            selector: `input[type="radio"][name="${esc(name)}"]`,
            name,
            label: groupLabel,
            type: 'radio',
            required: isReq || /\*|\(필수\)|\[필수\]/.test(groupLabel),
            options: optionValue ? [optionValue] : [],
            placeholder: '',
          };
          radioGroups.set(name, groupField);
          fields.push(groupField);
          idx += 1;
        }
        continue;
      }

      const selector = buildSelector(el, idx);
      const fieldId = uniqueFieldId(el.id || name || `field_${idx}`);
      idx += 1;

      const options =
        tag === 'select'
          ? Array.from(el.options || [])
              .map((opt) => (opt.textContent || opt.value || '').trim())
              .filter(Boolean)
              .slice(0, 40)
          : undefined;

      const required =
        el.required ||
        el.getAttribute('aria-required') === 'true' ||
        /\*|\(필수\)|\[필수\]/.test(label);

      const maxLenAttr = el.getAttribute('maxlength');
      const maxLength = maxLenAttr && Number(maxLenAttr) > 0 ? Number(maxLenAttr) : undefined;

      fields.push({
        fieldId,
        selector,
        name,
        label,
        type: rawType,
        required,
        ...(options ? { options } : {}),
        placeholder: (el.getAttribute('placeholder') || '').slice(0, 120),
        ...(maxLength ? { maxLength } : {}),
      });
      if (fields.length >= 80) break;
    }

    const isVisibleSubmitControl = (btn) => {
      const style = window.getComputedStyle(btn);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return btn.getClientRects().length > 0;
    };
    const readButtonText = (btn) =>
      (btn.textContent || btn.getAttribute('value') || '').trim().replace(/\s+/g, ' ');
    const markSubmitButton = (btn, btnIdx, text) => {
      submitButtonText = text.slice(0, 80);
      if (btn.id) {
        submitSelector = `#${esc(btn.id)}`;
      } else {
        btn.setAttribute('data-ats-submit', String(btnIdx));
        submitSelector = `[data-ats-submit="${btnIdx}"]`;
      }
    };
    const excludedSubmitText = /search|검색|취소|cancel|로그인|login|sign in|subscribe|구독/i;
    const pickBestCandidate = (nodesList, predicate) => {
      let disabledFallback = null;
      for (let i = 0; i < nodesList.length; i += 1) {
        const btn = nodesList[i];
        if (!isVisibleSubmitControl(btn)) continue;
        const text = readButtonText(btn);
        if (!text || excludedSubmitText.test(text)) continue;
        if (predicate && !predicate(text)) continue;
        if (!btn.disabled) return { btn, i, text };
        if (!disabledFallback) disabledFallback = { btn, i, text };
      }
      return disabledFallback;
    };

    let submitButtonText = '';
    let submitSelector = '';

    // Tier 1: #application_form submit control.
    const appFormSubmits = Array.from(
      document.querySelectorAll(
        '#application_form button[type="submit"], #application_form input[type="submit"]'
      )
    );
    let chosen = pickBestCandidate(appFormSubmits);

    // Tier 2: any visible form submit control.
    if (!chosen) {
      const formSubmits = Array.from(
        document.querySelectorAll('form button[type="submit"], form input[type="submit"]')
      );
      chosen = pickBestCandidate(formSubmits);
    }

    // Tier 3 & 4: explicit submit text first, then generic apply CTA fallback.
    if (!chosen) {
      const buttons = Array.from(
        document.querySelectorAll('button, input[type="submit"], a[role="button"]')
      );
      chosen =
        pickBestCandidate(buttons, (text) =>
          /^(?:submit(?:\s+application)?|지원서\s*제출|제출하기|제출|완료)$/i.test(text)
        ) || pickBestCandidate(buttons, (text) => /^(?:apply(?:\s+now)?|지원하기)$/i.test(text));
    }

    if (chosen) {
      markSubmitButton(chosen.btn, chosen.i, chosen.text);
    }

    return {
      fields,
      hasResumeUpload,
      submitButtonText,
      submitSelector,
      pageTitle: document.title || '',
      jobDescriptionSnippet: bodyText.slice(0, 1800),
      bodyTextSample: bodyText.slice(0, 3500),
    };
  });

  const sample = `${snapshot.pageTitle}\n${snapshot.bodyTextSample}`;
  return {
    fields: snapshot.fields,
    hasResumeUpload: snapshot.hasResumeUpload,
    submitButtonText: snapshot.submitButtonText,
    submitSelector: snapshot.submitSelector,
    pageTitle: snapshot.pageTitle,
    finalUrl: page.url(),
    jobDescriptionSnippet: snapshot.jobDescriptionSnippet,
    closed: CLOSED_PATTERNS.test(sample) && snapshot.fields.length < 2,
    alreadyApplied: ALREADY_APPLIED_PATTERNS.test(sample),
    loginRequired: LOGIN_PATTERNS.test(sample) && snapshot.fields.length === 0,
  };
}

/**
 * Re-binds planned answers to the live inspected form schema by fieldId/name/label
 * so async DOM shifts between /inspect-form and /submit never target the wrong input.
 * @param {Array<{ fieldId: string; selector?: string; name?: string; label?: string; type?: string; value: string | boolean }>} answers
 * @param {{ fields?: Array<{ fieldId?: string; selector?: string; name?: string; label?: string; type?: string }> } | null} currentFormSchema
 */
function resolveLiveAnswer(answer, currentFormSchema) {
  const fields = Array.isArray(currentFormSchema?.fields) ? currentFormSchema.fields : [];
  if (fields.length === 0) return answer;
  const byId = fields.find((f) => f.fieldId && f.fieldId === answer.fieldId);
  if (byId?.selector) {
    return {
      ...answer,
      selector: byId.selector,
      name: byId.name ?? answer.name,
      type: byId.type ?? answer.type,
    };
  }
  if (answer.name) {
    const byName = fields.find((f) => f.name === answer.name);
    if (byName?.selector) {
      return { ...answer, selector: byName.selector, type: byName.type ?? answer.type };
    }
  }
  if (answer.label) {
    const targetLabel = answer.label.trim().toLowerCase();
    const byLabel = fields.find(
      (f) =>
        String(f.label || '')
          .trim()
          .toLowerCase() === targetLabel
    );
    if (byLabel?.selector) {
      return {
        ...answer,
        selector: byLabel.selector,
        name: byLabel.name ?? answer.name,
        type: byLabel.type ?? answer.type,
      };
    }
  }
  if (typeof answer.selector === 'string' && answer.selector.startsWith('[data-ats-field-idx=')) {
    return null;
  }
  return answer;
}

/**
 * Applies planned field answers using React-safe fill/select/check operations.
 * @param {import('playwright').Page} page
 * @param {Array<{ fieldId: string; selector?: string; name?: string; label?: string; type?: string; value: string | boolean }>} answers
 * @param {string | null} resumeFilePath
 * @param {{ fields?: Array<{ fieldId?: string; selector?: string; name?: string; label?: string; type?: string }> } | null} [currentFormSchema]
 * @returns {Promise<{ filledFieldsCount: number; fileUploaded: boolean; errors: string[] }>}
 */
export async function applyPlannedAnswers(page, answers, resumeFilePath, currentFormSchema = null) {
  let filledFieldsCount = 0;
  let fileUploaded = false;
  /** @type {string[]} */
  const errors = [];

  for (const rawAnswer of Array.isArray(answers) ? answers : []) {
    const answer = resolveLiveAnswer(rawAnswer, currentFormSchema);
    if (!answer?.selector) continue;
    try {
      const type = String(answer.type || '').toLowerCase();
      if (type === 'file') continue;

      if (type === 'radio') {
        const desired = String(answer.value ?? '')
          .trim()
          .toLowerCase();
        if (!desired) continue;
        const matched = await page.evaluate(
          ({ selector, wanted }) => {
            const esc = (v) =>
              typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? CSS.escape(v)
                : String(v).replace(/["\\]/g, '\\$&');
            const radios = Array.from(document.querySelectorAll(selector));
            const pickLabel = (radio) => {
              let lbl = '';
              if (radio.id) {
                lbl = document.querySelector(`label[for="${esc(radio.id)}"]`)?.textContent || '';
              }
              if (!lbl) lbl = radio.closest('label')?.textContent || '';
              return lbl.replace(/\s+/g, ' ').trim().toLowerCase();
            };
            const tagMatch = (radio) => {
              const token = `ats-radio-${Math.random().toString(36).slice(2, 10)}`;
              radio.setAttribute('data-ats-radio-pick', token);
              return `[data-ats-radio-pick="${token}"]`;
            };
            // Pass 1: exact value or label match so "No" never picks "Not applicable".
            for (const radio of radios) {
              const value = String(radio.getAttribute('value') || '')
                .trim()
                .toLowerCase();
              const labelNorm = pickLabel(radio);
              if (value === wanted || labelNorm === wanted) return tagMatch(radio);
            }
            // Pass 2: substring fallback when no exact match exists.
            for (const radio of radios) {
              const labelNorm = pickLabel(radio);
              if (labelNorm && labelNorm.includes(wanted)) return tagMatch(radio);
            }
            return null;
          },
          { selector: answer.selector, wanted: desired }
        );
        if (matched) {
          await page.locator(matched).first().check({ timeout: 5_000 });
          filledFieldsCount += 1;
        } else {
          errors.push(`${answer.fieldId}: matching radio option not found`);
        }
        continue;
      }

      const locator = page.locator(answer.selector).first();
      if ((await locator.count()) === 0) continue;

      if (type === 'checkbox') {
        const desired = answer.value === true;
        if (desired) await locator.check({ timeout: 5_000 });
        else await locator.uncheck({ timeout: 5_000 });
        filledFieldsCount += 1;
      } else if (type === 'select') {
        const val = String(answer.value ?? '');
        try {
          await locator.selectOption({ label: val }, { timeout: 5_000 });
        } catch {
          await locator.selectOption(val, { timeout: 5_000 });
        }
        filledFieldsCount += 1;
      } else {
        await locator.fill(String(answer.value ?? ''), { timeout: 5_000 });
        filledFieldsCount += 1;
      }
    } catch (error) {
      errors.push(`${answer.fieldId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (resumeFilePath) {
    try {
      const fileInputs = page.locator('input[type="file"]');
      if ((await fileInputs.count()) > 0) {
        await fileInputs.first().setInputFiles(resumeFilePath, { timeout: 10_000 });
        fileUploaded = true;
      }
    } catch (error) {
      errors.push(`resume_upload: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { filledFieldsCount, fileUploaded, errors };
}

/**
 * Checks DOM text for submission confirmation after clicking the submit button.
 * @param {import('playwright').Page} page
 * @returns {Promise<{ confirmed: boolean; confirmationText: string }>}
 */
export async function detectConfirmation(page) {
  try {
    const text = await page.evaluate(() => (document.body?.innerText || '').trim().slice(0, 3000));
    const url = page.url();
    const matched =
      CONFIRMATION_PATTERNS.test(text) || /thank|confirm|complete|submitted/i.test(url);
    return {
      confirmed: matched,
      confirmationText: matched ? text.slice(0, 300) : '',
    };
  } catch {
    return { confirmed: false, confirmationText: '' };
  }
}

/**
 * Returns required visible fields that remain empty after filling.
 * Radio buttons are evaluated as named groups so selecting one option satisfies the group.
 * @param {import('playwright').Page} page
 * @returns {Promise<string[]>}
 */
export async function findMissingRequiredInputs(page) {
  return page.evaluate(() => {
    const missing = [];
    const radioGroups = new Map();
    const controls = Array.from(document.querySelectorAll('input, textarea, select'));
    for (const el of controls) {
      if (el.disabled) continue;
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'image', 'search'].includes(type)) continue;
      const style = window.getComputedStyle(el);
      const isFile = type === 'file';
      const isCheckable = type === 'checkbox' || type === 'radio';
      if (!isFile) {
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (
          el.getAttribute('aria-hidden') === 'true' ||
          Boolean(el.closest('[aria-hidden="true"]'))
        ) {
          continue;
        }
        if (el.tabIndex === -1 && el.readOnly) continue;
        const rects = el.getClientRects();
        if (isCheckable) {
          const wrapLabel = el.closest('label');
          if (rects.length === 0 && (!wrapLabel || wrapLabel.getClientRects().length === 0)) {
            continue;
          }
        } else {
          if (rects.length === 0) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 2 && rect.height <= 2) continue;
          if (parseFloat(style.opacity || '1') === 0) continue;
        }
      }

      const required = el.required || el.getAttribute('aria-required') === 'true';
      if (type === 'radio') {
        const name = el.getAttribute('name') || el.id || 'radio';
        const state = radioGroups.get(name) || { required: false, checked: false };
        state.required = state.required || required;
        state.checked = state.checked || el.checked;
        radioGroups.set(name, state);
        continue;
      }
      if (!required) continue;
      if (type === 'checkbox') {
        if (!el.checked) missing.push(el.getAttribute('name') || el.id || 'checkbox');
      } else if (type === 'file') {
        if (!el.files || el.files.length === 0)
          missing.push(el.getAttribute('name') || el.id || 'file');
      } else if (!String(el.value || '').trim()) {
        missing.push(el.getAttribute('name') || el.id || 'input');
      }
    }
    for (const [name, state] of radioGroups.entries()) {
      if (state.required && !state.checked) {
        missing.push(name);
      }
    }
    return missing.slice(0, 20);
  });
}
