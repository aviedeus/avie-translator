import React, { useEffect, useRef, useState } from 'react';
import type {
  ConfigObject,
  MotionVideoRectPayload,
  SubtitleAudioPayload,
  SubtitleVideoOcrPayload,
} from '../../shared/protocol';
import type { OverlayState } from '../../shared/ipc';

interface CustomSubBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fontScale: number;
}

const EXT_SUBBOX_KEY = 'livesub_ext_subbox_v1';

function loadSavedBox(): CustomSubBox | null {
  try {
    const raw = window.localStorage.getItem(EXT_SUBBOX_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<CustomSubBox>;
    if (
      typeof p.x === 'number' &&
      typeof p.y === 'number' &&
      typeof p.w === 'number' &&
      typeof p.h === 'number'
    ) {
      return {
        x: Math.max(8, Math.min(window.innerWidth - 180, p.x)),
        y: Math.max(36, Math.min(window.innerHeight - 60, p.y)),
        w: Math.max(200, Math.min(window.innerWidth - 16, p.w)),
        h: Math.max(52, Math.min(window.innerHeight - 48, p.h)),
        fontScale: Math.max(0.65, Math.min(2.2, Number(p.fontScale) || 1)),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function persistBox(box: CustomSubBox | null): void {
  try {
    if (box) {
      window.localStorage.setItem(EXT_SUBBOX_KEY, JSON.stringify(box));
    } else {
      window.localStorage.removeItem(EXT_SUBBOX_KEY);
    }
  } catch {
    // ignore
  }
}

export const ExternalOverlay: React.FC = () => {
  const [config, setConfig] = useState<ConfigObject | null>(null);
  const [overlayState, setOverlayState] = useState<OverlayState>({
    visible: true,
    locked: true,
    externalActive: true,
  });
  const [ocrData, setOcrData] = useState<SubtitleVideoOcrPayload | null>(null);
  const [audioSub, setAudioSub] = useState<SubtitleAudioPayload | null>(null);
  const [audioUpdatedAt, setAudioUpdatedAt] = useState<number>(0);
  const [motionRect, setMotionRect] = useState<MotionVideoRectPayload['rect']>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const [hintDismissed, setHintDismissed] = useState(false);

  const [customBox, setCustomBox] = useState<CustomSubBox | null>(() => loadSavedBox());
  const [interactMode, setInteractMode] = useState<'none' | 'drag' | 'resize'>('none');
  const [boxHovered, setBoxHovered] = useState(false);

  const dragOriginRef = useRef({ mx: 0, my: 0, x: 0, y: 0, w: 0, h: 0 });
  const interactiveCountRef = useRef(0);
  const customBoxRef = useRef<CustomSubBox | null>(customBox);
  customBoxRef.current = customBox;

  const setInteractiveHover = (active: boolean) => {
    if (active) {
      interactiveCountRef.current += 1;
      void window.livesub.setOverlayInteractive(true);
    } else {
      interactiveCountRef.current = Math.max(0, interactiveCountRef.current - 1);
      if (interactiveCountRef.current === 0 && interactMode === 'none') {
        void window.livesub.setOverlayInteractive(false);
      }
    }
  };

  useEffect(() => {
    window.livesub.getConfig().then(setConfig).catch(() => {});
    window.livesub.getOverlayState().then(setOverlayState).catch(() => {});

    const unsubCfg = window.livesub.onConfigUpdated(setConfig);
    const unsubOverlay = window.livesub.onOverlayState(setOverlayState);
    const unsubWs = window.livesub.onWsEvent((evt) => {
      if (evt.type === 'subtitle_video_ocr') {
        setOcrData(evt.payload);
      } else if (evt.type === 'subtitle_audio') {
        setAudioSub(evt.payload);
        setAudioUpdatedAt(Date.now());
      } else if (evt.type === 'motion_video_rect') {
        setMotionRect(evt.payload.rect);
      }
    });

    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => {
      unsubCfg();
      unsubOverlay();
      unsubWs();
      window.clearInterval(timer);
      void window.livesub.setOverlayInteractive(false);
    };
  }, []);

  useEffect(() => {
    if (interactMode === 'none') return;

    const onMove = (e: PointerEvent) => {
      const cur = customBoxRef.current;
      if (!cur) return;
      const dx = e.clientX - dragOriginRef.current.mx;
      const dy = e.clientY - dragOriginRef.current.my;
      if (interactMode === 'drag') {
        const nx = Math.max(8, Math.min(window.innerWidth - cur.w - 8, Math.round(dragOriginRef.current.x + dx)));
        const ny = Math.max(36, Math.min(window.innerHeight - cur.h - 8, Math.round(dragOriginRef.current.y + dy)));
        setCustomBox({ ...cur, x: nx, y: ny });
      } else if (interactMode === 'resize') {
        const nw = Math.max(200, Math.min(window.innerWidth - cur.x - 8, Math.round(dragOriginRef.current.w + dx)));
        const nh = Math.max(52, Math.min(window.innerHeight - cur.y - 8, Math.round(dragOriginRef.current.h + dy)));
        setCustomBox({ ...cur, w: nw, h: nh });
      }
    };

    const onUp = () => {
      setInteractMode('none');
      if (customBoxRef.current) persistBox(customBoxRef.current);
      if (interactiveCountRef.current <= 0) {
        void window.livesub.setOverlayInteractive(false);
      }
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
    };
  }, [interactMode]);

  const startDetachDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const initW = Math.max(280, Math.min(window.innerWidth - 24, Math.round(r.width + 64)));
    const initH = Math.max(72, Math.min(300, Math.round(r.height + 28)));
    const initX = Math.max(8, Math.min(window.innerWidth - initW - 8, Math.round(r.left - 32)));
    const initY = Math.max(36, Math.min(window.innerHeight - initH - 8, Math.round(r.top - 12)));
    const next: CustomSubBox = { x: initX, y: initY, w: initW, h: initH, fontScale: 1 };
    setCustomBox(next);
    persistBox(next);
    dragOriginRef.current = { mx: e.clientX, my: e.clientY, x: initX, y: initY, w: initW, h: initH };
    setInteractMode('drag');
    void window.livesub.setOverlayInteractive(true);
  };

  const startCustomDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !customBox) return;
    e.preventDefault();
    e.stopPropagation();
    dragOriginRef.current = {
      mx: e.clientX,
      my: e.clientY,
      x: customBox.x,
      y: customBox.y,
      w: customBox.w,
      h: customBox.h,
    };
    setInteractMode('drag');
    void window.livesub.setOverlayInteractive(true);
  };

  const startCustomResize = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !customBox) return;
    e.preventDefault();
    e.stopPropagation();
    dragOriginRef.current = {
      mx: e.clientX,
      my: e.clientY,
      x: customBox.x,
      y: customBox.y,
      w: customBox.w,
      h: customBox.h,
    };
    setInteractMode('resize');
    void window.livesub.setOverlayInteractive(true);
  };

  const adjustFontScale = (delta: number) => {
    if (!customBox) return;
    const next: CustomSubBox = {
      ...customBox,
      fontScale: Math.max(0.65, Math.min(2.2, Number((customBox.fontScale + delta).toFixed(2)))),
    };
    setCustomBox(next);
    persistBox(next);
  };

  const resetToInPlace = () => {
    setCustomBox(null);
    persistBox(null);
    setBoxHovered(false);
    interactiveCountRef.current = 0;
    void window.livesub.setOverlayInteractive(false);
  };

  const enabled = config?.autopilot_enabled ?? true;
  const bilingual = config?.bilingual_overlay ?? false;
  const isRoiMode = Boolean(ocrData?.is_roi || config?.manual_roi !== null);
  const hasOcrBlocks = Boolean(ocrData && ocrData.blocks.length > 0);
  const activeRect = config?.manual_roi ?? motionRect ?? null;
  const audioFresh = Boolean(audioSub && audioSub.translated && now - audioUpdatedAt < 8000);
  const showGuidanceHint =
    enabled &&
    !hintDismissed &&
    !config?.manual_roi &&
    !motionRect &&
    !hasOcrBlocks &&
    !audioFresh;

  // Position audio subtitle pill bottom-center inside motion_video_rect (or manual ROI / viewport)
  const audioBoxStyle: React.CSSProperties = activeRect
    ? {
        position: 'fixed',
        left: `${activeRect[0] + activeRect[2] * 0.06}px`,
        top: `${activeRect[1]}px`,
        width: `${activeRect[2] * 0.88}px`,
        height: `${activeRect[3]}px`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-end',
        paddingBottom: `${Math.max(18, activeRect[3] * 0.07)}px`,
        pointerEvents: 'none',
      }
    : {
        position: 'fixed',
        left: '8vw',
        right: '8vw',
        bottom: '7vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-end',
        pointerEvents: 'none',
      };

  const audioFontSize = activeRect
    ? Math.max(15, Math.min(30, activeRect[3] * 0.044))
    : 22;

  const customFontSize = customBox
    ? Math.max(13, Math.min(36, (customBox.h * 0.22 + customBox.w * 0.014) * customBox.fontScale))
    : 18;

  const hasVisibleSub = hasOcrBlocks || audioFresh;

  return (
    <div className="fixed inset-0 w-screen h-screen bg-transparent overflow-hidden pointer-events-none select-none">
      {/* Subtle ROI / video region guide when unlocked via Alt+L OR when manual ROI is set while unlocked */}
      {!overlayState.locked && activeRect && (
        <div
          style={{
            position: 'fixed',
            left: `${activeRect[0]}px`,
            top: `${activeRect[1]}px`,
            width: `${activeRect[2]}px`,
            height: `${activeRect[3]}px`,
          }}
          className="border border-dashed border-jade-400/70 rounded-md bg-jade-500/5"
        />
      )}

      {/* Helpful guidance pill when External Overlay is ON with no ROI & no video motion yet */}
      {showGuidanceHint && (
        <div
          onMouseEnter={() => setInteractiveHover(true)}
          onMouseLeave={() => setInteractiveHover(false)}
          className="fixed top-4 left-1/2 -translate-x-1/2 pointer-events-auto px-3.5 py-2 rounded-xl bg-[#0b1019]/92 border border-jade-400/45 text-slate-200 text-xs backdrop-blur-md shadow-2xl flex items-center gap-2.5"
        >
          <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
          <span>
            Đang tìm video chuyển động · Để dịch app tĩnh (Telegram, Discord, Game):
          </span>
          <button
            type="button"
            onClick={() => {
              interactiveCountRef.current = 0;
              void window.livesub.setOverlayInteractive(false);
              void window.livesub.openRoiSelector();
            }}
            className="px-2.5 py-1 rounded-md bg-jade-500/20 border border-jade-400/60 text-jade-300 font-semibold hover:bg-jade-500/30 transition-colors cursor-pointer"
          >
            Khoanh vùng ROI
          </button>
          <button
            type="button"
            onClick={() => {
              setHintDismissed(true);
              interactiveCountRef.current = 0;
              void window.livesub.setOverlayInteractive(false);
            }}
            className="px-1 text-slate-400 hover:text-white cursor-pointer"
            title="Ẩn gợi ý"
          >
            ×
          </button>
        </div>
      )}

      {/* Unlocked status chip (discreet) */}
      {!overlayState.locked && (
        <div className="fixed top-4 right-4 px-3 py-1.5 rounded-lg bg-[#0b0e14]/90 border border-amber-400/50 text-amber-200 text-xs font-medium backdrop-blur-md shadow-xl flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-amber-400" />
          <span>Overlay mở khóa · Alt+L khóa chuột · Alt+H ẩn</span>
        </div>
      )}

      {/* MODE A: Custom Draggable & Resizable Floating Subtitle Box */}
      {enabled && customBox && (hasVisibleSub || interactMode !== 'none') && (
        <div
          style={{
            position: 'fixed',
            left: `${customBox.x}px`,
            top: `${customBox.y}px`,
            width: `${customBox.w}px`,
            height: `${customBox.h}px`,
            fontSize: `${customFontSize.toFixed(1)}px`,
            background: 'rgba(10, 14, 22, 0.88)',
            color: '#ffffff',
            textShadow: '0 1px 2px rgba(0, 0, 0, 0.9)',
          }}
          onMouseEnter={() => {
            setBoxHovered(true);
            setInteractiveHover(true);
          }}
          onMouseLeave={() => {
            setBoxHovered(false);
            setInteractiveHover(false);
          }}
          onPointerDown={startCustomDrag}
          className={`pointer-events-auto rounded-xl backdrop-blur-md shadow-2xl border flex flex-col items-center justify-center text-center px-4 py-2.5 leading-snug font-semibold transition-colors ${
            interactMode === 'drag' ? 'cursor-grabbing border-jade-400' : 'cursor-grab'
          } ${
            boxHovered || interactMode !== 'none'
              ? 'border-jade-400/80'
              : !hasOcrBlocks && audioSub?.status === 'interim'
                ? 'border-amber-400/40 italic font-normal text-slate-100/90'
                : 'border-jade-400/35'
          }`}
        >
          {/* Floating micro-toolbar on hover */}
          <div
            className={`absolute -top-8 right-0 flex items-center gap-1 px-1.5 py-1 rounded-lg bg-[#0b101a]/95 border border-obsidian-600 shadow-xl transition-opacity ${
              boxHovered || interactMode !== 'none' ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => adjustFontScale(-0.12)}
              className="px-1.5 py-0.5 rounded bg-obsidian-800 border border-obsidian-600 text-[10.5px] font-semibold text-slate-200 hover:border-jade-400 hover:text-jade-300 cursor-pointer"
              title="Thu nhỏ cỡ chữ"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => adjustFontScale(0.12)}
              className="px-1.5 py-0.5 rounded bg-obsidian-800 border border-obsidian-600 text-[10.5px] font-semibold text-slate-200 hover:border-jade-400 hover:text-jade-300 cursor-pointer"
              title="Phóng to cỡ chữ"
            >
              A+
            </button>
            <button
              type="button"
              onClick={resetToInPlace}
              className="px-2 py-0.5 rounded bg-obsidian-800 border border-obsidian-600 text-[10.5px] font-semibold text-jade-300 hover:border-jade-400 hover:bg-jade-500/20 cursor-pointer"
              title="Trả về mặc định đè lên sub gốc"
            >
              ↺ Đè sub gốc
            </button>
          </div>

          {/* Subtitle content */}
          <div className="w-full max-h-full overflow-y-auto break-words space-y-1">
            {hasOcrBlocks ? (
              ocrData!.blocks.map((block) => {
                const text = (block.translated || block.original || '').trim();
                if (!text) return null;
                return (
                  <div key={block.id}>
                    <div>{text}</div>
                    {bilingual && block.original && block.translated && block.original !== block.translated && (
                      <div className="text-[0.68em] font-normal opacity-75 mt-0.5">{block.original}</div>
                    )}
                  </div>
                );
              })
            ) : audioFresh && audioSub ? (
              <>
                <div>{audioSub.translated}</div>
                {bilingual && audioSub.original && audioSub.original !== audioSub.translated && (
                  <div className="text-[0.72em] font-normal not-italic opacity-70 mt-0.5">
                    {audioSub.original}
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs opacity-60 font-normal">Khu vực hiển thị phụ đề</div>
            )}
          </div>

          {/* Bottom-right resize grip */}
          <div
            onPointerDown={startCustomResize}
            title="Kéo góc để phóng to / thu nhỏ khung phụ đề"
            className={`absolute right-1 bottom-1 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 transition-opacity ${
              boxHovered || interactMode !== 'none' ? 'opacity-100' : 'opacity-40'
            }`}
          >
            <span className="w-2.5 h-2.5 border-r-2 border-b-2 border-jade-400 rounded-[1px]" />
          </div>
        </div>
      )}

      {/* MODE B (Default): In-place OCR masks directly over original subtitles / ROI text */}
      {enabled &&
        !customBox &&
        hasOcrBlocks &&
        ocrData!.blocks.map((block) => {
          // Only apply video-frame safety clamp in auto-video mode, NEVER in manual ROI mode (Telegram/Discord/Game)
          if (!isRoiMode && (block.bbox_norm[3] > 0.18 || block.bbox_norm[2] * block.bbox_norm[3] > 0.2)) {
            return null;
          }
          const vRect = ocrData!.video_rect ?? config?.manual_roi ?? null;
          const vW = vRect ? vRect[2] : window.innerWidth;
          const vH = vRect ? vRect[3] : window.innerHeight;
          const left = vRect
            ? vRect[0] + block.bbox_norm[0] * vRect[2]
            : block.bbox[0];
          const top = vRect
            ? vRect[1] + block.bbox_norm[1] * vRect[3]
            : block.bbox[1];
          const width = isRoiMode
            ? Math.min(vW * 0.98, Math.max(80, block.bbox_norm[2] * vW + 12))
            : Math.min(vW * 0.94, Math.max(60, block.bbox_norm[2] * vW));
          const height = isRoiMode
            ? Math.max(22, block.bbox_norm[3] * vH + 4)
            : Math.min(vH * 0.16, Math.max(20, block.bbox_norm[3] * vH));
          const text = (block.translated || block.original || '').trim();
          if (!text) return null;

          const maxFontCap = isRoiMode ? 17 : Math.max(11, Math.min(18, vH * 0.036));
          const fitByLen = Math.sqrt((width * Math.max(height, 24)) / Math.max(6, text.length * 0.68));
          const fontSize = isRoiMode
            ? Math.max(11.5, Math.min(maxFontCap, fitByLen))
            : Math.max(11, Math.min(maxFontCap, height * 0.56, fitByLen));
          const maxHeight = isRoiMode ? Math.max(height * 1.45, 56) : Math.max(height * 1.25, 44);

          return (
            <div
              key={block.id}
              onMouseEnter={() => setInteractiveHover(true)}
              onMouseLeave={() => setInteractiveHover(false)}
              onPointerDown={startDetachDrag}
              title="Kéo để di chuyển khung phụ đề ra góc dễ đọc"
              style={{
                position: 'fixed',
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                minHeight: `${height}px`,
                maxHeight: `${maxHeight}px`,
                background: 'rgba(10, 14, 22, 0.86)',
                color: '#ffffff',
                fontSize: `${fontSize.toFixed(1)}px`,
                textShadow: '0 1px 2px rgba(0, 0, 0, 0.9)',
              }}
              className="pointer-events-auto cursor-grab active:cursor-grabbing flex flex-col items-center justify-center text-center px-2 py-0.5 rounded-[6px] backdrop-blur-sm shadow-lg font-semibold leading-tight overflow-hidden border border-transparent hover:border-jade-400/75 transition-colors"
            >
              <div>{text}</div>
              {bilingual && block.original && block.translated && block.original !== block.translated && (
                <div className="text-[0.68em] font-normal opacity-75 mt-0.5">{block.original}</div>
              )}
            </div>
          );
        })}

      {/* MODE B (Default): Bottom-center audio subtitle inside moving video rect */}
      {enabled && !customBox && !hasOcrBlocks && audioFresh && audioSub && (
        <div style={audioBoxStyle}>
          <div
            onMouseEnter={() => setInteractiveHover(true)}
            onMouseLeave={() => setInteractiveHover(false)}
            onPointerDown={startDetachDrag}
            title="Kéo để di chuyển & phóng to/nhỏ khung phụ đề"
            style={{ fontSize: `${audioFontSize.toFixed(1)}px` }}
            className={`pointer-events-auto cursor-grab active:cursor-grabbing max-w-[92%] px-4 py-2 rounded-lg backdrop-blur-md shadow-2xl text-center leading-snug border hover:border-jade-400/80 transition-colors ${
              audioSub.status === 'interim'
                ? 'bg-[#0d121c]/75 border-amber-400/35 text-slate-100/90 italic font-normal'
                : 'bg-[#0a0e15]/86 border-jade-400/30 text-white font-semibold'
            }`}
          >
            <div>{audioSub.translated}</div>
            {bilingual && audioSub.original && audioSub.original !== audioSub.translated && (
              <div className="text-[0.72em] font-normal not-italic opacity-70 mt-0.5">
                {audioSub.original}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
