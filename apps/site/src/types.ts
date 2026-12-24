export type Theme = 'dark' | 'light';
export type Locale = 'en' | 'zh-CN';

export type Route =
  | { kind: 'home'; hash?: string }
  | { kind: 'docs'; slug: string; hash?: string }
  | { kind: 'changelog'; hash?: string };

export interface DocHeading {
  id: string;
  text: string;
  level: 2 | 3;
}

export interface DocPageMeta {
  slug: string;
  title: string;
  description: string;
  groupId: string;
  groupTitle: string;
}

export interface DocGroup {
  id: string;
  title: string;
  items: DocPageMeta[];
}

export interface DocDocument extends DocPageMeta {
  markdown: string;
  headings: DocHeading[];
  plainText: string;
  sourcePath: string;
  exists: boolean;
}
