import type { Route } from '../types';

export const GITHUB_REPO_URL = 'https://github.com/AjaxZhan/muho';
export const GITHUB_RELEASES_URL = 'https://github.com/AjaxZhan/muho/releases/latest';
export const GITHUB_ISSUES_URL = 'https://github.com/AjaxZhan/muho/issues';
export const GITHUB_CONTRIBUTING_URL = 'https://github.com/AjaxZhan/muho/blob/main/AGENTS.md';
export const GITHUB_SECURITY_URL = 'https://github.com/AjaxZhan/muho/blob/main/docs/architecture/06-web-api-and-security.md';
export const GITHUB_LICENSE_URL = 'https://github.com/AjaxZhan/muho/blob/main/LICENSE';

export function getSiteBase(): string {
  const raw = import.meta.env.BASE_URL || '/';
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

export function assetUrl(filename: string): string {
  const clean = filename.replace(/^\/+/, '');
  return `${getSiteBase()}assets/${clean}`;
}

export function stripBasePath(pathname: string): string {
  const base = getSiteBase();
  const baseNoTrailing = base.length > 1 ? base.slice(0, -1) : '';
  if (baseNoTrailing && (pathname === baseNoTrailing || pathname.startsWith(`${baseNoTrailing}/`))) {
    const rest = pathname.slice(baseNoTrailing.length);
    return rest.length > 0 ? rest : '/';
  }
  return pathname.length > 0 ? pathname : '/';
}

export function buildHref(route: Route): string {
  const base = getSiteBase();
  const hashSuffix = route.hash ? `#${route.hash.replace(/^#/, '')}` : '';
  switch (route.kind) {
    case 'home':
      return `${base}${hashSuffix}`;
    case 'docs':
      return `${base}docs/${encodeURIComponent(route.slug)}${hashSuffix}`;
    case 'changelog':
      return `${base}changelog${hashSuffix}`;
  }
}

export function parseRouteFromLocation(loc: Pick<Location, 'pathname' | 'hash'>): Route {
  const rawPath = stripBasePath(loc.pathname);
  const cleanPath = rawPath.replace(/\/+$/, '') || '/';
  const rawHash = loc.hash ? loc.hash.replace(/^#/, '') : '';

  // Support hash-based deep links like #/docs/quickstart gracefully
  if (rawHash.startsWith('/')) {
    const [hashPath, innerHash] = rawHash.split('#');
    return parsePathAndHash(hashPath || '/', innerHash);
  }

  return parsePathAndHash(cleanPath, rawHash || undefined);
}

function parsePathAndHash(cleanPath: string, hash?: string): Route {
  if (cleanPath === '/changelog') {
    return { kind: 'changelog', hash };
  }
  if (cleanPath === '/docs') {
    return { kind: 'docs', slug: 'introduction', hash };
  }
  if (cleanPath.startsWith('/docs/')) {
    const slugSegment = cleanPath.slice('/docs/'.length).split('/')[0] ?? 'introduction';
    let slug = 'introduction';
    try {
      slug = decodeURIComponent(slugSegment).replace(/\.md$/i, '') || 'introduction';
    } catch {
      slug = slugSegment.replace(/\.md$/i, '') || 'introduction';
    }
    return { kind: 'docs', slug, hash };
  }
  return { kind: 'home', hash };
}

export function navigateTo(route: Route, replace = false): void {
  const nextUrl = buildHref(route);
  if (replace) {
    window.history.replaceState(null, '', nextUrl);
  } else {
    window.history.pushState(null, '', nextUrl);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
}
