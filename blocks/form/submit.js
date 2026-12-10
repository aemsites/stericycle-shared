import { getSubmitBaseUrl } from './constant.js';
import { appendFragment } from './lib/util.js';
import { getMetadata } from '../../scripts/aem.js';
import { sendDigitalDataEvent, sendEcommEntryPointEvent, pushToDataLayer } from '../../scripts/martech.js';
import { getFormName } from './utils.js';
import { resolveEcommerceRedirectUrl, resolveServiceLine } from './ecommerce.js';

/** Read the first matching form control by candidate name(s), with an optional fallback selector. */
function findControl(form, names, extraSelector) {
  const parts = names.map((n) => `[name="${n}"]`);
  if (extraSelector) parts.push(extraSelector);
  return form.querySelector(parts.join(', '));
}

/** Y/N presence flag for a control's value — used for PII fields; never emits the raw value. */
function presenceFlag(el) {
  return el && `${el.value ?? ''}`.trim() !== '' ? 'Y' : 'N';
}

/** Trimmed value of the first matching control, or '' when absent/empty. */
function readValue(form, names, extraSelector) {
  const el = findControl(form, names, extraSelector);
  return `${el?.value ?? ''}`.trim();
}

/** Visible label (button title) of the checked radio inside a fieldset matched by a class fragment. */
function readFieldsetLabel(form, classFragment) {
  const fieldset = form.querySelector(`fieldset[class*="${classFragment}"]`);
  const checked = fieldset?.querySelector('input:checked');
  if (!checked) return '';
  const label = (checked.id && fieldset.querySelector(`label[for="${checked.id}"]`))
    || checked.closest('.radio-wrapper')?.querySelector('label')
    || checked.parentElement?.querySelector('label');
  return `${label?.textContent ?? checked.value ?? ''}`.trim();
}

/** modal vs inline, from the form's placement. */
export function getFormType(form) {
  return form.closest('.modal') ? 'modal' : 'inline';
}

/** header / footer / body, from the carried opener origin or the form's placement. */
export function getFormSource(form) {
  const carried = form.closest('[data-form-source]')?.dataset.formSource;
  if (carried === 'header' || carried === 'footer' || carried === 'body') return carried;
  if (form.closest('header, .header')) return 'header';
  if (form.closest('footer, .footer')) return 'footer';
  return 'body';
}

/** Collect the shared lead-form data points (PII fields as Y/N presence flags only). */
function collectLeadDataPoints(form) {
  return {
    zipCode: readValue(form, ['zip', 'zipCode', 'zipcode', 'postalCode', 'postal_code', 'Zip']),
    serviceLine: resolveServiceLine(form),
    requestType: readFieldsetLabel(form, 'field-requesttype'),
    frequency: readFieldsetLabel(form, 'field-frequncy'),
    FN: presenceFlag(findControl(form, ['firstName', 'first_name', 'FirstName', 'fname'], '[autocomplete="given-name"]')),
    LN: presenceFlag(findControl(form, ['lastName', 'last_name', 'LastName', 'lname'], '[autocomplete="family-name"]')),
    Email: presenceFlag(findControl(form, ['email', 'emailAddress', 'Email', 'email_address'], 'input[type="email"]')),
    Phone: presenceFlag(findControl(form, ['phone', 'phoneNumber', 'Phone', 'phone_number'], 'input[type="tel"]')),
  };
}

/**
 * The BR.430 field set shared by `formStart` and `formSubmit` — same shape, read fresh at
 * whatever point the caller fires. PII fields are Y/N presence flags only.
 * @param {HTMLFormElement} form
 * @returns {{formType:string, formSource:string, leadId:null, eCommEntryPoint:'N', pageUrl:string}}
 */
export function buildLeadFormFields(form) {
  return {
    formType: getFormType(form),
    formSource: getFormSource(form),
    leadId: null,
    eCommEntryPoint: 'N',
    pageUrl: window.location.href,
    ...collectLeadDataPoints(form),
  };
}

// Every submission opts the user in to email communications (STERICMS-1055)
const OPT_IN_FIELD = 'newslettersignup';

// Delay before the eCommerce checkout redirect so analytics events can be sent
const ECOMM_REDIRECT_DELAY_MS = 1000;

/**
 * Fire the `formSubmit` analytics event (digitalData + GTM dataLayer) with the lead-form data points. PII is emitted as Y/N
 * presence flags only. `leadId` is passed through (currently null until the backend returns it).
 * @param {HTMLFormElement} form
 * @param {{ eCommEntryPoint?: 'Y'|'N', leadId?: string|null }} [options]
 */
