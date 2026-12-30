import type React from 'react';

export type PaperViewMode = 'terminal' | 'source' | 'split' | 'terminal-pdf' | 'pdf';

export type PaperCompileSource = 'local' | 'cloud';

export type PaperSidebarTab = 'files' | 'outline';

export type PdfFitMode = 'custom' | 'width' | 'page';

export interface PaperDiagnostic {
  file: string;
  line: number;
  message: string;
}

export interface PaperCompileResult {
  revision: string;
  source: PaperCompileSource;
  rootDoc: string;
  diagnostics: PaperDiagnostic[];
  success: boolean;
  log?: string;
}

export interface PaperPdfAsset {
  build: PaperCompileResult;
  bytes: ArrayBuffer;
}

export interface PaperFileLoadFailure {
  path: string;
  message: string;
}

export interface PaperSynctexResult {
  page: number;
  x: number;
  y: number;
  file: string;
  line: number;
}

export interface PaperApiErrorPayload {
  kind: string;
  message: string;
}

export interface PaperOutlineItem {
  id: string;
  level: number;
  kind: 'part' | 'chapter' | 'section' | 'subsection' | 'subsubsection' | 'paragraph';
  title: string;
  line: number;
  file: string;
}

export interface PaperIncludeItem {
  target: string;
  resolvedPath: string;
  line: number;
  command: 'input' | 'include' | 'subfile';
}

export interface PaperDraftBuffer {
  path: string;
  content: string;
  baseContent: string;
  baseMtimeMs: number;
  etag?: string;
  size: number;
  language?: string;
  /** Non-null when disk changed externally while user has unsaved edits or hit 409 on save. */
  externalConflict?: {
    diskMtimeMs?: number;
    diskSize?: number;
    diskContent?: string;
    message?: string;
  } | null;
}

export interface PaperPdfHighlight {
  page: number;
  /** PDF points from left edge. */
  x: number;
  /** PDF points from top edge. */
  y: number;
  nonce: number;
}

export interface PaperWorkspacePersistedState {
  mode: PaperViewMode;
  splitRatio: number;
  sidebarOpen: boolean;
  sidebarTab: PaperSidebarTab;
  activeFile: string | null;
  rootDoc?: string;
  compileSource: PaperCompileSource;
  softWrap: boolean;
  showBuildArtifacts: boolean;
  pdfZoom: number;
  pdfFitMode: PdfFitMode;
  pdfPage: number;
  pdfScrollTop: number;
}

export interface PaperWorkspaceProps {
  missionId: string;
  nodeId: string;
  generation: string;
  visible: boolean;
  rootDoc?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}
