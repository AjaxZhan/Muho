import { tr } from '../../i18n';
import React, { useMemo } from 'react';

export const HTML_SANDBOX = 'allow-scripts allow-forms allow-popups allow-downloads allow-modals';

const SANDBOX_COMPAT_SHIM = `<script>(function(){try{window.localStorage&&window.localStorage.getItem('__muho_probe');}catch(_){var m=function(){var s=Object.create(null);return{getItem:function(k){return Object.prototype.hasOwnProperty.call(s,k)?s[k]:null;},setItem:function(k,v){s[String(k)]=String(v);},removeItem:function(k){delete s[String(k)];},clear:function(){s=Object.create(null);},key:function(i){return Object.keys(s)[i]||null;},get length(){return Object.keys(s).length;}};};try{Object.defineProperty(window,'localStorage',{configurable:true,value:m()});}catch(__){}try{Object.defineProperty(window,'sessionStorage',{configurable:true,value:m()});}catch(__){}}try{var ps=history.pushState,rs=history.replaceState;history.pushState=function(){try{return ps.apply(history,arguments);}catch(_){}};history.replaceState=function(){try{return rs.apply(history,arguments);}catch(_){}};}catch(_){}})();</script>`;

/**
 * Injects a minimal fault-tolerant compatibility shim into sandboxed HTML (`srcDoc`, opaque origin)
 * so single-file interactive pages (e.g. Archify diagrams, Mermaid/ECharts reports) that touch
 * `localStorage`, `sessionStorage`, or `history.replaceState` without try/catch render cleanly
 * while strictly keeping the iframe isolated (no `allow-same-origin`).
 */
export function prepareSandboxedHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  if (/<head\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head\b[^>]*>/i, (match) => `${match}\n${SANDBOX_COMPAT_SHIM}`);
  }
  if (/<html\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${SANDBOX_COMPAT_SHIM}</head>`);
  }
  return `${SANDBOX_COMPAT_SHIM}\n${rawHtml}`;
}

interface HtmlPreviewViewerProps {
  html: string;
  title: string;
}

export const HtmlPreviewViewer: React.FC<HtmlPreviewViewerProps> = ({ html, title }) => {
  const preparedSrcDoc = useMemo(() => prepareSandboxedHtml(html), [html]);

  return (
    <div className="flex h-full w-full flex-col bg-white">
      <iframe
        title={tr('HTML 预览：{0}', title)}
        sandbox={HTML_SANDBOX}
        referrerPolicy="no-referrer"
        srcDoc={preparedSrcDoc}
        className="h-full w-full flex-1 border-0 bg-white"
      />
    </div>
  );
};

export default HtmlPreviewViewer;