function sendDataToAnalytics(form, options = {}) {
  const { eCommEntryPoint = 'N', leadId = null } = options;
  const quoteTypeField = form.querySelectorAll("input[name='quote_type'], input[name='Quote_Type'], input[name='QuoteType']");
  let quoteType = '';
  quoteTypeField.forEach((option) => {
    const value = option?.value;
    if (option.type === 'hidden' || option.checked || option.selected) {
      if (value) {
        // eslint-disable-next-line no-unsafe-optional-chaining
        quoteType = value?.charAt(0)?.toUpperCase() + value?.slice(1);
      }
    }
  });

  const serviceTypeField = form.querySelectorAll("input[name='serviceType1']");
  let serviceType;
  serviceTypeField.forEach((option) => {
    const value = option?.value;
    if (option.type === 'hidden' || option.checked || option.selected) {
      if (value) {
        // eslint-disable-next-line no-unsafe-optional-chaining
        serviceType = value?.charAt(0)?.toUpperCase() + value?.slice(1);
      }
    }
  });

  const eventData = {
    event: 'formSubmit',
    eventName: 'formSubmit',
    formName: getFormName(form),
    quoteType,
    serviceType,
    ...buildLeadFormFields(form),
    leadId,
    eCommEntryPoint,
  };
  sendDigitalDataEvent({ ...eventData, formElement: form });
  // Same event/payload to the GTM dataLayer (Google Ads); DOM element left out.
  pushToDataLayer(eventData);
}

// eslint-disable-next-line no-unused-vars
export async function submitSuccess(e, form) {
  // remove error message if exists
  const errorMessage = form.querySelector('.form-message.error-message');
  if (errorMessage) {
    errorMessage.remove();
  }
  sessionStorage.setItem('formSubmitted', 'true');
  // Read analytics from the populated form before it is reset below.
  sendDataToAnalytics(form);
  const { payload } = e;
  const thankYouMessageURL = payload?.body?.thankYouMessage;
  if (thankYouMessageURL) {
    let thankYouMsgEl = form.parentNode.querySelector('.form-message.success-message');
    if (!thankYouMsgEl) {
      thankYouMsgEl = document.createElement('div');
      thankYouMsgEl.className = 'form-message success-message';
    }
    const currentWizardPanel = form.querySelector('.current-wizard-step');
    if (currentWizardPanel) {
      currentWizardPanel.querySelectorAll('.field-wrapper').forEach((node) => { node.dataset.visible = 'false'; });
      await appendFragment(thankYouMsgEl, thankYouMessageURL);
      currentWizardPanel.append(thankYouMsgEl);
      form.querySelector('.wizard-button-prev').dataset.visible = 'false';
      form.querySelector('.wizard-button-next').dataset.visible = 'false';
      form.querySelector('.submit-wrapper').dataset.visible = 'false';
      const formName = getFormName(form);
      sendDigitalDataEvent({
        event: 'nextStep',
        formName,
        formStep: (parseInt(currentWizardPanel.dataset?.index, 10) + 1).toString(), // thank you message is displayed in the last step of the wizard
      });
    } else {
      form.querySelectorAll('.field-wrapper:not(.field-header)').forEach((node) => { node.dataset.visible = 'false'; });
      await appendFragment(thankYouMsgEl, payload?.body?.thankYouMessage);
      form.append(thankYouMsgEl);
    }
    form.reset();
  }
  form.setAttribute('data-submitting', 'false');
  form.querySelector('button[type="submit"]').disabled = false;
}

// eslint-disable-next-line no-unused-vars
export async function submitFailure(e, form) {
  form.classList.add('submit-failure');
  const { payload } = e;
  let errorMessage = form.querySelector('.form-message.error-message');
  if (!errorMessage) {
    errorMessage = document.createElement('div');
    errorMessage.className = 'form-message error-message';
  }
  await appendFragment(errorMessage, payload?.submitErrorMessage);
  form.prepend(errorMessage);
  form.setAttribute('data-submitting', 'false');
  form.querySelector('button[type="submit"]').disabled = false;
}

function generateUnique() {
  return new Date().valueOf() + Math.random();
}

function getFieldValue(fe, payload) {
  if (fe.type === 'radio') {
    return fe.form.elements[fe.name].value;
  } if (fe.type === 'checkbox') {
    if (fe.checked) {
      if (payload[fe.name]) {
        return `${payload[fe.name]},${fe.value}`;
      }
      return fe.value;
    }
    return 'false';
  } if (fe.type !== 'file') {
    return fe.value;
  }
  return null;
}

function getCountryAndLanguage() {
  const locale = getMetadata('locale');
  return locale?.split('-') || ['en', 'us'];
}

function getGoogleAdWordsClickID() {
  const cookies = document.cookie.split(';');
  return cookies?.find((row) => row.includes('gclid='))?.split('=')[1];
}

