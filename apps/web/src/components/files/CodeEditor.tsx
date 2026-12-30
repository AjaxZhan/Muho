import React, { useEffect, useMemo, useRef } from 'react';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from '@codemirror/search';
import {
  Compartment,
  EditorState,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  crosshairCursor,
  Decoration,
  type DecorationSet,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { detectIndentUnit, resolveEditorLanguage } from './codeEditorLanguages';

export interface CodeEditorCursor {
  line: number;
  col: number;
  selectionLength: number;
}

export interface CodeEditorProps {
  /** Stable key identifying the active document. Changing it resets undo history cleanly. */
  docKey: string;
  /** Controlled text content. */
  value: string;
  /** Filename for accurate language resolution (TSX/TOML/HTML/etc.). */
  filename?: string;
  /** Backend language hint fallback. */
  language?: string;
  /** Whether edits are allowed (false for external single-file preview or Demo mode). */
  editable: boolean;
  /** Soft line wrapping toggle. */
  softWrap: boolean;
  /** Optional 1-indexed line to spotlight & scroll into view (e.g. terminal Cmd+Click). */
  highlightLine?: number | null;
  /** Monotonic counter to re-trigger scroll-to-line on repeated clicks. */
  highlightNonce?: number;
  /** Optional monotonic counter to open the built-in Find/Replace panel on demand. */
  openSearchNonce?: number;
  /** Optional 1-indexed error line numbers (e.g. LaTeX diagnostics) to highlight subtly. */
  errorLines?: readonly number[];
  /** Optional callback invoked on Cmd/Ctrl+Click on a line (e.g. SyncTeX forward jump). */
  onModClickLine?: (line: number) => void;
  /** Fires on every user edit with the updated full document string. */
  onChange?: (nextValue: string) => void;
  /** Fires on Cmd+S / Ctrl+S inside the editor. */
  onSave?: () => void;
  /** Fires when cursor position or selection changes. */
  onCursorChange?: (cursor: CodeEditorCursor) => void;
  /** Fires when IME composition starts or ends (prevents auto-save mid-composition). */
  onComposingChange?: (composing: boolean) => void;
}

const setSpotlightLineEffect = StateEffect.define<number | null>();
const setErrorLinesEffect = StateEffect.define<readonly number[]>();

const spotlightLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setSpotlightLineEffect)) {
        const lineNum = eff.value;
        if (lineNum && lineNum >= 1 && lineNum <= tr.state.doc.lines) {
          const line = tr.state.doc.line(lineNum);
          next = Decoration.set([
            Decoration.line({ class: 'muho-cm-spotlight-line' }).range(line.from),
          ]);
        } else {
          next = Decoration.none;
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const errorLinesField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setErrorLinesEffect)) {
        const unique = Array.from(
          new Set(
            eff.value.filter(
              (n) => Number.isFinite(n) && n >= 1 && n <= tr.state.doc.lines,
            ),
          ),
        ).sort((a, b) => a - b);
        if (unique.length === 0) {
          next = Decoration.none;
        } else {
          next = Decoration.set(
            unique.map((n) =>
              Decoration.line({ class: 'muho-cm-error-line' }).range(
                tr.state.doc.line(n).from,
              ),
            ),
          );
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * Syntax HighlightStyle mapped directly to Muho's CSS variables (--hl-*)
 * so Porcelain, Paper, Obsidian, Espresso, and Nordic themes stay 100% unified.
 */
const muhoHighlightStyle = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: 'var(--hl-comment)', fontStyle: 'italic' },
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
      tags.modifier,
      tags.meta,
      tags.processingInstruction,
    ],
    color: 'var(--hl-keyword)',
  },
  {
    tag: [tags.string, tags.docString, tags.character, tags.regexp, tags.special(tags.string)],
    color: 'var(--hl-string)',
  },
  {
    tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom, tags.self],
    color: 'var(--hl-number)',
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.definition(tags.variableName),
      tags.labelName,
      tags.heading,
    ],
    color: 'var(--hl-title)',
  },
  { tag: tags.heading, fontWeight: '600' },
  {
    tag: [tags.attributeName, tags.propertyName, tags.tagName, tags.angleBracket],
    color: 'var(--hl-attr)',
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.macroName, tags.standard(tags.variableName)],
    color: 'var(--hl-built-in)',
  },
  { tag: tags.inserted, color: 'var(--hl-addition-fg)', backgroundColor: 'var(--hl-addition-bg)' },
  { tag: tags.deleted, color: 'var(--hl-deletion-fg)', backgroundColor: 'var(--hl-deletion-bg)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--hl-title)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--hl-string)' },
  { tag: [tags.punctuation, tags.separator, tags.bracket], color: 'var(--text-secondary)' },
  { tag: tags.operator, color: 'var(--text-secondary)' },
]);

