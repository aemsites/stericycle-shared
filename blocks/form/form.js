import { extractFormDefinition as extractSheetDefinition, renderForm as renderDocForm } from './lib/docform.js';
import decorateUTM from './utm.js';
import { readBlockConfig } from '../../scripts/aem.js';
import { sendDigitalDataEvent } from '../../scripts/martech.js';
import { getFormName } from './utils.js';
import { resolveServiceLine } from './ecommerce.js';
import { buildLeadFormFields } from './submit.js';

export default async function decorate(block) {
  const { container, formDef } = await extractSheetDefinition(block);
  if (formDef && formDef.properties?.source === 'sheet') {
    // eCommerce redirect settings authored as block metadata rows (see blocks/form/ecommerce.js)
    const cfg = readBlockConfig(block);
    const form = await renderDocForm(formDef);
    await decorateUTM(form);
    if (form) {
      form.dataset.ecommerceEnable = String(cfg['ecommerce-enable'] || '').trim().toLowerCase();
      form.dataset.ecommerceFlow = cfg['ecommerce-flow'] || '';
      // strip the two-cell config rows so they don't render as stray text (link row has one cell)
      block.querySelectorAll(':scope > div').forEach((row) => {
        if (row.children.length >= 2) row.remove();
      });
      form.setAttribute('tabindex', '-1');
      container.replaceWith(form);
      const inputs = form.querySelectorAll('.field-wrapper input');
      const excludeTypes = ['checkbox', 'radio'];
      inputs.forEach((input) => {
        if (!excludeTypes.includes(input.type)) {
          const wrapper = input.closest('.field-wrapper');
          wrapper.insertAdjacentElement('afterbegin', input);
          wrapper.classList.add('floating-field');
          if (!input.placeholder) {
            input.placeholder = ' ';
          }
        }
      });
      const fieldsets = form.querySelectorAll('fieldset[class*="field-requesttype"], fieldset[class*="field-frequncy"]');
      fieldsets.forEach((fieldset) => {
        fieldset.classList.add('splitbuttons');
      });

      // Move radio-wrapper elements into a radio-wrapper-container div
      form.querySelectorAll('fieldset.splitbuttons').forEach((fieldset) => {
        const radioWrappers = fieldset.querySelectorAll('.radio-wrapper');
        const radioWrapperContainer = fieldset.querySelector('.radio-wrapper-container');
        if (radioWrappers.length > 0 && !radioWrapperContainer) {
          const wrapperDiv = document.createElement('div');
          wrapperDiv.classList.add('radio-wrapper-container');
          const legend = fieldset.querySelector('legend');
          radioWrappers.forEach((radioWrapper) => {
            wrapperDiv.appendChild(radioWrapper);
          });
          fieldset.innerHTML = '';
          fieldset.appendChild(legend);
          fieldset.appendChild(wrapperDiv);
        }
      });

      const submitButton = form.querySelector('button[type="submit"]') || form.querySelector('.submit-wrapper button');
      if (submitButton) {
        submitButton.classList.add('cmp-linkcalltoaction', 'a-taggable', 'exclude-from-cta-events');
        const updateSubmitAnalyticsLabel = () => {
          const line = resolveServiceLine(form);
          submitButton.setAttribute('analytics', line ? `Lead Form Submit - ${line} Entry Point` : 'Lead Form Submit');
        };
        updateSubmitAnalyticsLabel();
        form.addEventListener('change', (event) => {
          if (event.target.matches('[name="serviceType1"]')) updateSubmitAnalyticsLabel();
        });
      }

      form.addEventListener('focusin', () => {
        sendDigitalDataEvent({
          event: 'formStart',
          eventName: 'formStart',
          formName: getFormName(form),
          ...buildLeadFormFields(form),
        });
      }, { once: true });

      if (String(cfg['popup-form'] || '').trim().toLowerCase() === 'yes') {
        const { default: initPopupForm } = await import('./popup.js');
        initPopupForm(form, cfg, formDef);
      }
    }
    // create a label for required fields
    const submitButton = form.querySelector('button[type="submit"]');
    if (submitButton) {
      const label = document.createElement('div');
      label.classList.add('required-fields-label');
      label.innerHTML = '<span class="required-indicator">*</span>Indicated required field';
      const isHeroBannerForm = form.closest('.section.hero-banner-container');

      if (isHeroBannerForm) {
        // Insert before button for bigger form
        submitButton.insertAdjacentElement('beforebegin', label);
      } else {
        // Insert after button for smaller form
        submitButton.insertAdjacentElement('afterend', label);
      }
    }
  }
}
