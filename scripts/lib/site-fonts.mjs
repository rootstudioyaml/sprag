/** The two font stylesheets every site page loads, and the head lines that load them without holding the first paint. */
export const FONT_STYLESHEETS = [
  'https://fonts.googleapis.com/css2?family=Geist:wght@300..700&family=Geist+Mono:wght@400;500&family=JetBrains+Mono:wght@400;500;700&display=swap',
  'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css',
];

export const TOKENS_LINK = '<link rel="stylesheet" href="/assets/tokens.css" />';

/** site/assets/fonts.css imports the two above, so one link applies both at once. */
const FONTS_CSS = '/assets/fonts.css';

/** Goes on the line after TOKENS_LINK in every page's head. */
export function fontBlock() {
  return [
    // Fetched ahead, so they are already on the way when fonts.css asks for them.
    ...FONT_STYLESHEETS.map((href) => `<link rel="preload" as="style" href="${href}" />`),
    // A print stylesheet is fetched without blocking the paint, and onload switches it to the screen.
    // onerror does the same: when one of the two imports cannot be fetched, the other still applies.
    `<link rel="stylesheet" href="${FONTS_CSS}" media="print" onload="this.media='all'" onerror="this.media='all'" />`,
    `<noscript><link rel="stylesheet" href="${FONTS_CSS}" /></noscript>`,
  ].join('\n');
}