/**
 * Native Muho CodeMirror theme: zero jarring chrome, smooth scrollbars,
 * crisp line numbers, and calm active-line focus.
 */
const muhoEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    width: '100%',
    backgroundColor: 'var(--bg-canvas)',
    color: 'var(--text-primary)',
    fontSize: '12.5px',
    fontFamily:
      'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'inherit',
    lineHeight: '1.65',
    paddingTop: '10px',
    paddingBottom: '48px',
    scrollBehavior: 'auto',
  },
  '.cm-content': {
    caretColor: 'var(--accent)',
    padding: '0 16px 0 8px',
    minHeight: '100%',
  },
  '.cm-line': {
    padding: '0 4px',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-canvas)',
    color: 'var(--text-muted)',
    borderRight: '1px solid transparent',
    paddingLeft: '8px',
    paddingRight: '4px',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '34px',
    padding: '0 10px 0 4px',
    fontSize: '11.5px',
    opacity: '0.68',
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--text-primary)',
    opacity: '1 !important',
    fontWeight: '500',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 55%, transparent)',
    borderRadius: '3px',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent)',
    borderLeftWidth: '1.75px',
  },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, ::selection':
    {
      backgroundColor: 'color-mix(in srgb, var(--accent) 18%, transparent)',
    },
  '.cm-selectionMatch': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 11%, transparent)',
    borderRadius: '2px',
  },
  '.cm-matchingBracket, .cm-nonmatchingBracket': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 14%, transparent)',
    outline: '1px solid color-mix(in srgb, var(--accent) 28%, transparent)',
    borderRadius: '2px',
  },
  '.cm-searchMatch': {
    backgroundColor: 'rgba(245, 158, 11, 0.24)',
    borderRadius: '2px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'rgba(245, 158, 11, 0.45)',
    outline: '1px solid rgba(245, 158, 11, 0.75)',
  },
  '.cm-panels': {
    backgroundColor: 'var(--bg-surface)',
    color: 'var(--text-primary)',
    borderColor: 'var(--border-hairline)',
    zIndex: '4',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid var(--border-hairline)',
  },
});