async function constructPayload(form, captcha) {
  const [language, country] = getCountryAndLanguage();
  const payload = {
    __id__: generateUnique(),
    ':currentPagePath': `/content/shred-it/${country}/${language}`,
    currentPagePath: window.location.pathname,
    jobPropertiesUrl: `https://main--shredit--stericycle.aem.page${form.dataset.action}.json`,
    formName: form.dataset?.action,
    formURL: window.location.href,
    webCountry: country === 'ca' ? country.toUpperCase() : country,
    webLanguage: language,
    googleAdwordsClickID1: getGoogleAdWordsClickID(),
  };
  [...form.elements].forEach((fe) => {
    if (fe.name && !fe.matches('button') && !fe.disabled && fe.tagName !== 'FIELDSET') {
      const value = getFieldValue(fe, payload);
      if (fe.closest('.repeat-wrapper')) {
        payload[fe.name] = payload[fe.name] ? `${payload[fe.name]},${fe.value}` : value;
      } else {
        payload[fe.name] = value;
      }
    }
  });
  payload[OPT_IN_FIELD] = 'true';

  if (captcha) {
    const token = await captcha.getToken();
    payload['g-recaptcha-response'] = token;
  }
  return { payload };
}

function createFormData(payload) {
  const formData = new FormData();
  Object.keys(payload).forEach((key) => {
    formData.append(key, payload[key]);
  });
  return formData;
}

async function prepareRequest(form, captcha) {
  const { payload } = await constructPayload(form, captcha);
  const headers = {
    'Content-Type': 'application/json',
  };
  const body = { data: payload };
  const url = `${getSubmitBaseUrl()}/bin/edgedelivery/form`;
  return { headers, body, url };
}

export async function submitForm(e, form, captcha) {
  try {
    // eCommerce flow: redirect to the external checkout instead of the lead-capture POST.
    // Falls through to the normal POST when disabled, off globally, or no URL resolves.
    const redirectUrl = await resolveEcommerceRedirectUrl(form);
    if (redirectUrl) {
      // eComm entry point: the form hands off to the external checkout, so eCommEntryPoint = 'Y'.
      sendDataToAnalytics(form, { eCommEntryPoint: 'Y' });
      // Fire the eComm entry-point event; entryPointLocation from the form placement.
      const lead = collectLeadDataPoints(form);
      const src = getFormSource(form); // header | footer | body
      sendEcommEntryPointEvent({
        serviceLine: lead.serviceLine,
        eCommEntryPoint: 'Y',
        entryPointLocation: `${src.charAt(0).toUpperCase() + src.slice(1)} Form`, // Header Form | Footer Form | Body Form
        zipCode: lead.zipCode,
        FN: lead.FN,
        LN: lead.LN,
        Email: lead.Email,
        Phone: lead.Phone,
      });
      // Give the analytics beacons time to dispatch before the page unloads.
      await new Promise((resolve) => { setTimeout(resolve, ECOMM_REDIRECT_DELAY_MS); });
      window.location.assign(redirectUrl);
      return;
    }
    // eslint-disable-next-line no-unused-vars
    const { headers, body, url } = await prepareRequest(form, captcha);
    const formData = createFormData(body.data);
    const response = await fetch(url, {
      method: 'POST',
      body: formData,
    });
    if (response.ok) {
      submitSuccess(
        {
          payload: {
            body: {
              thankYouMessage: form.dataset.thankYouMsg,
              redirectUrl: form.dataset.redirectUrl,
            },
          },
        },
        form,
      );
    } else {
      submitFailure({
        payload: {
          submitErrorMessage: form.dataset.submitErrorMessage,
        },
      }, form);
    }
  } catch (error) {
    submitFailure({
      payload: {
        submitErrorMessage: form.dataset.submitErrorMessage,
      },
    }, form);
  }
}

/**
 * Clear the "currently submitting" lock so the form can be used again.
 * The eCommerce hand-off intentionally leaves the lock set (the page is navigating away to the
 * external checkout), so it has to be unwound when the user comes back to a restored page.
 */
export function resetSubmitState(form) {
  if (!form) return;
  form.setAttribute('data-submitting', 'false');
  form.querySelectorAll('button[type="submit"]').forEach((button) => {
    button.disabled = false;
    button.removeAttribute('disabled');
  });
}

// The eCommerce flow leaves the page via window.location.assign(). Browsers keep the page in the
// back/forward cache, so pressing Back restores the frozen DOM and JS state as-is — the disabled
// submit button and data-submitting="true" included — without re-running any block code
// (no DOMContentLoaded, no decorate()). pageshow with event.persisted is the only signal for that
// restore, so unwind the submit lock there.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  document.querySelectorAll('form[data-submitting="true"]').forEach(resetSubmitState);
});
