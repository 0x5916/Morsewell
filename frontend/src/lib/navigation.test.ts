import { describe, expect, it } from 'vitest';
import { navigationDestination } from './navigation';

describe('navigation destinations', () => {
  it.each(['/morse/learn', '/morse/practice', '/morse/progress'])(
    'keeps %s directly reachable on desktop and mobile',
    (route) => {
      expect(navigationDestination(route)).toBe(route);
      expect(navigationDestination(route, true)).toBe(route);
    }
  );
  it('maps guided lesson sessions under Learn on desktop and mobile', () => {
    expect(navigationDestination('/morse/learn/session')).toBe('/morse/learn');
    expect(navigationDestination('/morse/learn/session', true)).toBe('/morse/learn');
  });
  it('maps the Welcome root only on desktop', () => {
    expect(navigationDestination('/')).toBe('/');
    expect(navigationDestination('/', true)).toBeNull();
  });
  it.each([
    '/morse',
    '/more',
    '/settings',
    '/profile',
    '/login',
    '/register',
    '/about',
    '/privacy'
  ])('keeps secondary destination %s under More', (route) => {
    expect(navigationDestination(route)).toBeNull();
    expect(navigationDestination(route, true)).toBe('/more');
  });
  it.each(['/forum', '/forum/[id]'])('exposes %s directly on desktop', (route) => {
    expect(navigationDestination(route)).toBe('/forum');
    expect(navigationDestination(route, true)).toBe('/more');
  });
  it('does not invent a current destination for missing routes', () => {
    expect(navigationDestination(null)).toBeNull();
    expect(navigationDestination('/unknown')).toBeNull();
  });
});
