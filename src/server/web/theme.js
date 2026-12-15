export const themes = ['system', 'light', 'dark'];
export const themeNames = {system: 'Match my device', light: 'Light', dark: 'Dark'};
const key = 'envsync-theme';

/** The saved choice, or 'system' when there is none or it is not one of the three. */
export function savedTheme(storage) {
  const value = storage?.read(key);
  return themes.includes(value) ? value : 'system';
}

/** Shows a choice. 'system' removes the override, so the device's own setting decides. */
export function applyTheme(document, choice) {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
}

export function chooseTheme({document, storage}, choice) {
  storage?.write(key, choice);
  applyTheme(document, choice);
}
