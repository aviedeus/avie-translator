import React, { useEffect, useRef, useState } from 'react';
import { Loader2, CornerDownLeft, Copy, Check, X, Sparkles } from 'lucide-react';
import {
  REVERSE_TARGET_OPTIONS,
  type ConfigObject,
  type ReverseMode,
  type ReverseTargetLang,
  type ReverseTranslateResponse,
} from '../../shared/protocol';

const MODE_OPTIONS: { id: ReverseMode; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'search', label: 'Search' },
  { id: 'hashtag', label: '#Tag' },
];

export const QuickComposer: React.FC = () => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState('');
  const [targetLang, setTargetLang] = useState<ReverseTargetLang>('auto');
  const [mode, setMode] = useState<ReverseMode>('chat');
  const [bilingual, setBilingual] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ReverseTranslateResponse | null>(null);
  const [selectedText, setSelectedText] = useState('');
  const [error, setError] = useState('');
  const [copiedFlash, setCopiedFlash] = useState(false);
  const [config, setConfig] = useState<ConfigObject | null>(null);

  useEffect(() => {
    window.livesub
      .getConfig()
      .then((cfg) => {
        setConfig(cfg);
        if (cfg.reverse_target_lang) setTargetLang(cfg.reverse_target_lang);
      })
      .catch(() => {});

    const unsubCfg = window.livesub.onConfigUpdated((cfg) => {
      setConfig(cfg);
    });
    const unsubOpened = window.livesub.onComposerOpened?.(() => {
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
    });

    window.setTimeout(() => inputRef.current?.focus(), 30);

    return () => {
      unsubCfg();
      unsubOpened?.();
    };
  }, []);

  // Auto-detect #hashtag mode when user types '#'
  useEffect(() => {
    if (text.trim().startsWith('#') && mode !== 'hashtag') {
      setMode('hashtag');
    }
  }, [text]);

  // Debounced (300ms) reverse translation
  useEffect(() => {
    const trimmed = text.trim();
    if (!trimmed) {
      setResult(null);
      setSelectedText('');
      setError('');
      setLoading(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const res = await window.livesub.translateReverse({
          text: trimmed,
          source_lang: 'vi',
          target_lang: targetLang,
          mode,
          bilingual,
          include_variants: true,
          page_context: null,
        });
        if (!cancelled) {
          setResult(res);
          setSelectedText(res.primary);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Lỗi kết nối backend');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text, targetLang, mode, bilingual]);

  const getOutputText = (forceBilingual: boolean, overridePrimary?: string): string => {
    const pri = overridePrimary ?? selectedText ?? result?.primary ?? '';
    if (!pri) return '';
    if (forceBilingual || bilingual) {
      return `${text.trim()}\n${pri}`;
    }
    return pri;
  };

  const handlePaste = async (forceBilingual: boolean, overridePrimary?: string) => {
    const out = getOutputText(forceBilingual, overridePrimary);
    if (!out) return;
    await window.livesub.pasteFromComposer(out);
  };

  const handleCopyOnly = async () => {
    const out = getOutputText(bilingual);
    if (!out) return;
    await window.livesub.writeClipboard(out);
    setCopiedFlash(true);
    window.setTimeout(() => setCopiedFlash(false), 1200);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      void window.livesub.closeComposer();
      return;
    }

    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handlePaste(e.shiftKey);
      return;
    }

    // Ctrl+C when nothing selected inside input -> copy translated result without closing/pasting
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const inp = inputRef.current;
      const hasSelection = inp && inp.selectionStart !== null && inp.selectionEnd !== null && inp.selectionStart !== inp.selectionEnd;
      if (!hasSelection && selectedText) {
        e.preventDefault();
        void handleCopyOnly();
      }
    }
  };

  return (
    <div
      className="w-screen h-screen bg-transparent p-2 flex items-start justify-center select-none"
      onKeyDown={handleKeyDown}
    >
      <div className="w-full rounded-2xl bg-[#0e131d]/96 border border-obsidian-600/90 shadow-[0_24px_60px_rgba(0,0,0,0.68)] backdrop-blur-xl overflow-hidden flex flex-col">
        {/* Top bar */}
        <div className="px-4 py-3 flex items-center gap-3 border-b border-obsidian-750">
          <Sparkles className="w-4 h-4 text-jade-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Nhập tiếng Việt để dịch ngược (chat, tìm kiếm, #hashtag)..."
            className="flex-1 bg-transparent text-[15px] text-white placeholder:text-slate-500 outline-none select-text"
          />
          {loading && <Loader2 className="w-4 h-4 text-jade-400 animate-spin shrink-0" />}
          <button
            type="button"
            onClick={() => void window.livesub.closeComposer()}
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-obsidian-750 transition-colors"
            title="Đóng (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Compact Controls Row */}
        <div className="px-4 py-2 bg-[#0b0f17]/90 border-b border-obsidian-800 flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-2">
            <select
              value={targetLang}
              onChange={(e) => setTargetLang(e.target.value as ReverseTargetLang)}
              className="bg-obsidian-800 border border-obsidian-700 rounded-md px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-jade-500"
            >
              {REVERSE_TARGET_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.short} — {opt.label}
                </option>
              ))}
            </select>

            <div className="flex items-center bg-obsidian-800 border border-obsidian-700 rounded-md p-0.5">
              {MODE_OPTIONS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                    mode === m.id
                      ? 'bg-jade-500/20 text-jade-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setBilingual((v) => !v)}
              className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                bilingual
                  ? 'bg-jade-500/20 border-jade-500/60 text-jade-300'
                  : 'bg-obsidian-800 border-obsidian-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              Song ngữ
            </button>
          </div>

          <div className="flex items-center gap-2 text-slate-500 font-mono text-[10px]">
            <span>{result?.model_used || config?.reverse_model || 'qwen3-8b-abliterated'}</span>
            {result && <span className="text-jade-400 tabular">{result.latency_ms}ms</span>}
          </div>
        </div>

        {/* Result & Variant Chips */}
        <div className="px-4 py-3 min-h-[112px] flex flex-col justify-between gap-2.5">
          {error ? (
            <div className="text-xs text-red-400 py-2">{error}</div>
          ) : !result ? (
            <div className="text-xs text-slate-500 py-3">
              Gõ tiếng Việt — tự động dịch bằng ngôn ngữ bản địa / slang không kiểm duyệt.
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[16px] font-semibold text-white leading-snug break-words select-text">
                    {selectedText || result.primary}
                  </div>
                  {bilingual && (
                    <div className="text-xs text-slate-400 mt-0.5 truncate">{text.trim()}</div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyOnly()}
                  className="px-2.5 py-1.5 rounded-lg bg-obsidian-800 border border-obsidian-700 text-xs text-slate-200 hover:border-jade-500/60 flex items-center gap-1.5 shrink-0"
                  title="Copy (Ctrl+C)"
                >
                  {copiedFlash ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-jade-400" />
                      <span>Đã copy</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>

              {result.variants && result.variants.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {result.variants.slice(0, 3).map((v, idx) => {
                    const active = (selectedText || result.primary) === v.text;
                    return (
                      <button
                        key={`${v.text}-${idx}`}
                        type="button"
                        onClick={() => setSelectedText(v.text)}
                        onDoubleClick={() => void handlePaste(false, v.text)}
                        className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                          active
                            ? 'bg-jade-500/18 border-jade-400/70 text-jade-200'
                            : 'bg-obsidian-800/90 border-obsidian-700 text-slate-200 hover:border-obsidian-500'
                        }`}
                        title="Click chọn · Double-click dán ngay"
                      >
                        <div className="text-xs font-semibold leading-tight">{v.text}</div>
                        {v.note && <div className="text-[10px] text-slate-400 mt-0.5">{v.note}</div>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Footer Hints */}
          <div className="flex items-center justify-between pt-2 border-t border-obsidian-800 text-[10.5px] text-slate-500">
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1">
                <CornerDownLeft className="w-3 h-3 text-jade-400" />
                <strong className="text-slate-300">Enter</strong> dán ngay
              </span>
              <span>
                <strong className="text-slate-300">Shift+Enter</strong> dán song ngữ
              </span>
              <span>
                <strong className="text-slate-300">Ctrl+C</strong> chỉ copy
              </span>
            </div>
            <span>
              <strong className="text-slate-300">Esc</strong> ẩn · <strong className="text-slate-400">Alt+Space</strong>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
