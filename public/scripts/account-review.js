(() => {
  const root = document.querySelector('[data-account-review-root]');
  if (!root) return;
  const checkboxes = [...root.querySelectorAll('[data-account-review-checkbox]')];
  const pageToggle = root.querySelector('[data-account-review-toggle-page]');
  const selectedCount = root.querySelector('[data-account-review-selected-count]');
  const pluralRules = new Intl.PluralRules(document.documentElement.lang || undefined);
  const updateSelectedCount = () => {
    if (!selectedCount) return;
    const count = checkboxes.filter(checkbox => checkbox.checked).length;
    const template =
      pluralRules.select(count) === 'one'
        ? selectedCount.dataset.selectedCountOne
        : selectedCount.dataset.selectedCountOther;
    selectedCount.textContent = (template ?? '').replace('{{count}}', String(count));
  };
  const setChecked = predicate => {
    checkboxes.forEach(checkbox => {
      checkbox.checked = predicate(checkbox);
    });
    if (pageToggle) {
      pageToggle.checked = checkboxes.length > 0 && checkboxes.every(checkbox => checkbox.checked);
    }
    updateSelectedCount();
  };
  root.querySelector('[data-account-review-select-all]')?.addEventListener('click', () => setChecked(() => true));
  root.querySelector('[data-account-review-select-unverified]')?.addEventListener('click', () => setChecked(checkbox => checkbox.dataset.emailVerified !== 'true'));
  root.querySelector('[data-account-review-clear]')?.addEventListener('click', () => setChecked(() => false));
  pageToggle?.addEventListener('change', () => setChecked(() => pageToggle.checked));
  checkboxes.forEach(checkbox => checkbox.addEventListener('change', () => {
    if (pageToggle) {
      pageToggle.checked = checkboxes.length > 0 && checkboxes.every(entry => entry.checked);
    }
    updateSelectedCount();
  }));
  updateSelectedCount();
})();
