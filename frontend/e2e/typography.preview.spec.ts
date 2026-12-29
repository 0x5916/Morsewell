import { expect, test } from '@playwright/test';

const LOCALES = ['en', 'de', 'ja', 'zh-Hans', 'zh-Hant'] as const;
const ROUTES = [
  '',
  '/about',
  '/privacy',
  '/morse',
  '/morse/learn',
  '/morse/practice',
  '/morse/progress',
  '/profile',
  '/forum',
  '/more',
  '/settings',
  '/login',
  '/register'
] as const;

for (const locale of LOCALES) {
  test(`computed typography uses shared stacks and semibold headings in ${locale}`, async ({
    page
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const route of ROUTES) {
      await page.goto(`/${locale}${route}`, { waitUntil: 'networkidle' });
      const audit = await page.evaluate(() => {
        const textElements = Array.from(document.querySelectorAll<HTMLElement>('body *')).filter(
          (element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.visibility !== 'hidden' &&
              style.display !== 'none' &&
              Array.from(element.childNodes).some(
                (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()
              )
            );
          }
        );
        const families = new Set(
          textElements.map((element) => getComputedStyle(element).fontFamily)
        );
        const badWeights: string[] = [];
        for (const element of textElements) {
          const style = getComputedStyle(element);
          if (!style.fontFamily.toLowerCase().includes('mono') && style.fontWeight === '700') {
            badWeights.push(`${element.tagName}:${element.textContent?.trim().slice(0, 24)}`);
          }
        }
        const headings = Array.from(
          document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')
        ).filter((heading) => heading.getBoundingClientRect().width > 0);
        const badHeadings: string[] = [];
        for (const heading of headings) {
          const style = getComputedStyle(heading);
          if (style.fontFamily.toLowerCase().includes('mono')) continue;
          if (style.fontWeight !== '600') {
            badHeadings.push(`${heading.tagName} weight ${style.fontWeight}`);
          }
          if (/^(ja|zh)/.test(document.documentElement.lang) && style.letterSpacing !== 'normal') {
            badHeadings.push(`${heading.tagName} tracking ${style.letterSpacing}`);
          }
        }
        return {
          families: Array.from(families),
          badWeights,
          badHeadings
        };
      });
      expect(audit.families.length, `${locale}${route} families`).toBeGreaterThan(0);
      for (const family of audit.families) {
        expect(
          family.endsWith('sans-serif') || family.endsWith('monospace'),
          `${locale}${route}: ${family}`
        ).toBe(true);
      }
      expect(audit.badWeights, `${locale}${route} non-mono 700 weights`).toEqual([]);
      expect(audit.badHeadings, `${locale}${route} heading typography`).toEqual([]);
    }
  });
}