export const CodeEditor: React.FC<CodeEditorProps> = ({
  docKey,
  value,
  filename,
  language,
  editable,
  softWrap,
  highlightLine = null,
  highlightNonce = 0,
  openSearchNonce = 0,
  errorLines,
  onModClickLine,
  onChange,
  onSave,
  onCursorChange,
  onComposingChange,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorChangeRef = useRef(onCursorChange);
  const onComposingChangeRef = useRef(onComposingChange);
  const onModClickLineRef = useRef(onModClickLine);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorChangeRef.current = onCursorChange;
  onComposingChangeRef.current = onComposingChange;
  onModClickLineRef.current = onModClickLine;

  const compartmentsRef = useRef<{
    language: Compartment;
    wrap: Compartment;
    editable: Compartment;
    indent: Compartment;
  } | null>(null);
  if (!compartmentsRef.current) {
    compartmentsRef.current = {
      language: new Compartment(),
      wrap: new Compartment(),
      editable: new Compartment(),
      indent: new Compartment(),
    };
  }

  const resolvedLang = useMemo(
    () => resolveEditorLanguage(filename, language),
    [filename, language],
  );
  const detectedIndent = useMemo(() => detectIndentUnit(value), [docKey]);

  const buildEditableExtensions = (isEditable: boolean): Extension => [
    EditorView.editable.of(isEditable),
    EditorState.readOnly.of(!isEditable),
    ...(isEditable ? [highlightActiveLine(), highlightActiveLineGutter()] : []),
  ];

  // Mount / recreate EditorState whenever docKey changes (resets undo history per file)
  useEffect(() => {
    const host = hostRef.current;
    const comps = compartmentsRef.current;
    if (!host || !comps || typeof window === 'undefined') return;

    lastEmittedRef.current = value;

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const nextDoc = update.state.doc.toString();
        lastEmittedRef.current = nextDoc;
        onChangeRef.current?.(nextDoc);
      }
      if (update.selectionSet || update.docChanged) {
        const head = update.state.selection.main.head;
        const line = update.state.doc.lineAt(head);
        const sel = update.state.selection.main;
        onCursorChangeRef.current?.({
          line: line.number,
          col: head - line.from + 1,
          selectionLength: Math.abs(sel.to - sel.from),
        });
      }
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        rectangularSelection(),
        crosshairCursor(),
        highlightSelectionMatches({ minSelectionLength: 2, maxMatches: 80 }),
        search({ top: true }),
        syntaxHighlighting(muhoHighlightStyle, { fallback: true }),
        muhoEditorTheme,
        spotlightLineField,
        errorLinesField,
        comps.language.of(resolvedLang.extension),
        comps.wrap.of(softWrap ? EditorView.lineWrapping : []),
        comps.editable.of(buildEditableExtensions(editable)),
        comps.indent.of(indentUnit.of(detectedIndent)),
        keymap.of([
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        updateListener,
        EditorView.domEventHandlers({
          keydown: (event) => {
            if (!onSaveRef.current || event.isComposing) return false;
            const mod = event.metaKey || event.ctrlKey;
            if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) {
                onSaveRef.current();
              }
              return true;
            }
            return false;
          },
          compositionstart: () => {
            onComposingChangeRef.current?.(true);
            return false;
          },
          compositionend: () => {
            onComposingChangeRef.current?.(false);
            return false;
          },
          mousedown: (event, view) => {
            if (!onModClickLineRef.current) return false;
            if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos === null) return false;
            const lineNum = view.state.doc.lineAt(pos).number;
            event.preventDefault();
            onModClickLineRef.current(lineNum);
            return true;
          },
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: host,
    });
    viewRef.current = view;

    onCursorChangeRef.current?.({ line: 1, col: 1, selectionLength: 0 });

    return () => {
      view.destroy();
      if (viewRef.current === view) {
        viewRef.current = null;
      }
    };
    // Intentionally recreate EditorView only when docKey changes;
    // value/language/softWrap/editable sync dynamically via compartments below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  // Sync external value resets (Discard / Reload from disk / background SWR update when clean)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (value === lastEmittedRef.current) return;
    const currentDoc = view.state.doc.toString();
    if (value === currentDoc) {
      lastEmittedRef.current = value;
      return;
    }
    lastEmittedRef.current = value;
    const prevHead = Math.min(view.state.selection.main.head, value.length);
    view.dispatch({
      changes: { from: 0, to: currentDoc.length, insert: value },
      selection: { anchor: prevHead },
    });
  }, [value, docKey]);

  // Reconfigure language without remounting
  useEffect(() => {
    const view = viewRef.current;
    const comps = compartmentsRef.current;
    if (!view || !comps) return;
    view.dispatch({
      effects: comps.language.reconfigure(resolvedLang.extension),
    });
  }, [resolvedLang]);

  // Reconfigure softWrap without remounting
  useEffect(() => {
    const view = viewRef.current;
    const comps = compartmentsRef.current;
    if (!view || !comps) return;
    view.dispatch({
      effects: comps.wrap.reconfigure(softWrap ? EditorView.lineWrapping : []),
    });
  }, [softWrap]);

  // Reconfigure editable state without remounting
  useEffect(() => {
    const view = viewRef.current;
    const comps = compartmentsRef.current;
    if (!view || !comps) return;
    view.dispatch({
      effects: comps.editable.reconfigure(buildEditableExtensions(editable)),
    });
  }, [editable]);

  // Reconfigure indent unit
  useEffect(() => {
    const view = viewRef.current;
    const comps = compartmentsRef.current;
    if (!view || !comps) return;
    view.dispatch({
      effects: comps.indent.reconfigure(indentUnit.of(detectedIndent)),
    });
  }, [detectedIndent]);

  // Scroll & spotlight target line (e.g. from terminal Cmd+Click `:line`)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!highlightLine || highlightLine <= 0) {
      view.dispatch({ effects: setSpotlightLineEffect.of(null) });
      return;
    }
    const clamped = Math.min(highlightLine, view.state.doc.lines);
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from },
      effects: [
        setSpotlightLineEffect.of(clamped),
        EditorView.scrollIntoView(line.from, { y: 'center' }),
      ],
    });
  }, [highlightLine, highlightNonce, docKey]);

  // Open CodeMirror's built-in Find/Replace panel when requested by parent toolbar
  useEffect(() => {
    if (!openSearchNonce || openSearchNonce <= 0) return;
    const view = viewRef.current;
    if (!view) return;
    openSearchPanel(view);
  }, [openSearchNonce]);

  // Sync optional diagnostic error lines
  const errorLinesKey = errorLines && errorLines.length > 0 ? errorLines.join(',') : '';
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setErrorLinesEffect.of(errorLines ?? []),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errorLinesKey, docKey]);

  return (
    <div
      ref={hostRef}
      data-testid="muho-code-editor"
      data-language={resolvedLang.id}
      data-editable={editable ? 'true' : 'false'}
      className="muho-hljs muho-cm-host h-full w-full overflow-hidden bg-canvas"
    />
  );
};
