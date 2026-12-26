/** Reads a color from theme.css, for things drawn in 3D. */
export const themeColor = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
