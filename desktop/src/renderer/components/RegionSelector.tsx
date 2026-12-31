import React, { useEffect, useState } from 'react';
import { Copy, Check, Loader2, X } from 'lucide-react';
import type { QuickSnipResult } from '../../shared/ipc';

interface RegionSelectorProps {
  mode: 'roi' | 'snip';
}

interface DragRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const RegionSelector: React.FC<RegionSelectorProps> = ({ mode }) => {
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [rect, setRect] = useState<DragRect | null>(null);
  const [loading, setLoading] = useState(false);
  const [snipResult, setSnipResult] = useState<QuickSnipResult | null>(null);
  const [copied, setCopied] = useState(false);

  const cancel = () => {
    if (mode === 'roi') {
      void window.livesub.cancelRoi();
    } else {
      void window.livesub.closeQuickSnip();
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode]);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (snipResult || loading) return;
    if (e.button !== 0) return;
    setStartPt({ x: e.clientX, y: e.clientY });
    setRect({ x: e.clientX, y: e.clientY, w: 0, h: 0 });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!startPt || snipResult || loading) return;
    const x = Math.min(startPt.x, e.clientX);
    const y = Math.min(startPt.y, e.clientY);
    const w = Math.abs(e.clientX - startPt.x);
    const h = Math.abs(e.clientY - startPt.y);
    setRect({ x, y, w, h });
  };

  const handleMouseUp = async () => {
    if (!startPt || !rect) return;
    setStartPt(null);
    if (rect.w < 16 || rect.h < 16) {
      setRect(null);
      return;
    }

    const tuple: [number, number, number, number] = [
      Math.round(rect.x),
      Math.round(rect.y),
      Math.round(rect.w),
      Math.round(rect.h),
    ];

    if (mode === 'roi') {
      await window.livesub.confirmRoi(tuple);
      return;
    }

    setLoading(true);
    try {
      const res = await window.livesub.performQuickSnip(tuple);
      setSnipResult(res);
    } finally {
      setLoading(false);
    }
  };

  const combinedOriginal = snipResult?.response.blocks.map((b) => b.original).join('\n') || '';
  const combinedTranslated = snipResult?.response.blocks.map((b) => b.translated).join('\n') || '';

  const handleCopy = async () => {
    if (!combinedTranslated) return;
    await window.livesub.writeClipboard(combinedTranslated);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  // Keep result popover inside viewport
  const cardLeft = rect ? Math.min(window.innerWidth - 380, Math.max(16, rect.x)) : 24;
  const cardTop = rect
    ? rect.y + rect.h + 12 + 220 < window.innerHeight
      ? rect.y + rect.h + 12
      : Math.max(16, rect.y - 200)
    : 24;

  return (
    <div
      className="fixed inset-0 w-screen h-screen bg-[#070a0f]/45 select-none overflow-hidden"
      style={{ cursor: snipResult || loading ? 'default' : 'crosshair' }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={() => void handleMouseUp()}
    >
      {/* Top guidance pill */}
      {!snipResult && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 px-4 py-2 rounded-lg bg-[#0e131d]/95 border border-obsidian-700 text-slate-200 text-xs font-medium shadow-2xl flex items-center gap-3 pointer-events-none">
          <span className="w-2 h-2 rounded-full bg-jade-400" />
          <span>
            {mode === 'roi'
              ? 'Kéo chuột để khoanh vùng cần dịch (Telegram, Discord, Game hoặc khung sub)'
              : 'Kéo chuột để chụp & dịch nhanh vùng màn hình (Alt+Q)'}
          </span>
          <span className="text-slate-400 border-l border-obsidian-700 pl-3 font-mono text-[11px]">
            ESC hủy
          </span>
        </div>
      )}

      {/* Selection rectangle */}
      {rect && (
        <div
          style={{
            position: 'fixed',
            left: `${rect.x}px`,
            top: `${rect.y}px`,
            width: `${rect.w}px`,
            height: `${rect.h}px`,
          }}
          className="border-2 border-jade-400 bg-jade-500/10 rounded-sm pointer-events-none"
        >
          <div className="absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-[#0e131d]/95 border border-jade-400/50 text-[10px] font-mono tabular text-jade-400 whitespace-nowrap">
            {Math.round(rect.w)} × {Math.round(rect.h)}
          </div>
        </div>
      )}

      {/* Loading spinner */}
      {loading && rect && (
        <div
          style={{ left: `${cardLeft}px`, top: `${cardTop}px` }}
          className="fixed px-4 py-3 rounded-xl bg-[#10151f]/95 border border-obsidian-700 text-slate-200 text-xs flex items-center gap-2.5 shadow-2xl"
        >
          <Loader2 className="w-4 h-4 text-jade-400 animate-spin" />
          <span>Đang nhận diện & dịch vùng vừa chụp...</span>
        </div>
      )}

      {/* Instant Quick Snip Result Card */}
      {snipResult && (
        <div
          style={{ left: `${cardLeft}px`, top: `${cardTop}px` }}
          className="fixed w-[364px] rounded-xl bg-[#10151f]/96 border border-obsidian-600 shadow-2xl backdrop-blur-md overflow-hidden"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-obsidian-700 bg-[#0d111a]">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-jade-400" />
              <span className="text-xs font-semibold text-slate-100">Dịch nhanh</span>
              {snipResult.response.latency_ms.total > 0 && (
                <span className="font-mono text-[10px] tabular text-slate-400">
                  {snipResult.response.latency_ms.total}ms
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {combinedTranslated && (
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="p-1.5 rounded-md text-slate-300 hover:bg-obsidian-750 hover:text-white transition-colors"
                  title="Sao chép bản dịch"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-jade-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              )}
              <button
                type="button"
                onClick={cancel}
                className="p-1.5 rounded-md text-slate-400 hover:bg-obsidian-750 hover:text-white transition-colors"
                title="Đóng (ESC)"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="p-3.5 space-y-2.5 max-h-[280px] overflow-y-auto">
            {snipResult.error ? (
              <div className="text-xs text-red-400">
                Không thể kết nối backend ({snipResult.error}). Kiểm tra lại engine local.
              </div>
            ) : !combinedTranslated ? (
              <div className="text-xs text-slate-400">
                Không phát hiện văn bản trong vùng vừa chọn.
              </div>
            ) : (
              <>
                <div className="text-[14px] font-medium text-white leading-relaxed whitespace-pre-wrap">
                  {combinedTranslated}
                </div>
                {combinedOriginal && (
                  <div className="text-[11.5px] text-slate-400 border-t border-obsidian-750 pt-2 leading-relaxed whitespace-pre-wrap">
                    {combinedOriginal}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
